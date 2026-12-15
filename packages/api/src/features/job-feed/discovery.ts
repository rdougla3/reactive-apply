import { eq, and, sql, inArray } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import { careerProfile, careerSchedule, discoveryCache, jobPosting, user } from "@reactive-resume/db/schema";
import { env } from "@reactive-resume/env/server";
import { canonicalOpportunityUrl } from "@reactive-resume/schema/applications/posting-url";
import { careerProfileDataSchema } from "@reactive-resume/schema/career";
import { countryForTimeZone, countryName } from "@reactive-resume/utils/region";
import { inspectPosting, searchJobPostings, isListingUrl } from "../applications/posting";
import { WebAccessError } from "../web-access/contracts";
import { searchExa } from "../web-access/exa";
import { cachedRequest, requestKey, providerRequest, postingReader } from "../web-access/shared";
import { ingestDiscoveredPosting } from "./internal-sync";

export const managedDiscoveryAvailable = () =>
	env.DISCOVERY_ENABLED &&
	Boolean(env.WEB_SEARCH_SEARXNG_URL || (env.WEB_ACCESS_PROVIDER === "exa" && env.WEB_ACCESS_API_KEY));
const connection = () =>
	env.WEB_ACCESS_PROVIDER === "exa" && env.WEB_ACCESS_API_KEY
		? { provider: "exa" as const, apiKey: env.WEB_ACCESS_API_KEY }
		: null;

async function assertDiscoveryAccount(userId: string) {
	const [active] = await db
		.select({ id: user.id })
		.from(user)
		.leftJoin(careerProfile, eq(careerProfile.userId, user.id))
		.leftJoin(
			careerSchedule,
			and(eq(careerSchedule.userId, user.id), eq(careerSchedule.kind, "discovery"), eq(careerSchedule.enabled, true)),
		)
		.where(
			and(
				eq(user.id, userId),
				sql`(${user.banned} is not true or ${user.banExpires} <= now())`,
				sql`(jsonb_array_length(coalesce(${careerProfile.data}->'targetRoles', '[]'::jsonb)) > 0 or ${careerSchedule.id} is not null)`,
			),
		)
		.limit(1);
	if (!active) throw new WebAccessError("unavailable");
}

async function searchQuery(
	userId: string,
	query: string,
	scope: { regions: string[]; locations: string[] },
	signal: AbortSignal,
) {
	const [profile] = await db.select().from(careerProfile).where(eq(careerProfile.userId, userId));
	const normalized = (value: string) => value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
	const structured = profile?.data.targetRoles.some((role) =>
		[role, ...scope.locations.flatMap((place) => [`${role} ${place}`, `${role} · ${place}`])].some(
			(text) => normalized(text) === normalized(query),
		),
	);
	const owner = structured ? null : userId;
	const queryLocations = owner ? scope.locations : [];
	const regions: (string | undefined)[] = scope.regions.length ? scope.regions : [undefined];
	const outcomes = await Promise.allSettled(
		regions.map((region) =>
			cachedRequest(
				[
					"discovery-search-v1",
					normalized(query),
					region,
					queryLocations,
					owner,
					env.WEB_SEARCH_SEARXNG_URL,
					env.DISCOVERY_EXA_SEARCH_TYPE,
				],
				owner,
				signal,
				async (sharedSignal) => {
					await assertDiscoveryAccount(userId);
					let hits: Awaited<ReturnType<typeof searchJobPostings>> = [];
					let searchError: unknown;
					if (env.WEB_SEARCH_SEARXNG_URL) {
						try {
							hits = await providerRequest("searxng", sharedSignal, async () => {
								await assertDiscoveryAccount(userId);
								return searchJobPostings(query, {
									userId,
									connection: null,
									signal: sharedSignal,
									locations: queryLocations,
									regions: region ? [region] : [],
								});
							});
						} catch (error) {
							searchError = error;
							if (sharedSignal.aborted || (error instanceof WebAccessError && error.reason === "unsafe-url"))
								throw error;
						}
					}
					if (hits.length) return hits.map((hit) => ({ ...hit, provider: "searxng" }));
					const exa = connection();
					if (!exa) {
						if (searchError) throw searchError;
						if (!env.WEB_SEARCH_SEARXNG_URL) throw new WebAccessError("unavailable");
						return hits.map((hit) => ({ ...hit, provider: "searxng" }));
					}
					return await cachedRequest(
						["discovery-exa-v1", normalized(query), region, owner, env.DISCOVERY_EXA_SEARCH_TYPE],
						owner,
						sharedSignal,
						async (exaSignal) => {
							const queryText = `${query}${region ? ` in ${countryName(region, "en")}` : ""} job posting`;
							return (
								await providerRequest("exa", exaSignal, async () => {
									await assertDiscoveryAccount(userId);
									return searchExa(queryText, { userId, connection: exa, signal: exaSignal, region });
								})
							)
								.filter((hit) => !isListingUrl(hit.url))
								.map((hit) => ({ url: hit.url, title: hit.title, description: hit.snippet ?? "", provider: "exa" }));
						},
					);
				},
				(value) => (value.length ? 86_400_000 : 6 * 3_600_000),
			),
		),
	);
	if (!outcomes.some((row) => row.status === "fulfilled")) throw new WebAccessError("unavailable");
	const results = outcomes.filter((row) => row.status === "fulfilled").flatMap((row) => row.value);
	const seen = new Set<string>();
	return results.filter((hit) => !seen.has(hit.url) && Boolean(seen.add(hit.url))).slice(0, 10);
}

