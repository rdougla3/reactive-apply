import { and, eq, isNull, sql } from "drizzle-orm";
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
			.select({
				id: tables.careerOpportunity.id,
				url: tables.careerOpportunity.url,
				dismissedAt: tables.careerOpportunity.dismissedAt,
			})
			.from(tables.careerOpportunity)
			.where(and(eq(tables.careerOpportunity.userId, userId), isNull(tables.careerOpportunity.jobPostingId)))
			.orderBy(sql`case when ${tables.careerOpportunity.id} > ${cursor} then 0 else 1 end`, tables.careerOpportunity.id)
			.limit(200);
		if (!rows.length) return;

		const values = { value: rows.at(-1)?.id ?? null, staleUntil: new Date(Date.now() + 7 * 86_400_000) };
		await tx
			.insert(tables.discoveryCache)
			.values({ key, userId, ...values })
			.onConflictDoUpdate({ target: tables.discoveryCache.key, set: values });

		const tuples = rows.flatMap((row) =>
			postingAliases(row.url).map(
				(aliasKey) => sql`(${row.id}::text, ${aliasKey}::text, ${row.url}::text, ${Boolean(row.dismissedAt)}::boolean)`,
			),
		);
		if (!tuples.length) return;

		await tx.execute(sql`
			with candidates(opportunity_id, alias_key, raw_url, is_dismissed) as (
				values ${sql.join(tuples, sql`, `)}
			),
			resolved as (
				select distinct on (c.opportunity_id)
					c.opportunity_id,
					coalesce(jp_alias.id, jp_direct.id) as posting_id,
					c.is_dismissed
				from candidates c
				left join job_posting_alias jpa on jpa.key = c.alias_key
				left join job_posting jp_alias on jp_alias.id = jpa.posting_id
				left join job_posting jp_direct on jp_alias.id is null and jp_direct.apply_url = c.raw_url
				where coalesce(jp_alias.id, jp_direct.id) is not null
				order by c.opportunity_id, (jp_alias.id is not null) desc
			),
			updated as (
				update career_opportunity co
				set job_posting_id = r.posting_id,
					updated_at = co.updated_at
				from resolved r
				where co.id = r.opportunity_id and co.user_id = ${userId}
				returning r.posting_id, r.is_dismissed
			)
			insert into job_posting_dismissal (user_id, job_posting_id)
			select distinct ${userId}, u.posting_id
			from updated u
			where u.is_dismissed
			on conflict do nothing
		`);
	});
}
