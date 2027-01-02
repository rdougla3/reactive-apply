import type { DbOrTx } from "@reactive-resume/db/client";
import type { JobFeedFilters } from "@reactive-resume/schema/job-feed";
import { ORPCError } from "@orpc/server";
import { and, desc, eq, gt, ilike, inArray, isNull, like, not, notExists, or, sql } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import * as tables from "@reactive-resume/db/schema";
import { canonicalOpportunityUrl } from "@reactive-resume/schema/applications/posting-url";
import { careerProfileDataSchema } from "@reactive-resume/schema/career";
import { rankJobPosting, postingEvidence, roleSynonyms } from "@reactive-resume/schema/job-feed-ranking";
import { countryForTimeZone } from "@reactive-resume/utils/region";
import { activeApplications } from "../applications/access";
import { ensureApplicationDraftResume } from "../applications/draft-copy";
import { findTrackedPosting } from "../applications/duplicates";
import { ensureApplicationPipeline } from "../applications/lanes";
import { matchPosting } from "../career/matching";
import { lockUser } from "../documents/ownership";
import { requestKey } from "../web-access/shared";
import { managedDiscoveryAvailable } from "./discovery";
import { JOB_POSTING_POOL_REV_KEY, postingAliases } from "./postings";
import { reconcileAccountPostings } from "./state";

const j = tables.jobPosting;

const RANKED_CACHE_PREFIX = "job-feed-ranked-v2:";
const RANKED_FRESH_TTL_MS = 5 * 60_000;
const RANKED_STALE_TTL_MS = 24 * 60 * 60_000;
const CACHED_CANDIDATE_CAP = 65;

let registerBackgroundTask: ((promise: Promise<unknown>) => void) | undefined;

/** Allows runtimes with request-scoped DB pools (e.g. Cloudflare Workers) to extend pool lifetime until SWR finishes. */
export function configureJobFeedBackgroundLifetime(register: (promise: Promise<unknown>) => void) {
	registerBackgroundTask = register;
}

function trackBackgroundWork(promise: Promise<unknown>) {
	const guarded = promise.catch(() => undefined);
	registerBackgroundTask?.(guarded);
}

