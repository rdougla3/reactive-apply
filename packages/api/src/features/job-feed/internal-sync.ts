import type { CareerProfileData } from "@reactive-resume/schema/career";
import type z from "zod";
import { asc, eq, lt, or, isNull, lte, sql } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import * as tables from "@reactive-resume/db/schema";
import { careerProfileDataSchema } from "@reactive-resume/schema/career";
import { internalJobsBatchSchema } from "@reactive-resume/schema/job-feed";

export { internalJobsBatchSchema };

const DEFAULT_BOARDS: CareerProfileData["trackedAtsBoards"] = [
	{ provider: "greenhouse", slug: "cloudflare" },
	{ provider: "ashby", slug: "linear" },
];

export async function deriveDiscoveryQueries() {
	const profiles = await db
		.select({ data: tables.careerProfile.data })
		.from(tables.careerProfile)
		.innerJoin(tables.user, eq(tables.user.id, tables.careerProfile.userId))
		.where(or(eq(tables.user.banned, false), isNull(tables.user.banned), lte(tables.user.banExpires, new Date())))
		.orderBy(asc(tables.careerProfile.userId));
	const queries = new Map<string, { query: string; location: string; remoteOnly: boolean }>();
	const boards = new Map<string, CareerProfileData["trackedAtsBoards"][number]>();
	for (const row of profiles) {
		const profile = careerProfileDataSchema.parse(row.data);
		for (const query of profile.targetRoles)
			for (const location of profile.locations.length ? profile.locations : [""]) {
				const entry = { query: query.trim(), location: location.trim(), remoteOnly: profile.maxOfficeDays === 0 };
				queries.set(JSON.stringify([entry.query.toLowerCase(), entry.location.toLowerCase(), entry.remoteOnly]), entry);
			}
		for (const board of profile.trackedAtsBoards) boards.set(`${board.provider}:${board.slug.toLowerCase()}`, board);
	}
	return {
		queries: [...queries.values()]
			.slice(0, 25)
			.concat(queries.size ? [] : [{ query: "software engineer", location: "", remoteOnly: true }]),
		atsBoards: (boards.size ? [...boards.values()] : DEFAULT_BOARDS).slice(0, 30),
	};
}

export async function ingestJobPostingsBatch(input: z.input<typeof internalJobsBatchSchema>) {
	const { postings } = internalJobsBatchSchema.parse(input);
	// Duplicate external keys inside one INSERT would make PostgreSQL reject the entire batch.
	const unique = [...new Map(postings.map((posting) => [posting.externalKey, posting])).values()];
	const now = new Date();
	const expiryCap = new Date(now.getTime() + 45 * 86_400_000);
	return await db.transaction(async (tx) => {
		if (unique.length)
			await tx
				.insert(tables.jobPosting)
				.values(
					unique.map((posting) => ({
						...posting,
						postedAt: new Date(Math.min(posting.postedAt.getTime(), now.getTime())),
						expiresAt: new Date(Math.min(posting.expiresAt.getTime(), expiryCap.getTime())),
					})),
				)
				.onConflictDoUpdate({
					target: tables.jobPosting.externalKey,
					set: {
						source: sql`excluded.source`,
						company: sql`excluded.company`,
						title: sql`excluded.title`,
						location: sql`excluded.location`,
						isRemote: sql`excluded.is_remote`,
						experienceLevel: sql`excluded.experience_level`,
						salaryMin: sql`excluded.salary_min`,
						salaryMax: sql`excluded.salary_max`,
						currency: sql`excluded.currency`,
						applyUrl: sql`excluded.apply_url`,
						description: sql`excluded.description`,
						postedAt: sql`excluded.posted_at`,
						expiresAt: sql`excluded.expires_at`,
						ingestedAt: now,
					},
				});
		const pruned = await tx
			.delete(tables.jobPosting)
			.where(lt(tables.jobPosting.expiresAt, now))
			.returning({ id: tables.jobPosting.id });
		return { upsertedCount: unique.length, prunedCount: pruned.length };
	});
}
