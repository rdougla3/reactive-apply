import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import * as tables from "@reactive-resume/db/schema";
import { lockUser } from "../documents/ownership";
import { postingAliases } from "./postings";

/** Add private associations only. Historical descriptions never become global posting content. Reentrant/chunked. */
export async function reconcileAccountPostings(userId: string) {
	await db.transaction(async (tx) => {
		await lockUser(tx, userId);
		const key = `discovery-association:${userId}`;
		const [marker] = await tx.select().from(tables.discoveryCache).where(eq(tables.discoveryCache.key, key));
		const cursor = typeof marker?.value === "string" ? marker.value : "";
		const rows = await tx
			.select()
			.from(tables.careerOpportunity)
			.where(and(eq(tables.careerOpportunity.userId, userId), isNull(tables.careerOpportunity.jobPostingId)))
			.orderBy(sql`case when ${tables.careerOpportunity.id} > ${cursor} then 0 else 1 end`, tables.careerOpportunity.id)
			.limit(200);
		if (rows.length) {
			const values = { value: rows.at(-1)?.id ?? null, staleUntil: new Date(Date.now() + 7 * 86_400_000) };
			await tx
				.insert(tables.discoveryCache)
				.values({ key, userId, ...values })
				.onConflictDoUpdate({ target: tables.discoveryCache.key, set: values });
		}
		for (const row of rows) {
			const keys = postingAliases(row.url);
			if (!keys.length) continue;
			const [alias] = await tx
				.select()
				.from(tables.jobPostingAlias)
				.where(inArray(tables.jobPostingAlias.key, keys))
				.limit(1);
			const [posting] = alias
				? await tx.select().from(tables.jobPosting).where(eq(tables.jobPosting.id, alias.postingId))
				: await tx.select().from(tables.jobPosting).where(eq(tables.jobPosting.applyUrl, row.url)).limit(1);
			if (!posting) continue;
			await tx
				.update(tables.careerOpportunity)
				.set({ jobPostingId: posting.id, updatedAt: row.updatedAt })
				.where(eq(tables.careerOpportunity.id, row.id));
			if (row.dismissedAt)
				await tx.insert(tables.jobPostingDismissal).values({ userId, jobPostingId: posting.id }).onConflictDoNothing();
		}
	});
}