const wordsMatch = (query: string, text: string) =>
	query
		.replace(/["']/g, "")
		.split(/\s+OR\s+|\s+/i)
		.filter(Boolean)
		.some((word) => text.toLowerCase().includes(word.toLowerCase()));

const literalLike = (value: string) => `%${value.replace(/[\\%_]/g, "\\$&")}%`;
const annualPay = (pay: { amount: number | null; period: string }) =>
	pay.amount === null ? null : pay.amount * (pay.period === "hour" ? 2080 : pay.period === "month" ? 12 : 1);
const normalizeCompanyRole = (company: string, role: string) =>
	`${company.trim().toLowerCase().replace(/\s+/g, " ")}::${role.trim().toLowerCase().replace(/\s+/g, " ")}`;

async function profileFor(userId: string, reader: DbOrTx = db) {
	const [row] = await reader
		.select({
			timezone: tables.user.timezone,
			profileData: tables.careerProfile.data,
		})
		.from(tables.user)
		.leftJoin(tables.careerProfile, eq(tables.careerProfile.userId, tables.user.id))
		.where(eq(tables.user.id, userId));
	const profile = careerProfileDataSchema.parse(row?.profileData ?? {});
	const country = countryForTimeZone(row?.timezone ?? "UTC");
	return { ...profile, searchRegions: profile.searchRegions ?? (country ? [country] : []) };
}

type ProfileWithRegions = Awaited<ReturnType<typeof profileFor>>;

type CachedPublicCandidate = {
	id: string;
	externalKey: string;
	source: string;
	company: string;
	title: string;
	location: string;
	isRemote: boolean;
	experienceLevel: string | null;
	salaryMin: number | null;
	salaryMax: number | null;
	currency: string | null;
	applyUrl: string;
	postedAt: string;
	firstSeenAt: string;
	ingestedAt: string;
	expiresAt: string;
	lastCheckedAt: string | null;
	availability: string;
	discoveredVia: string | null;
	publicationKnown: boolean;
	score: number;
	scoreVersion: number;
	titleRelevance: number;
	evidenceCoverage: number;
	uncertainties: string[];
	matches: string[];
	unknowns: ("salary" | "office")[];
	keywordOverlap: string[];
};

type RankedCacheValue = {
	poolRevision: string;
	computedAt: string;
	items: CachedPublicCandidate[];
};

function isRankedCacheValue(value: unknown): value is RankedCacheValue {
	if (!value || typeof value !== "object") return false;
	const record = value as Partial<RankedCacheValue>;
	return typeof record.poolRevision === "string" && Array.isArray(record.items);
}

function buildFilterQuery(filters: JobFeedFilters, profile: ProfileWithRegions): string {
	if (filters.query !== undefined) return filters.query.trim();
	const uniqueWords = [
		...new Set(
			profile.targetRoles
				.flatMap(roleSynonyms)
				.flatMap((role) => role.replaceAll('"', " ").split(/\s+/))
				.filter(Boolean),
		),
	];
	return uniqueWords.join(" OR ");
}

const jobPostingSelectColumns = {
	id: j.id,
	externalKey: j.externalKey,
	source: j.source,
	company: j.company,
	title: j.title,
	location: j.location,
	isRemote: j.isRemote,
	experienceLevel: j.experienceLevel,
	salaryMin: j.salaryMin,
	salaryMax: j.salaryMax,
	currency: j.currency,
	applyUrl: j.applyUrl,
	description: j.description,
	postedAt: j.postedAt,
	firstSeenAt: j.firstSeenAt,
	lastCheckedAt: j.lastCheckedAt,
	availability: j.availability,
	missingScans: j.missingScans,
	workplace: j.workplace,
	allowedCountries: j.allowedCountries,
	excludedCountries: j.excludedCountries,
	publicationKnown: j.publicationKnown,
	discoveredVia: j.discoveredVia,
	ingestedAt: j.ingestedAt,
	expiresAt: j.expiresAt,
};

function compareRankedItems<
	T extends {
		id: string;
		score: number;
		titleRelevance: number;
		lastCheckedAt: string | null;
		publicationKnown: boolean;
		postedAt: string;
	},
>(a: T, b: T) {
	return (
		b.score - a.score ||
		b.titleRelevance - a.titleRelevance ||
		(b.lastCheckedAt ?? "").localeCompare(a.lastCheckedAt ?? "") ||
		(b.publicationKnown ? b.postedAt : "").localeCompare(a.publicationKnown ? a.postedAt : "") ||
		a.id.localeCompare(b.id)
	);
}

async function computePublicCandidates(userId: string, filters: JobFeedFilters, profile: ProfileWithRegions) {
	const query = buildFilterQuery(filters, profile);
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
		? sql`(ts_rank_cd(${j.searchVector}, ${tsquery}) + CASE WHEN ${locationMatch} THEN 0.1 ELSE 0 END) DESC`
		: sql`(CASE WHEN ${locationMatch} THEN 1 ELSE 0 END) DESC`;
	const now = new Date();
	const rows = await db
		.select(jobPostingSelectColumns)
		.from(j)
		.where(
			and(
				gt(j.expiresAt, now),
				not(eq(j.availability, "closed")),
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
				hasQueryNodes ? sql`${j.searchVector} @@ ${tsquery}` : undefined,
			),
		)
		.orderBy(rankOrder, desc(j.postedAt), j.id)
		.limit(200);

	const webFreshCutoff = now.getTime() - 7 * 86_400_000;
	const descriptionsById = new Map<string, string>();
	const eligible: CachedPublicCandidate[] = [];

	for (const row of rows) {
		if (row.source === "web" && (row.lastCheckedAt?.getTime() ?? 0) < webFreshCutoff) continue;
		const ranking = rankJobPosting(row, profile, now);
		if (!ranking.eligible) continue;
		const match = matchPosting(
			{ role: row.title, location: row.location, description: row.description, snippet: "" },
			profile,
		);
		descriptionsById.set(row.id, row.description);
		eligible.push({
			id: row.id,
			externalKey: row.externalKey,
			source: row.source,
			company: row.company,
			title: row.title,
			location: row.location,
			isRemote: row.isRemote,
			experienceLevel: row.experienceLevel,
			salaryMin: row.salaryMin,
			salaryMax: row.salaryMax,
			currency: row.currency,
			applyUrl: row.applyUrl,
			postedAt: row.postedAt.toISOString(),
			firstSeenAt: row.firstSeenAt.toISOString(),
			ingestedAt: row.ingestedAt.toISOString(),
			expiresAt: row.expiresAt.toISOString(),
			lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
			availability: row.availability,
			discoveredVia: row.discoveredVia,
			publicationKnown: row.publicationKnown,
			score: ranking.score,
			scoreVersion: ranking.scoreVersion,
			titleRelevance: ranking.titleRelevance,
			evidenceCoverage: ranking.evidenceCoverage,
			uncertainties: ranking.uncertainties,
			matches: match.matches,
			unknowns: match.unknowns,
			keywordOverlap: match.keywordOverlap,
		});
	}

	eligible.sort(compareRankedItems);
	return {
		candidates: eligible.slice(0, CACHED_CANDIDATE_CAP),
		descriptionsById,
	};
}

const inflightRankedRefreshes = new Map<string, Promise<Awaited<ReturnType<typeof computePublicCandidates>>>>();

function refreshRankedPool(
	cacheKey: string,
	userId: string,
	filters: JobFeedFilters,
	profile: ProfileWithRegions,
	poolRevision: string,
) {
	const inflightKey = `${cacheKey}:${poolRevision}`;
	const existing = inflightRankedRefreshes.get(inflightKey);
	if (existing) return existing;

	const run = (async () => {
		const computed = await computePublicCandidates(userId, filters, profile);
		const now = Date.now();
		const cacheEntry = {
			userId,
			value: {
				poolRevision,
				computedAt: new Date(now).toISOString(),
				items: computed.candidates,
			} satisfies RankedCacheValue,
			freshUntil: new Date(now + RANKED_FRESH_TTL_MS),
			staleUntil: new Date(now + RANKED_STALE_TTL_MS),
			lease: null,
			leaseUntil: null,
		};
		await db
			.insert(tables.discoveryCache)
			.values({ key: cacheKey, ...cacheEntry })
			.onConflictDoUpdate({ target: tables.discoveryCache.key, set: cacheEntry });
		return computed;
	})().finally(() => {
		inflightRankedRefreshes.delete(inflightKey);
	});

	inflightRankedRefreshes.set(inflightKey, run);
	return run;
}

async function applyLiveOverlay(
	userId: string,
	filters: JobFeedFilters,
	profile: ProfileWithRegions,
	publicCandidates: CachedPublicCandidate[],
	preloadedDescriptions?: Map<string, string>,
) {
	const [opportunities, applications, dismissals] = await Promise.all([
		db
			.select({
				id: tables.careerOpportunity.id,
				jobPostingId: tables.careerOpportunity.jobPostingId,
				url: tables.careerOpportunity.url,
				role: tables.careerOpportunity.role,
				company: tables.careerOpportunity.company,
				location: tables.careerOpportunity.location,
				snippet: sql<string>`case when ${tables.careerOpportunity.jobPostingId} is null then ${tables.careerOpportunity.snippet} else '' end`,
				description: sql<string>`case when ${tables.careerOpportunity.jobPostingId} is null then ${tables.careerOpportunity.description} else '' end`,
				discoverySource: tables.careerOpportunity.discoverySource,
				seenAt: tables.careerOpportunity.seenAt,
				firstSeenAt: tables.careerOpportunity.firstSeenAt,
				lastSeenAt: tables.careerOpportunity.lastSeenAt,
				dismissedAt: tables.careerOpportunity.dismissedAt,
				trackedApplicationId: tables.careerOpportunity.trackedApplicationId,
			})
			.from(tables.careerOpportunity)
			.where(eq(tables.careerOpportunity.userId, userId)),
		db
			.select({
				id: tables.application.id,
				url: tables.application.sourceUrl,
				company: tables.application.company,
				role: tables.application.role,
			})
			.from(tables.application)
			.where(activeApplications(userId)),
		db
			.select({ jobPostingId: tables.jobPostingDismissal.jobPostingId })
			.from(tables.jobPostingDismissal)
			.where(eq(tables.jobPostingDismissal.userId, userId)),
	]);

	const activeApplicationIds = new Set(applications.map((app) => app.id));
	const hiddenCompanyRoles = new Set(
		applications
			.filter((app) => app.company.trim() && app.role.trim())
			.map((app) => normalizeCompanyRole(app.company, app.role)),
	);
	const isHiddenOpportunity = (row: (typeof opportunities)[number]) =>
		Boolean(row.dismissedAt || (row.trackedApplicationId && activeApplicationIds.has(row.trackedApplicationId)));

	const hiddenUrls = new Set<string | null>();
	for (const row of opportunities) {
		if (isHiddenOpportunity(row)) hiddenUrls.add(canonicalOpportunityUrl(row.url));
	}
	for (const app of applications) {
		if (app.url) hiddenUrls.add(canonicalOpportunityUrl(app.url));
	}

	const hiddenKeys = [...hiddenUrls].filter((url): url is string => Boolean(url)).flatMap(postingAliases);
	const hiddenAliases = hiddenKeys.length
		? await db
				.select({ postingId: tables.jobPostingAlias.postingId })
				.from(tables.jobPostingAlias)
				.where(inArray(tables.jobPostingAlias.key, hiddenKeys))
		: [];

	const hiddenIds = new Set<string>([
		...dismissals.map((row) => row.jobPostingId),
		...opportunities.filter(isHiddenOpportunity).flatMap((row) => (row.jobPostingId ? [row.jobPostingId] : [])),
		...hiddenAliases.map((row) => row.postingId),
	]);

	const opportunityByPostingId = new Map<string, (typeof opportunities)[number]>();
	for (const opp of opportunities) {
		if (opp.jobPostingId && !opportunityByPostingId.has(opp.jobPostingId)) {
			opportunityByPostingId.set(opp.jobPostingId, opp);
		}
	}

	const now = new Date();
	const todayIsoDate = now.toISOString().slice(0, 10);
	const webFreshCutoff = now.getTime() - 7 * 86_400_000;

	const survivingPublic = publicCandidates.filter((row) => {
		const canonicalUrl = canonicalOpportunityUrl(row.applyUrl);
		return (
			!hiddenIds.has(row.id) &&
			!hiddenUrls.has(canonicalUrl) &&
			!hiddenCompanyRoles.has(normalizeCompanyRole(row.company, row.title)) &&
			row.availability !== "closed" &&
			new Date(row.expiresAt).getTime() > now.getTime() &&
			(row.source !== "web" || new Date(row.lastCheckedAt ?? 0).getTime() >= webFreshCutoff)
		);
	});

	// Hydrate description and verify live availability/expiry for the top slice on cache hits.
	const inspectSlice = survivingPublic.slice(0, Math.min(survivingPublic.length, filters.limit + 10));
	let livePostingById: Map<
		string,
		{ description: string; availability: string; expiresAt: Date; lastCheckedAt: Date | null }
	> | null = null;
	if (!preloadedDescriptions && inspectSlice.length > 0) {
		const liveRows = await db
			.select({
				id: j.id,
				description: j.description,
				availability: j.availability,
				expiresAt: j.expiresAt,
				lastCheckedAt: j.lastCheckedAt,
			})
			.from(j)
			.where(
				and(
					inArray(
						j.id,
						inspectSlice.map((item) => item.id),
					),
					gt(j.expiresAt, now),
					not(eq(j.availability, "closed")),
				),
			);
		livePostingById = new Map(liveRows.map((row) => [row.id, row]));
	}

	const hydratedPublic = [];
	const urls = new Set<string | null>();
	for (const row of inspectSlice) {
		let description = preloadedDescriptions?.get(row.id);
		let lastCheckedAt = row.lastCheckedAt;
		let availability = row.availability;
		let expiresAt = row.expiresAt;
		if (livePostingById) {
			const live = livePostingById.get(row.id);
			if (!live) continue;
			if (row.source === "web" && (live.lastCheckedAt?.getTime() ?? 0) < webFreshCutoff) continue;
			description = live.description;
			lastCheckedAt = live.lastCheckedAt?.toISOString() ?? null;
			availability = live.availability;
			expiresAt = live.expiresAt.toISOString();
		}
		const opp = opportunityByPostingId.get(row.id);
		const firstSeenIso = opp ? opp.firstSeenAt.toISOString() : row.firstSeenAt;
		urls.add(canonicalOpportunityUrl(row.applyUrl));
		hydratedPublic.push({
			...row,
			description: description ?? "",
			lastCheckedAt,
			availability,
			expiresAt,
			unseen: !opp?.seenAt,
			newToday: firstSeenIso.slice(0, 10) === todayIsoDate,
		});
	}

	const query = buildFilterQuery(filters, profile);
	for (const row of opportunities) {
		const url = canonicalOpportunityUrl(row.url);
		if (row.jobPostingId || isHiddenOpportunity(row) || hiddenUrls.has(url) || urls.has(url)) continue;
		const company = row.company || new URL(row.url).hostname;
		if (hiddenCompanyRoles.has(normalizeCompanyRole(company, row.role))) continue;
		const isRemote = /^remote\b/i.test(row.location);
		if ((filters.remoteOnly ?? profile.maxOfficeDays === 0) && !isRemote) continue;
		const description = row.description || row.snippet;
		if (query && !wordsMatch(query, `${row.role} ${description}`)) continue;

		const evidence = postingEvidence(row.location, row.description, isRemote);
		const ranking = rankJobPosting(
			{
				title: row.role,
				company,
				location: row.location,
				description,
				isRemote,
				workplace: evidence.workplace,
				allowedCountries: evidence.allowedCountries,
				excludedCountries: [],
				experienceLevel: null,
				salaryMin: null,
				salaryMax: null,
				currency: null,
				lastCheckedAt: row.discoverySource?.checkedAt ?? null,
			},
			profile,
			now,
		);
		if (!ranking.eligible) continue;
		const match = matchPosting(row, profile);
		urls.add(url);
		hydratedPublic.push({
			id: `career:${row.id}`,
			externalKey: `career:${row.id}`,
			source: "web",
			company,
			title: row.role,
			location: row.location,
			description,
			applyUrl: row.url,
			isRemote,
			experienceLevel: null,
			salaryMin: null,
			salaryMax: null,
			currency: null,
			availability: "unknown",
			discoveredVia: "web",
			publicationKnown: false,
			postedAt: row.firstSeenAt.toISOString(),
			firstSeenAt: row.firstSeenAt.toISOString(),
			ingestedAt: row.lastSeenAt.toISOString(),
			expiresAt: new Date(now.getTime() + 86_400_000).toISOString(),
			lastCheckedAt: row.discoverySource?.checkedAt ?? null,
			unseen: !row.seenAt,
			newToday: row.firstSeenAt.toISOString().slice(0, 10) === todayIsoDate,
			score: ranking.score,
			scoreVersion: ranking.scoreVersion,
			titleRelevance: ranking.titleRelevance,
			evidenceCoverage: ranking.evidenceCoverage,
			uncertainties: ranking.uncertainties,
			matches: match.matches,
			unknowns: match.unknowns,
			keywordOverlap: match.keywordOverlap,
		});
	}

	return hydratedPublic.sort(compareRankedItems).slice(0, filters.limit);
}

export const jobFeedService = {
	async recommended(userId: string, filters: JobFeedFilters) {
		await reconcileAccountPostings(userId);
		const profile = await profileFor(userId);
		const cacheKey = `${RANKED_CACHE_PREFIX}${requestKey([
			userId,
			profile,
			{
				query: filters.query ?? "",
				remoteOnly: filters.remoteOnly ?? null,
				experienceLevel: filters.experienceLevel ?? null,
			},
		])}`;
		const cacheRows = await db
			.select()
			.from(tables.discoveryCache)
			.where(inArray(tables.discoveryCache.key, [JOB_POSTING_POOL_REV_KEY, cacheKey]));
		const poolRevRow = cacheRows.find((row) => row.key === JOB_POSTING_POOL_REV_KEY);
		const cacheRow = cacheRows.find((row) => row.key === cacheKey);
		const poolRevision = typeof poolRevRow?.value === "string" ? poolRevRow.value : "initial";
		const cached = isRankedCacheValue(cacheRow?.value) ? cacheRow.value : null;
		const now = new Date();

		if (cached && cacheRow && cached.poolRevision === poolRevision) {
			if (cacheRow.freshUntil > now) {
				return await applyLiveOverlay(userId, filters, profile, cached.items);
			}
			if (cacheRow.staleUntil > now) {
				trackBackgroundWork(refreshRankedPool(cacheKey, userId, filters, profile, poolRevision));
				return await applyLiveOverlay(userId, filters, profile, cached.items);
			}
		}

		try {
			const fresh = await refreshRankedPool(cacheKey, userId, filters, profile, poolRevision);
			return await applyLiveOverlay(userId, filters, profile, fresh.candidates, fresh.descriptionsById);
		} catch (error) {
			if (cached && cacheRow && cacheRow.staleUntil > now) {
				return await applyLiveOverlay(userId, filters, profile, cached.items);
			}
			throw error;
		}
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
		const saved = await db.transaction(async (tx) => {
			await lockUser(tx, userId);
			const [posting] = await tx.select(jobPostingSelectColumns).from(j).where(eq(j.id, jobPostingId));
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
		await ensureApplicationDraftResume(userId, saved.applicationId);
		return saved;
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
			const owned = await tx
				.select({
					jobPostingId: tables.careerOpportunity.jobPostingId,
					url: tables.careerOpportunity.url,
				})
				.from(tables.careerOpportunity)
				.where(eq(tables.careerOpportunity.userId, userId));
			const careerIds = ids.filter((id) => id.startsWith("career:")).map((id) => id.slice(7));
			const publicIds = ids.filter((id) => !id.startsWith("career:"));
			await tx
				.update(tables.careerOpportunity)
				.set({ seenAt: new Date() })
				.where(
					and(
						eq(tables.careerOpportunity.userId, userId),
						or(
							publicIds.length ? inArray(tables.careerOpportunity.jobPostingId, publicIds) : undefined,
							careerIds.length ? inArray(tables.careerOpportunity.id, careerIds) : undefined,
						),
					),
				);
			const postings = publicIds.length
				? await tx.select(jobPostingSelectColumns).from(j).where(inArray(j.id, publicIds))
				: [];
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
			await tx
				.delete(tables.discoveryCache)
				.where(
					and(eq(tables.discoveryCache.userId, userId), like(tables.discoveryCache.key, `${RANKED_CACHE_PREFIX}%`)),
				);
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
