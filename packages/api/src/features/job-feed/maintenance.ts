import { and, asc, eq, lt, or, isNull, sql } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import * as tables from "@reactive-resume/db/schema";
import { cachedRequest } from "../web-access/shared";
import { collectProfileDiscovery, discoveryPosting, managedDiscoveryAvailable } from "./discovery";
import { ingestDiscoveredPosting } from "./internal-sync";
import { reconcileAccountPostings } from "./state";

/** Called by the existing backend dispatcher. PostgreSQL coordinates every deployment instance. */
export async function maintainDiscovery() {
	const signal = AbortSignal.timeout(45_000);
	await cachedRequest(["discovery-cleanup-v1"], null, signal, async () => {
		const now = new Date();
		// Bounded deletes avoid a cleanup transaction monopolizing the scheduler.
		await db.execute(
			sql`delete from discovery_cache where key in (select key from discovery_cache where stale_until < ${now} and fresh_until < ${now} and (lease_until is null or lease_until < ${now}) limit 500)`,
		);
		await db.execute(
			sql`delete from discovery_budget where key in (select key from discovery_budget where expires_at < ${now} limit 500)`,
		);
		await db.execute(
			sql`delete from discovery_usage where id in (select id from discovery_usage where created_at < ${new Date(Date.now() - 90 * 86_400_000)} limit 500)`,
		);
		return { completedAt: now.toISOString() };
	});
	const owners = await db
		.selectDistinct({ userId: tables.careerOpportunity.userId })
		.from(tables.careerOpportunity)
		.where(isNull(tables.careerOpportunity.jobPostingId))
		.limit(20);
	for (const owner of owners) await reconcileAccountPostings(owner.userId);

	if (managedDiscoveryAvailable()) {
		const dueProfiles = await db
			.select({ userId: tables.careerProfile.userId })
			.from(tables.careerProfile)
			.innerJoin(tables.user, eq(tables.user.id, tables.careerProfile.userId))
			.where(
				and(
					sql`(${tables.user.banned} is not true or ${tables.user.banExpires} <= now())`,
					sql`jsonb_array_length(coalesce(${tables.careerProfile.data}->'targetRoles', '[]'::jsonb)) > 0`,
					sql`not exists (select 1 from discovery_cache collected where collected.key = 'discovery-profile-collect:' || ${tables.careerProfile.userId} and collected.fresh_until > now())`,
				),
			)
			.orderBy(asc(tables.careerProfile.updatedAt))
			.limit(1);
		for (const { userId } of dueProfiles) {
			await cachedRequest(["discovery-profile-tick-v1", userId], null, signal, (sharedSignal) =>
				collectProfileDiscovery(userId, sharedSignal),
			).catch(() => undefined);
		}
	}

	const rows = await db
		.select({ posting: tables.jobPosting, userId: tables.careerOpportunity.userId })
		.from(tables.jobPosting)
		.innerJoin(tables.careerOpportunity, eq(tables.careerOpportunity.jobPostingId, tables.jobPosting.id))
		.innerJoin(tables.user, eq(tables.user.id, tables.careerOpportunity.userId))
		.where(
			and(
				eq(tables.jobPosting.source, "web"),
				sql`(${tables.user.banned} is not true or ${tables.user.banExpires} <= now())`,
				sql`not exists (select 1 from discovery_cache rechecked where rechecked.key = 'posting-recheck:' || ${tables.jobPosting.id} and rechecked.fresh_until > now())`,
				isNull(tables.careerOpportunity.dismissedAt),
				isNull(tables.careerOpportunity.trackedApplicationId),
				or(
					isNull(tables.jobPosting.lastCheckedAt),
					lt(tables.jobPosting.lastCheckedAt, new Date(Date.now() - 86_400_000)),
				),
			),
		)
		.orderBy(asc(tables.jobPosting.lastCheckedAt))
		.limit(2);
	for (const { posting, userId } of rows) {
		let delay = 15 * 60_000;
		try {
			await cachedRequest(["discovery-recheck-v1", posting.id], null, signal, async (sharedSignal) => {
				const checked = await discoveryPosting(userId, posting.applyUrl, sharedSignal);
				if (checked.posting)
					await ingestDiscoveredPosting(
						posting.applyUrl,
						posting.title,
						checked.posting,
						checked.checkedAt,
						posting.discoveredVia ?? "web",
					);
				else
					await db
						.update(tables.jobPosting)
						.set({ availability: checked.availability })
						.where(eq(tables.jobPosting.id, posting.id));
				return { checkedAt: checked.checkedAt };
			});
			delay = 86_400_000;
		} catch {
			/* Retain the true last successful check. Provider failures never close a role. */
		}
		const values = { freshUntil: new Date(Date.now() + delay), staleUntil: new Date(Date.now() + 7 * 86_400_000) };
		await db
			.insert(tables.discoveryCache)
			.values({ key: `posting-recheck:${posting.id}`, ...values })
			.onConflictDoUpdate({ target: tables.discoveryCache.key, set: values });
	}
}
