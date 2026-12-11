import { and, asc, eq, lt, or, isNull, sql } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import * as tables from "@reactive-resume/db/schema";
import { DISCOVERY_POLICY } from "@reactive-resume/schema/career";
import { cachedRequest } from "../web-access/shared";
import { discoveryPosting } from "./discovery";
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
	const rows = await db
		.select({ posting: tables.jobPosting, userId: tables.careerOpportunity.userId })
		.from(tables.jobPosting)
		.innerJoin(tables.careerOpportunity, eq(tables.careerOpportunity.jobPostingId, tables.jobPosting.id))
		.innerJoin(tables.careerSchedule, eq(tables.careerSchedule.userId, tables.careerOpportunity.userId))
		.where(
			and(
				eq(tables.jobPosting.source, "web"),
				sql`not exists (select 1 from discovery_cache rechecked where rechecked.key = 'posting-recheck:' || ${tables.jobPosting.id} and rechecked.fresh_until > now())`,
				eq(tables.careerSchedule.kind, "discovery"),
				eq(tables.careerSchedule.enabled, true),
				eq(tables.careerSchedule.discoveryPolicy, DISCOVERY_POLICY),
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
