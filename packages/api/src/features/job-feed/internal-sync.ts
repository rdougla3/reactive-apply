import type { readOpenPosting } from "../applications/posting";
import type { CareerProfileData } from "@reactive-resume/schema/career";
import type z from "zod";
import { randomUUID, createHash } from "node:crypto";
import { asc, eq, or, isNull, lte, sql, and, notInArray } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import * as tables from "@reactive-resume/db/schema";
import { env } from "@reactive-resume/env/server";
import { canonicalOpportunityUrl } from "@reactive-resume/schema/applications/posting-url";
import { careerProfileDataSchema } from "@reactive-resume/schema/career";
import { normalizedJobPostingSchema } from "@reactive-resume/schema/job-feed";
import { internalJobsBatchSchema } from "@reactive-resume/schema/job-feed";
import { bumpJobPostingPoolRevision, upsertPosting } from "./postings";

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
	const rotate = <T>(items: T[], count: number) => {
		if (items.length <= count) return items;
		const offset = (Math.floor(Date.now() / 86_400_000) * count) % items.length;
		return [...items.slice(offset), ...items.slice(0, offset)].slice(0, count);
	};
	return {
		queries: rotate([...queries.values()], 25).concat(
			queries.size ? [] : [{ query: "software engineer", location: "", remoteOnly: true }],
		),
		atsBoards: rotate(boards.size ? [...boards.values()] : DEFAULT_BOARDS, 30),
	};
}

export async function ingestJobPostingsBatch(input: z.input<typeof internalJobsBatchSchema>) {
	const { postings, scan, runLease, completeRun } = internalJobsBatchSchema.parse(input);

	// Duplicate external keys inside one INSERT would make PostgreSQL reject the entire batch.
	const unique = [...new Map(postings.map((posting) => [posting.externalKey, posting])).values()];
	const now = new Date();
	return await db.transaction(async (tx) => {
		if (env.DISCOVERY_ENABLED) {
			const [run] = await tx
				.select()
				.from(tables.discoveryCache)
				.where(eq(tables.discoveryCache.key, "ats-source-run-v1"))
				.for("update");
			if (!runLease || run?.lease !== runLease || !run.leaseUntil || run.leaseUntil < new Date())
				throw new Error("Discovery source lease unavailable");
		}
		for (const posting of unique) {
			const id = await upsertPosting(tx, posting);
			await tx.update(tables.jobPosting).set({ missingScans: 0 }).where(eq(tables.jobPosting.id, id));
		}
		if (scan?.complete && runLease) {
			const [completed] = await tx
				.insert(tables.discoveryCache)
				.values({
					key: `ats-source-scan-v1:${runLease}:${scan.prefix}`,
					freshUntil: new Date(now.getTime() + 7 * 86_400_000),
					staleUntil: new Date(now.getTime() + 7 * 86_400_000),
				})
				.onConflictDoNothing()
				.returning({ key: tables.discoveryCache.key });
			if (!/^(greenhouse|lever|ashby):[a-zA-Z0-9_-]{1,80}:$/.test(scan.prefix))
				throw new Error("Invalid source prefix");
			if (completed)
				await tx
					.update(tables.jobPosting)
					.set({
						missingScans: sql`${tables.jobPosting.missingScans} + 1`,
						availability: sql`case when ${tables.jobPosting.missingScans} >= 1 then 'closed' else ${tables.jobPosting.availability} end`,
					})
					.where(
						and(
							sql`left(${tables.jobPosting.externalKey}, length(${scan.prefix})) = ${scan.prefix}`,
							scan.keys.length ? notInArray(tables.jobPosting.externalKey, scan.keys) : undefined,
						),
					);
		}
		if (completeRun && runLease)
			await tx
				.update(tables.discoveryCache)
				.set({
					lease: null,
					leaseUntil: null,
					freshUntil: new Date(now.getTime() + 4 * 60 * 60_000),
					staleUntil: new Date(now.getTime() + 7 * 86_400_000),
				})
				.where(and(eq(tables.discoveryCache.key, "ats-source-run-v1"), eq(tables.discoveryCache.lease, runLease)));
		const pruned = await tx
			.delete(tables.jobPosting)
			.where(
				sql`${tables.jobPosting.expiresAt} < ${now} and not exists (select 1 from job_posting_dismissal d where d.job_posting_id = ${tables.jobPosting.id}) and not exists (select 1 from career_opportunity o where o.job_posting_id = ${tables.jobPosting.id}) and not exists (select 1 from application a where a.source_url = ${tables.jobPosting.applyUrl} or exists (select 1 from job_posting_alias u where u.posting_id = ${tables.jobPosting.id} and u.key = 'url:' || a.source_url))`,
			)
			.returning({ id: tables.jobPosting.id });
		if (scan?.complete || pruned.length > 0) await bumpJobPostingPoolRevision(tx);
		return { upsertedCount: unique.length, prunedCount: pruned.length };
	});
}

/** Only newly validated public content enters the global pool; historical private descriptions remain private. */
export async function ingestDiscoveredPosting(
	url: string,
	title: string,
	posting: NonNullable<Awaited<ReturnType<typeof readOpenPosting>>>,
	checkedAt: string | null,
	via: string,
) {
	const canonical = canonicalOpportunityUrl(url);
	if (!canonical) return undefined;
	const value = normalizedJobPostingSchema.parse({
		externalKey: `web:${createHash("sha256").update(canonical).digest("hex")}`,
		source: "web",
		applyUrl: posting.atsUrl ?? canonical,
		title: (posting.page?.role || title).slice(0, 500),
		company: (posting.page?.company || posting.company || new URL(canonical).hostname).slice(0, 500),
		location: posting.page?.location ?? "",
		isRemote: /(?:^|[·, -])remote(?:$|[·, -])/i.test(posting.page?.location ?? ""),
		description: posting.text,
		postedAt: new Date(posting.page?.publishedAt ?? checkedAt ?? new Date()),
		publicationKnown: Boolean(posting.page?.publishedAt),
		expiresAt: new Date(Date.now() + 45 * 86_400_000),
	});
	return await db.transaction((tx) =>
		upsertPosting(tx, value, checkedAt ? new Date(checkedAt) : null, via, [canonical]),
	);
}

/** Persist cadence across daemon restarts and refuse duplicate collectors. */
export async function claimSourceRun() {
	if (!env.DISCOVERY_ENABLED) return {};
	const key = "ats-source-run-v1";
	const now = new Date();
	await db
		.insert(tables.discoveryCache)
		.values({ key, freshUntil: new Date(0), staleUntil: new Date(Date.now() + 7 * 86_400_000) })
		.onConflictDoNothing();
	const lease = randomUUID();
	const rows = await db
		.update(tables.discoveryCache)
		.set({
			lease,
			leaseUntil: new Date(now.getTime() + 30 * 60_000),
			staleUntil: new Date(now.getTime() + 7 * 86_400_000),
		})
		.where(
			and(
				eq(tables.discoveryCache.key, key),
				lte(tables.discoveryCache.freshUntil, now),
				or(isNull(tables.discoveryCache.leaseUntil), lte(tables.discoveryCache.leaseUntil, now)),
			),
		)
		.returning({ key: tables.discoveryCache.key });
	return rows.length ? { runLease: lease } : { skip: true };
}
