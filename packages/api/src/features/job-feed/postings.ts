import type { DbOrTx } from "@reactive-resume/db/client";
import type { normalizedJobPostingSchema } from "@reactive-resume/schema/job-feed";
import type z from "zod";
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import * as tables from "@reactive-resume/db/schema";
import { canonicalOpportunityUrl } from "@reactive-resume/schema/applications/posting-url";
import { postingEvidence } from "@reactive-resume/schema/job-feed-ranking";

export const JOB_POSTING_POOL_REV_KEY = "job-posting-pool-rev-v1";

/** O(1) pool watermark bumped when postings enter, leave, or change content/availability (skipping no-op rechecks). */
export async function bumpJobPostingPoolRevision(tx: DbOrTx) {
	const expiry = new Date(Date.now() + 30 * 86_400_000);
	const values = { value: randomUUID(), freshUntil: expiry, staleUntil: expiry };
	await tx
		.insert(tables.discoveryCache)
		.values({ key: JOB_POSTING_POOL_REV_KEY, ...values })
		.onConflictDoUpdate({ target: tables.discoveryCache.key, set: values });
}

export function postingAliases(address: string) {
	const canonical = canonicalOpportunityUrl(address);
	if (!canonical) return [];
	const url = new URL(canonical);
	const keys = [`url:${canonical}`];
	const ghJid = url.searchParams.get("gh_jid");
	if (ghJid && /^\d+$/.test(ghJid)) keys.push(`ats:greenhouse:${ghJid}`);
	if (/(^|\.)greenhouse\.io$/.test(url.hostname)) {
		const token = url.pathname.startsWith("/embed/job_app") ? url.searchParams.get("token") : null;
		const id = /\/jobs\/(\d+)/.exec(url.pathname)?.[1] ?? (token && /^\d+$/.test(token) ? token : null);
		if (id && id !== ghJid) keys.push(`ats:greenhouse:${id}`);
	}
	if (/(^|\.)lever\.co$/.test(url.hostname) || /(^|\.)ashbyhq\.com$/.test(url.hostname)) {
		const id = /[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}/i.exec(url.pathname)?.[0];
		if (id) keys.push(`ats:${url.hostname.endsWith("lever.co") ? "lever" : "ashby"}:${id.toLowerCase()}`);
	}
	return keys;
}

export async function upsertPosting(
	tx: DbOrTx,
	posting: z.output<typeof normalizedJobPostingSchema>,
	checkedAt: Date | null = new Date(),
	via?: string,
	alternateUrls: string[] = [],
) {
	const keys = [
		...new Set([
			...postingAliases(posting.applyUrl),
			...alternateUrls.flatMap(postingAliases),
			`external:${posting.externalKey}`,
		]),
	];
	const canonical = canonicalOpportunityUrl(posting.applyUrl);
	if (!canonical) throw new Error("Invalid public posting URL");
	// Lock every identity in a stable order: two URLs for the same ATS requisition must serialize too.
	for (const key of [...keys].sort()) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
	const [alias] = await tx
		.select()
		.from(tables.jobPostingAlias)
		.where(inArray(tables.jobPostingAlias.key, keys))
		.limit(1);
	const [existing] = alias
		? await tx.select().from(tables.jobPosting).where(eq(tables.jobPosting.id, alias.postingId))
		: await tx.select().from(tables.jobPosting).where(eq(tables.jobPosting.applyUrl, canonical)).limit(1);
	const values = {
		...posting,
		applyUrl: canonical,
		lastCheckedAt: checkedAt,
		availability: checkedAt ? "open" : "unknown",
		...postingEvidence(posting.location, posting.description, posting.isRemote),
		ingestedAt: new Date(),
		discoveredVia: via ?? existing?.discoveredVia ?? posting.source,
		expiresAt: new Date(Math.min(posting.expiresAt.getTime(), Date.now() + 45 * 86_400_000)),
	};
	let id = existing?.id;
	let poolChanged = !existing;
	if (existing) {
		const isWebShadowOfEmployerFeed = posting.source === "web" && existing.source !== "web";
		const nextAvailability = checkedAt ? "open" : existing.availability;
		if (isWebShadowOfEmployerFeed) {
			poolChanged = existing.availability !== nextAvailability;
		} else {
			poolChanged =
				existing.title !== values.title ||
				existing.company !== values.company ||
				existing.location !== values.location ||
				existing.description !== values.description ||
				existing.isRemote !== values.isRemote ||
				existing.experienceLevel !== values.experienceLevel ||
				existing.salaryMin !== values.salaryMin ||
				existing.salaryMax !== values.salaryMax ||
				existing.currency !== values.currency ||
				existing.availability !== values.availability;
		}
		// An employer feed is more authoritative than a search copy; preserve its structured fields.
		await tx
			.update(tables.jobPosting)
			.set(isWebShadowOfEmployerFeed ? { lastCheckedAt: checkedAt, availability: nextAvailability } : values)
			.where(eq(tables.jobPosting.id, existing.id));
	} else {
		const [row] = await tx
			.insert(tables.jobPosting)
			.values(values)
			.onConflictDoUpdate({ target: tables.jobPosting.externalKey, set: values })
			.returning({ id: tables.jobPosting.id });
		id = row?.id;
	}
	if (!id) throw new Error("Posting persistence failed");
	await tx
		.insert(tables.jobPostingAlias)
		.values(keys.map((key) => ({ key, postingId: id })))
		.onConflictDoNothing();
	if (poolChanged) await bumpJobPostingPoolRevision(tx);
	return id;
}
