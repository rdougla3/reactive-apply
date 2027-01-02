import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import * as tables from "@reactive-resume/db/schema";
import { lockUser } from "../documents/ownership";
import { postingAliases } from "./postings";

/**
 * Add private associations only. Historical descriptions never become global posting content.
 * Performs lock-free indexed reads first and opens a write transaction only when unlinked rows actually resolve.
 */
export async function reconcileAccountPostings(userId: string) {
	const rows = await db
		.select({
			id: tables.careerOpportunity.id,
			url: tables.careerOpportunity.url,
			dismissedAt: tables.careerOpportunity.dismissedAt,
		})
		.from(tables.careerOpportunity)
		.where(and(eq(tables.careerOpportunity.userId, userId), isNull(tables.careerOpportunity.jobPostingId)))
		.orderBy(tables.careerOpportunity.id)
		.limit(500);
	if (!rows.length) return;

	const rowEntries = rows.map((row) => ({ row, aliasKeys: postingAliases(row.url) }));
	const allAliasKeys = [...new Set(rowEntries.flatMap((entry) => entry.aliasKeys))];
	const allUrls = [...new Set(rows.map((row) => row.url).filter(Boolean))];
	const [aliasHits, directHits] = await Promise.all([
		allAliasKeys.length
			? db
					.select({ key: tables.jobPostingAlias.key })
					.from(tables.jobPostingAlias)
					.where(inArray(tables.jobPostingAlias.key, allAliasKeys))
					.limit(1)
			: Promise.resolve([]),
		allUrls.length
			? db
					.select({ id: tables.jobPosting.id })
					.from(tables.jobPosting)
					.where(inArray(tables.jobPosting.applyUrl, allUrls))
					.limit(1)
			: Promise.resolve([]),
	]);
	if (!aliasHits.length && !directHits.length) return;

	const tuples = rowEntries.flatMap(({ row, aliasKeys }) =>
		(aliasKeys.length ? aliasKeys : [""]).map(
			(aliasKey) => sql`(${row.id}::text, ${aliasKey}::text, ${row.url}::text, ${Boolean(row.dismissedAt)}::boolean)`,
		),
	);
	if (!tuples.length) return;

	await db.transaction(async (tx) => {
		await lockUser(tx, userId);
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
				left join job_posting_alias jpa on c.alias_key <> '' and jpa.key = c.alias_key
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
				where co.id = r.opportunity_id and co.user_id = ${userId} and co.job_posting_id is null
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