export async function discoveryPosting(userId: string, url: string, signal: AbortSignal) {
	return await cachedRequest(["discovery-posting-v1", requestKey(url)], null, signal, (signal) =>
		postingReader(signal, async () => {
			let inspected;
			try {
				inspected = await inspectPosting(url, { userId, connection: null, signal });
			} catch (error) {
				if (signal.aborted || (error instanceof WebAccessError && error.reason === "unsafe-url")) throw error;
				const exa = connection();
				if (!exa) throw error;
				inspected = await providerRequest("exa", signal, async () => {
					await assertDiscoveryAccount(userId);
					return inspectPosting(url, { userId, connection: exa, signal });
				});
			}
			return { ...inspected, checkedAt: inspected.checkedAt ?? null };
		}),
	);
}

/** Default profile searches rotate three combinations daily; custom text preserves its private scope. */
export async function discoverySearch(
	userId: string,
	query: string,
	scope: { regions: string[]; locations: string[] },
	signal: AbortSignal,
) {
	const [profile] = await db.select().from(careerProfile).where(eq(careerProfile.userId, userId));
	const data = profile?.data;
	const normalize = (text: string) => text.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
	let queries = [query];
	if (data && normalize(query) === normalize([...data.targetRoles, ...data.locations].join(" · "))) {
		const combinations = data.targetRoles.flatMap((role) =>
			(scope.locations.length ? scope.locations : [""]).map((place) => `${role}${place ? ` · ${place}` : ""}`),
		);
		const offset = combinations.length ? (Math.floor(Date.now() / 86_400_000) * 3) % combinations.length : 0;
		queries = [...combinations.slice(offset), ...combinations.slice(0, offset)].slice(0, 3);
	}
	const found = await Promise.allSettled(queries.map((text) => searchQuery(userId, text, scope, signal)));
	const completed = found.filter((row) => row.status === "fulfilled").flatMap((row) => row.value);
	if (!found.some((row) => row.status === "fulfilled")) throw new WebAccessError("unavailable");
	const seen = new Set<string>();
	return completed.filter((row) => !seen.has(row.url) && Boolean(seen.add(row.url))).slice(0, 10);
}

export function defaultProfileDiscoveryQuery(
	data: Pick<ReturnType<typeof careerProfileDataSchema.parse>, "targetRoles" | "locations">,
) {
	return [...data.targetRoles, ...data.locations].join(" · ");
}

/**
 * Server-driven open-web collection from `Career → Preferences`. Populates the shared `job_posting` pool directly so
 * `Roles` stays current even when the user has not configured a separate alert schedule.
 */
export async function collectProfileDiscovery(userId: string, signal: AbortSignal) {
	if (!managedDiscoveryAvailable()) return { status: "ready" as const, ingested: 0 };
	const [profileRow] = await db.select().from(careerProfile).where(eq(careerProfile.userId, userId));
	const profile = careerProfileDataSchema.parse(profileRow?.data ?? {});
	if (!profile.targetRoles.length) return { status: "ready" as const, ingested: 0 };
	const [owner] = await db.select({ timezone: user.timezone }).from(user).where(eq(user.id, userId));
	const country = countryForTimeZone(owner?.timezone ?? "UTC");
	const regions = profile.searchRegions ?? (country ? [country] : []);
	const query = defaultProfileDiscoveryQuery(profile);

	let status: "ready" | "deferred" = "ready";
	let ingested = 0;
	let delay = 12 * 3_600_000;
	try {
		const hits = await discoverySearch(userId, query, { regions, locations: profile.locations }, signal);
		const candidates = new Map<string, (typeof hits)[number]>();
		for (const hit of hits) {
			const canonical = canonicalOpportunityUrl(hit.url);
			if (canonical && !candidates.has(canonical)) candidates.set(canonical, hit);
		}
		const urls = [...candidates.keys()];
		const recent = urls.length
			? await db
					.select({ applyUrl: jobPosting.applyUrl, lastCheckedAt: jobPosting.lastCheckedAt })
					.from(jobPosting)
					.where(inArray(jobPosting.applyUrl, urls))
			: [];
		const freshCutoff = Date.now() - 86_400_000;
		const freshUrls = new Set(
			recent.filter((row) => (row.lastCheckedAt?.getTime() ?? 0) > freshCutoff).map((row) => row.applyUrl),
		);
		for (const [url, hit] of candidates) {
			if (freshUrls.has(url)) continue;
			const checked = await discoveryPosting(userId, url, signal).catch(() => undefined);
			if (!checked?.posting) continue;
			const id = await ingestDiscoveredPosting(
				url,
				hit.title,
				checked.posting,
				checked.checkedAt ?? null,
				"provider" in hit ? String(hit.provider) : "web",
			);
			if (id) ingested++;
		}
	} catch {
		status = "deferred";
		delay = 30 * 60_000;
	}

	const now = Date.now();
	const statusEntry = {
		value: { status, checkedAt: new Date(now).toISOString() },
		freshUntil: new Date(now + 86_400_000),
		staleUntil: new Date(now + 7 * 86_400_000),
	};
	await db
		.insert(discoveryCache)
		.values({ key: `discovery-status:${userId}`, userId, ...statusEntry })
		.onConflictDoUpdate({ target: discoveryCache.key, set: statusEntry });

	const markerEntry = {
		value: { ingested, completedAt: new Date(now).toISOString() },
		freshUntil: new Date(now + delay),
		staleUntil: new Date(now + 7 * 86_400_000),
	};
	await db
		.insert(discoveryCache)
		.values({ key: `discovery-profile-collect:${userId}`, userId, ...markerEntry })
		.onConflictDoUpdate({ target: discoveryCache.key, set: markerEntry });

	return { status, ingested };
}
