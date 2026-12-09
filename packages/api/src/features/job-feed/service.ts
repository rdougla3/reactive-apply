import type { DbOrTx } from "@reactive-resume/db/client";
import type { JobFeedFilters } from "@reactive-resume/schema/job-feed";
import { ORPCError } from "@orpc/server";
import { and, desc, eq, gt, ilike, inArray, not, notExists, or, sql, isNull } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import * as tables from "@reactive-resume/db/schema";
import { careerProfileDataSchema } from "@reactive-resume/schema/career";
import { ensureApplicationPipeline } from "../applications/lanes";
import { matchPosting } from "../career/matching";
import { lockUser } from "../documents/ownership";

const j = tables.jobPosting;
// Keep this expression identical to job_posting_search_gin_idx in the schema.
const searchVector = sql`(
	setweight(to_tsvector('english', coalesce(${j.title}, '')), 'A') ||
	setweight(to_tsvector('english', coalesce(${j.company}, '')), 'B') ||
	setweight(to_tsvector('english', coalesce(${j.location}, '')), 'C') ||
	setweight(to_tsvector('english', coalesce(${j.description}, '')), 'D')
)`;
const literalLike = (value: string) => `%${value.replace(/[\\%_]/g, "\\$&")}%`;
const annualPay = (pay: { amount: number | null; period: string }) =>
	pay.amount === null ? null : pay.amount * (pay.period === "hour" ? 2080 : pay.period === "month" ? 12 : 1);

async function profileFor(userId: string, reader: DbOrTx = db) {
	const [row] = await reader.select().from(tables.careerProfile).where(eq(tables.careerProfile.userId, userId));
	return careerProfileDataSchema.parse(row?.data ?? {});
}

export const jobFeedService = {
	async recommended(userId: string, filters: JobFeedFilters) {
		const profile = await profileFor(userId);
		const query = (
			filters.query ?? profile.targetRoles.map((role) => `"${role.replaceAll('"', " ")}"`).join(" OR ")
		).trim();
		let hasQueryNodes = false;
		if (query) {
			const probe = await db.execute<{ nodes: number }>(
				sql`SELECT numnode(websearch_to_tsquery('english', ${query}))::int AS nodes`,
			);
			hasQueryNodes = (probe.rows[0]?.nodes ?? 0) > 0;
		}
		const tsquery = sql`websearch_to_tsquery('english', ${query})`;
		const levels = filters.experienceLevel ? [filters.experienceLevel] : profile.experienceLevels;
		const minSalary = annualPay(profile.minBase);
		const locationMatch = profile.locations.length
			? or(...profile.locations.map((location) => ilike(j.location, literalLike(location))))
			: sql`false`;
		const rankOrder = hasQueryNodes
			? sql`(ts_rank_cd(${searchVector}, ${tsquery}) + CASE WHEN ${locationMatch} THEN 0.1 ELSE 0 END) DESC`
			: sql`(CASE WHEN ${locationMatch} THEN 1 ELSE 0 END) DESC`;
		const rows = await db
			.select()
			.from(j)
			.where(
				and(
					gt(j.expiresAt, new Date()),
					notExists(
						db
							.select({ id: tables.jobPostingDismissal.jobPostingId })
							.from(tables.jobPostingDismissal)
							.where(
								and(eq(tables.jobPostingDismissal.userId, userId), eq(tables.jobPostingDismissal.jobPostingId, j.id)),
							),
					),
					notExists(
						db
							.select({ id: tables.application.id })
							.from(tables.application)
							.where(and(eq(tables.application.userId, userId), eq(tables.application.sourceUrl, j.applyUrl))),
					),
					(filters.remoteOnly ?? profile.maxOfficeDays === 0) ? eq(j.isRemote, true) : undefined,
					levels.length ? or(isNull(j.experienceLevel), inArray(j.experienceLevel, levels)) : undefined,
					minSalary === null
						? undefined
						: or(
								isNull(j.salaryMax),
								isNull(j.currency),
								not(eq(j.currency, profile.minBase.currency)),
								sql`${j.salaryMax} >= ${minSalary}`,
							),
					...profile.excludedKeywords.map((word) =>
						not(ilike(sql`concat_ws(' ', ${j.title}, ${j.company}, ${j.description})`, literalLike(word))),
					),
					hasQueryNodes ? sql`${searchVector} @@ ${tsquery}` : undefined,
				),
			)
			.orderBy(rankOrder, desc(j.postedAt), j.id)
			.limit(filters.limit);
		return rows.map((row) => ({
			...row,
			postedAt: row.postedAt.toISOString(),
			ingestedAt: row.ingestedAt.toISOString(),
			expiresAt: row.expiresAt.toISOString(),
			...matchPosting({ role: row.title, location: row.location, description: row.description, snippet: "" }, profile),
		}));
	},
	async tailor(userId: string, jobPostingId: string) {
		return await db.transaction(async (tx) => {
			await lockUser(tx, userId);
			const [posting] = await tx.select().from(j).where(eq(j.id, jobPostingId));
			if (!posting) throw new ORPCError("NOT_FOUND", { message: "Posting unavailable. Refresh the job feed." });
			const [existing] = await tx
				.select({ id: tables.application.id })
				.from(tables.application)
				.where(and(eq(tables.application.userId, userId), eq(tables.application.sourceUrl, posting.applyUrl)))
				.limit(1);
			if (existing) return { applicationId: existing.id, created: false };
			if (posting.expiresAt <= new Date())
				throw new ORPCError("NOT_FOUND", { message: "Posting expired. Refresh the job feed." });
			const pipeline = await ensureApplicationPipeline(tx, userId);
			const laneId = pipeline.lanes.find((lane) => lane.systemKey === "saved")?.id;
			const profile = await profileFor(userId, tx);
			const match = matchPosting(
				{ role: posting.title, location: posting.location, description: posting.description, snippet: "" },
				profile,
			);
			const [created] = await tx
				.insert(tables.application)
				.values({
					userId,
					company: posting.company,
					role: posting.title,
					location: posting.location,
					status: "saved",
					laneId: laneId ?? null,
					source: posting.source,
					sourceUrl: posting.applyUrl,
					jobDescription: posting.description,
					notes: match.matches.join(" · "),
				})
				.returning({ id: tables.application.id });
			if (!created) throw new ORPCError("INTERNAL_SERVER_ERROR");
			return { applicationId: created.id, created: true };
		});
	},
	async dismiss(userId: string, jobPostingId: string) {
		await db.transaction(async (tx) => {
			const [posting] = await tx.select({ id: j.id }).from(j).where(eq(j.id, jobPostingId)).for("key share");
			if (posting) await tx.insert(tables.jobPostingDismissal).values({ userId, jobPostingId }).onConflictDoNothing();
		});
	},
	async undismiss(userId: string, jobPostingId: string) {
		await db
			.delete(tables.jobPostingDismissal)
			.where(
				and(eq(tables.jobPostingDismissal.userId, userId), eq(tables.jobPostingDismissal.jobPostingId, jobPostingId)),
			);
	},
};
