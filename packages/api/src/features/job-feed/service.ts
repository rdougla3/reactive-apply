import type { DbOrTx } from "@reactive-resume/db/client";
import type { JobFeedFilters } from "@reactive-resume/schema/job-feed";
import { ORPCError } from "@orpc/server";
import { and, desc, eq, gt, ilike, inArray, not, notExists, or, sql, isNull } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import * as tables from "@reactive-resume/db/schema";
import { env } from "@reactive-resume/env/server";
import { canonicalOpportunityUrl } from "@reactive-resume/schema/applications/posting-url";
import { careerProfileDataSchema } from "@reactive-resume/schema/career";
import { rankJobPosting, postingEvidence, roleSynonyms } from "@reactive-resume/schema/job-feed-ranking";
import { countryForTimeZone } from "@reactive-resume/utils/region";
import { activeApplications } from "../applications/access";
import { findTrackedPosting } from "../applications/duplicates";
import { ensureApplicationPipeline } from "../applications/lanes";
import { inspectPosting } from "../applications/posting";
import { matchPosting } from "../career/matching";
import { lockUser } from "../documents/ownership";
import { cachedRequest } from "../web-access/shared";
import { managedDiscoveryAvailable } from "./discovery";
import { postingAliases } from "./postings";
import { reconcileAccountPostings } from "./state";

const j = tables.jobPosting;
const wordsMatch = (query: string, text: string) =>
	query
		.replace(/["']/g, "")
		.split(/\s+OR\s+|\s+/i)
		.filter(Boolean)
		.some((word) => text.toLowerCase().includes(word.toLowerCase()));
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
	const profile = careerProfileDataSchema.parse(row?.data ?? {});
	const [owner] = await reader
		.select({ timezone: tables.user.timezone })
		.from(tables.user)
		.where(eq(tables.user.id, userId));
	const country = countryForTimeZone(owner?.timezone ?? "UTC");
	return { ...profile, searchRegions: profile.searchRegions ?? (country ? [country] : []) };
}

async function loadRecommended(
	userId: string,
	filters: JobFeedFilters,
	profile: Awaited<ReturnType<typeof profileFor>>,
) {
	const query = (
		filters.query ??
		profile.targetRoles
			.flatMap(roleSynonyms)
			.map((role) => `${role.replaceAll('"', " ").split(/\s+/).join(" OR ")}`)
			.join(" OR ")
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
						.where(and(activeApplications(userId), eq(tables.application.sourceUrl, j.applyUrl))),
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
		.limit(200);

	const opportunities = await db
		.select()
		.from(tables.careerOpportunity)
		.where(eq(tables.careerOpportunity.userId, userId));
	const applications = await db
		.select({
			id: tables.application.id,
			url: tables.application.sourceUrl,
			company: tables.application.company,
			role: tables.application.role,
		})
		.from(tables.application)
		.where(activeApplications(userId));
	const activeApplicationIds = new Set(applications.map((app) => app.id));
	const normalizeCompanyRole = (company: string, role: string) =>
		`${company.trim().toLowerCase().replace(/\s+/g, " ")}::${role.trim().toLowerCase().replace(/\s+/g, " ")}`;
	const hiddenCompanyRoles = new Set(
		applications
			.filter((app) => app.company.trim() && app.role.trim())
			.map((app) => normalizeCompanyRole(app.company, app.role)),
	);
	const isHiddenOpportunity = (row: (typeof opportunities)[number]) =>
		Boolean(row.dismissedAt || (row.trackedApplicationId && activeApplicationIds.has(row.trackedApplicationId)));
	const hidden = new Set(opportunities.filter(isHiddenOpportunity).map((row) => canonicalOpportunityUrl(row.url)));
	for (const app of applications) if (app.url) hidden.add(canonicalOpportunityUrl(app.url));
	const hiddenKeys = [...hidden].filter((url): url is string => Boolean(url)).flatMap(postingAliases);
	const hiddenAliases = hiddenKeys.length
		? await db.select().from(tables.jobPostingAlias).where(inArray(tables.jobPostingAlias.key, hiddenKeys))
		: [];
	const hiddenIds = new Set([
		...opportunities.filter(isHiddenOpportunity).map((row) => row.jobPostingId),
		...hiddenAliases.map((row) => row.postingId),
	]);
	const mapped = rows.map((row) => ({
		...row,
		postedAt: row.postedAt.toISOString(),
		ingestedAt: row.ingestedAt.toISOString(),
		expiresAt: row.expiresAt.toISOString(),
		lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
		...matchPosting({ role: row.title, location: row.location, description: row.description, snippet: "" }, profile),
		...rankJobPosting(row, profile),
		unseen: !opportunities.find((opp) => opp.jobPostingId === row.id)?.seenAt,
		newToday:
			(opportunities.find((opp) => opp.jobPostingId === row.id)?.firstSeenAt ?? row.firstSeenAt)
				.toISOString()
				.slice(0, 10) === new Date().toISOString().slice(0, 10),
	}));
	const urls = new Set(mapped.map((row) => canonicalOpportunityUrl(row.applyUrl)));
	for (const row of opportunities) {
		const url = canonicalOpportunityUrl(row.url);
		if (row.jobPostingId || hidden.has(url) || urls.has(url)) continue;
		const candidate = {
			id: `career:${row.id}`,
			externalKey: `career:${row.id}`,
			source: "web",
			company: row.company || new URL(row.url).hostname,
			title: row.role,
			location: row.location,
			description: row.description || row.snippet,
			applyUrl: row.url,
			isRemote: /^remote\b/i.test(row.location),
			...postingEvidence(row.location, row.description, /^remote\b/i.test(row.location)),
			excludedCountries: [],
			publicationKnown: false,
			missingScans: 0,
			experienceLevel: null,
			salaryMin: null,
			salaryMax: null,
			currency: null,
			availability: "unknown",
			discoveredVia: "web",
			postedAt: row.firstSeenAt.toISOString(),
			firstSeenAt: row.firstSeenAt,
			ingestedAt: row.lastSeenAt.toISOString(),
			unseen: !row.seenAt,
			newToday: row.firstSeenAt.toISOString().slice(0, 10) === new Date().toISOString().slice(0, 10),
			expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
			lastCheckedAt: row.discoverySource?.checkedAt ?? null,
			...matchPosting(row, profile),
		};
		if (query && !wordsMatch(query, `${candidate.title} ${candidate.description}`)) continue;
		if ((filters.remoteOnly ?? profile.maxOfficeDays === 0) && !candidate.isRemote) continue;
		mapped.push({ ...candidate, ...rankJobPosting(candidate, profile) });
		urls.add(url);
	}
	return mapped
		.filter(
			(row) =>
				!hiddenIds.has(row.id) &&
				!hidden.has(canonicalOpportunityUrl(row.applyUrl)) &&
				!hiddenCompanyRoles.has(normalizeCompanyRole(row.company, row.title)) &&
				row.availability !== "closed" &&
				row.eligible &&
				(row.source !== "web" ||
					row.id.startsWith("career:") ||
					new Date(row.lastCheckedAt ?? 0).getTime() >= Date.now() - 7 * 86_400_000),
		)
		.sort(
			(a, b) =>
				b.score - a.score ||
				b.titleRelevance - a.titleRelevance ||
				(b.lastCheckedAt ?? "").localeCompare(a.lastCheckedAt ?? "") ||
				(b.publicationKnown ? b.postedAt : "").localeCompare(a.publicationKnown ? a.postedAt : "") ||
				a.id.localeCompare(b.id),
		)
		.slice(0, filters.limit);
}

export const jobFeedService = {
	async recommended(userId: string, filters: JobFeedFilters) {
		await reconcileAccountPostings(userId);
		const profile = await profileFor(userId);
		const version = await db.execute(sql`select
   (select concat(max(ingested_at), ':', max(last_checked_at), ':', count(*), ':', count(*) filter (where availability = 'closed'), ':', count(*) filter (where availability = 'unknown')) from job_posting) as pool,
   (select concat(max(updated_at), ':', count(*)) from career_opportunity where user_id = ${userId}) as review,
   (select concat(max(updated_at), ':', count(*) filter (where trashed_at is null)) from application where user_id = ${userId}) as applications,
   (select concat(max(created_at), ':', count(*)) from job_posting_dismissal where user_id = ${userId}) as dismissals`);
		return cachedRequest(
			["discovery-ranking-v1", userId, profile, filters, version.rows[0], new Date().toISOString().slice(0, 10)],
			userId,
			AbortSignal.timeout(15_000),
			() => loadRecommended(userId, filters, profile),
			600_000,
			600_000,
		);
	},
	async tailor(userId: string, jobPostingId: string): Promise<{ applicationId: string; created: boolean }> {
		await reconcileAccountPostings(userId);
		if (jobPostingId.startsWith("career:")) {
			const opportunityId = jobPostingId.slice(7);
			const [prior] = await db
				.select({
					trackedApplicationId: tables.careerOpportunity.trackedApplicationId,
					url: tables.careerOpportunity.url,
				})
				.from(tables.careerOpportunity)
				.where(and(eq(tables.careerOpportunity.userId, userId), eq(tables.careerOpportunity.id, opportunityId)));
			const [activeTracked] = prior?.trackedApplicationId
				? await db
						.select({ id: tables.application.id })
						.from(tables.application)
						.where(and(eq(tables.application.id, prior.trackedApplicationId), activeApplications(userId)))
				: [];
			const alreadyTracked = Boolean(
				activeTracked || (prior?.url && (await findTrackedPosting(db, userId, prior.url))),
			);
			const { careerService } = await import("../career/service");
			return { ...(await careerService.trackOpportunity(userId, opportunityId)), created: !alreadyTracked };
		}
		if (env.DISCOVERY_ENABLED) {
			const [stale] = await db.select().from(j).where(eq(j.id, jobPostingId));
			if (stale && (!stale.lastCheckedAt || stale.lastCheckedAt.getTime() < Date.now() - 86_400_000)) {
				try {
					const checked = await inspectPosting(stale.applyUrl, {
						userId,
						connection: null,
						signal: AbortSignal.timeout(15_000),
					});
					await db
						.update(j)
						.set({
							availability: checked.availability,
							...(checked.availability === "open" ? { lastCheckedAt: new Date() } : {}),
						})
						.where(eq(j.id, stale.id));
				} catch {
					await db.update(j).set({ availability: "unknown" }).where(eq(j.id, stale.id));
				}
			}
		}
		return await db.transaction(async (tx) => {
			await lockUser(tx, userId);
			const [posting] = await tx.select().from(j).where(eq(j.id, jobPostingId));
			if (!posting) throw new ORPCError("NOT_FOUND", { message: "Posting unavailable. Refresh the job feed." });
			const existing = await findTrackedPosting(tx, userId, posting.applyUrl);
			if (existing) return { applicationId: existing.id, created: false };
			const [dismissed] = await tx
				.select()
				.from(tables.jobPostingDismissal)
				.where(
					and(eq(tables.jobPostingDismissal.userId, userId), eq(tables.jobPostingDismissal.jobPostingId, jobPostingId)),
				);
			if (dismissed) throw new ORPCError("CONFLICT", { message: "This role was dismissed. Refresh the feed." });
			if (posting.expiresAt <= new Date() || posting.availability === "closed")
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
			await tx
				.insert(tables.careerOpportunity)
				.values({
					userId,
					jobPostingId,
					url: posting.applyUrl,
					role: posting.title.slice(0, 200),
					company: posting.company.slice(0, 200),
					location: posting.location.slice(0, 200),
					description: posting.description,
					snippet: posting.description.slice(0, 500),
					trackedApplicationId: created.id,
					seenAt: new Date(),
				})
				.onConflictDoNothing();
			await tx
				.update(tables.careerOpportunity)
				.set({ trackedApplicationId: created.id })
				.where(
					and(
						eq(tables.careerOpportunity.userId, userId),
						or(
							eq(tables.careerOpportunity.jobPostingId, jobPostingId),
							eq(tables.careerOpportunity.url, posting.applyUrl),
						),
					),
				);
			return { applicationId: created.id, created: true };
		});
	},
	async dismiss(userId: string, jobPostingId: string) {
		await reconcileAccountPostings(userId);
		if (jobPostingId.startsWith("career:")) {
			const { careerJobs } = await import("../career/jobs");
			return await careerJobs.dismissOpportunity(userId, jobPostingId.slice(7));
		}
		await db.transaction(async (tx) => {
			await lockUser(tx, userId);
			const [posting] = await tx.select({ id: j.id }).from(j).where(eq(j.id, jobPostingId)).for("key share");
			if (posting) {
				await tx.insert(tables.jobPostingDismissal).values({ userId, jobPostingId }).onConflictDoNothing();
				await tx
					.update(tables.careerOpportunity)
					.set({ dismissedAt: new Date() })
					.where(
						and(eq(tables.careerOpportunity.userId, userId), eq(tables.careerOpportunity.jobPostingId, jobPostingId)),
					);
			}
		});
	},
	async markSeen(userId: string, ids: string[]) {
		if (!ids.length) return;
		await db.transaction(async (tx) => {
			await lockUser(tx, userId);
			const owned = await tx.select().from(tables.careerOpportunity).where(eq(tables.careerOpportunity.userId, userId));
			await tx
				.update(tables.careerOpportunity)
				.set({ seenAt: new Date() })
				.where(
					and(
						eq(tables.careerOpportunity.userId, userId),
						or(
							inArray(tables.careerOpportunity.jobPostingId, ids),
							inArray(
								tables.careerOpportunity.id,
								ids.filter((id) => id.startsWith("career:")).map((id) => id.slice(7)),
							),
						),
					),
				);
			const postings = await tx
				.select()
				.from(j)
				.where(
					inArray(
						j.id,
						ids.filter((id) => !id.startsWith("career:")),
					),
				);
			for (const posting of postings) {
				if (
					owned.some(
						(row) =>
							row.jobPostingId === posting.id ||
							canonicalOpportunityUrl(row.url) === canonicalOpportunityUrl(posting.applyUrl),
					)
				)
					continue;
				await tx
					.insert(tables.careerOpportunity)
					.values({
						userId,
						jobPostingId: posting.id,
						url: posting.applyUrl,
						role: posting.title.slice(0, 200),
						company: posting.company.slice(0, 200),
						location: posting.location.slice(0, 200),
						description: posting.description,
						snippet: posting.description.slice(0, 500),
						seenAt: new Date(),
						discoverySource: posting.lastCheckedAt
							? { query: "", checkedAt: posting.lastCheckedAt.toISOString() }
							: null,
					})
					.onConflictDoNothing();
			}
		});
	},
	async status(userId: string) {
		const [row] = await db
			.select()
			.from(tables.discoveryCache)
			.where(eq(tables.discoveryCache.key, `discovery-status:${userId}`));
		return {
			managed: managedDiscoveryAvailable(),
			retrieval: (row?.value as { status?: string } | null)?.status === "deferred" ? "deferred" : "ready",
		};
	},
	async undismiss(userId: string, jobPostingId: string) {
		await reconcileAccountPostings(userId);
		let canonicalId = jobPostingId;
		await db.transaction(async (tx) => {
			await lockUser(tx, userId);
			if (jobPostingId.startsWith("career:")) {
				const [row] = await tx
					.update(tables.careerOpportunity)
					.set({ dismissedAt: null })
					.where(
						and(eq(tables.careerOpportunity.userId, userId), eq(tables.careerOpportunity.id, jobPostingId.slice(7))),
					)
					.returning();
				if (!row?.jobPostingId) return;
				canonicalId = row.jobPostingId;
			}
			await tx
				.delete(tables.jobPostingDismissal)
				.where(
					and(eq(tables.jobPostingDismissal.userId, userId), eq(tables.jobPostingDismissal.jobPostingId, canonicalId)),
				);
			await tx
				.update(tables.careerOpportunity)
				.set({ dismissedAt: null })
				.where(
					and(eq(tables.careerOpportunity.userId, userId), eq(tables.careerOpportunity.jobPostingId, canonicalId)),
				);
		});
	},
};
