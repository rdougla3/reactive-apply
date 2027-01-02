import type { CareerProfileData } from "./career";
import { SEARCH_REGION_CODES, countryName } from "@reactive-resume/utils/region";

export const JOB_SCORE_VERSION = 1;
type Posting = {
	title: string;
	company?: string;
	location: string;
	description: string;
	isRemote: boolean;
	workplace?: string;
	experienceLevel: string | null;
	salaryMin: number | null;
	salaryMax: number | null;
	currency: string | null;
	lastCheckedAt?: Date | string | null;
	allowedCountries?: string[];
	excludedCountries?: string[];
};
const words = (text: string) =>
	text
		.toLocaleLowerCase()
		.normalize("NFKC")
		.split(/[^\p{L}\p{N}]+/u)
		.filter((w) => w.length > 1);
const escapePattern = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const hasPhrase = (haystack: string, needle: string) => {
	const cleaned = needle.normalize("NFKC").trim();
	if (!cleaned) return false;
	return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapePattern(cleaned)}(?=$|[^\\p{L}\\p{N}])`, "iu").test(
		haystack.normalize("NFKC"),
	);
};
export const roleSynonyms = (role: string) => {
	const value = role
		.toLowerCase()
		.replace(/\bsr\.?\b/g, "senior")
		.replace(/\bjr\.?\b/g, "junior");
	return [
		...new Set([
			role.toLowerCase(),
			value,
			value.replace(/\bdeveloper\b/g, "engineer"),
			value.replace(/\bengineer\b/g, "developer"),
			value.replace(/\bsoftware engineer\b/g, "swe"),
			value.replace(/\bquality assurance\b/g, "qa"),
			value.replace(/\bregistered nurse\b/g, "rn"),
		]),
	];
};
const annual = (value: CareerProfileData["minBase"]) =>
	value.amount === null ? null : value.amount * (value.period === "hour" ? 2080 : value.period === "month" ? 12 : 1);

/** Restriction evidence is deliberately narrow: named whole locations and explicit "country only" statements. */
export function postingEvidence(location: string, description: string, remote: boolean) {
	const place = location
		.replace(/^remote[\s,·:()/-]*/i, "")
		.replace(/\s*[·,]\s*remote$/i, "")
		.replace(/\s+only$/i, "")
		.trim();
	const aliases: Record<string, string[]> = {
		US: ["USA", "United States", "US"],
		GB: ["UK", "United Kingdom"],
		DE: ["Germany"],
		CA: ["Canada"],
		AU: ["Australia"],
	};
	const allowed = SEARCH_REGION_CODES.filter((code) =>
		(aliases[code] ?? [countryName(code, "en")]).some(
			(name) => place.toLowerCase() === name.toLowerCase() || new RegExp(`\\b${name} only\\b`, "i").test(description),
		),
	);
	return {
		workplace: remote
			? "remote"
			: /\bhybrid\b/i.test(location)
				? "hybrid"
				: /\bon[- ]?site\b/i.test(location)
					? "onsite"
					: "unknown",
		allowedCountries: remote && /^(worldwide|anywhere|global)$/i.test(place) ? ["*"] : allowed,
	};
}

/** Preference relevance, not hiring probability. Missing evidence retains its configured weight. */
export function rankJobPosting(job: Posting, profile: CareerProfileData, now = new Date()) {
	const titleWords = new Set(words(job.title));
	let descriptionWords: Set<string> | undefined;
	const getDescriptionWords = () => (descriptionWords ??= new Set(words(job.description)));
	let points = 0;
	let weight = 10;
	let knownWeight = 0;
	let evidenceWeight = 0;
	let titleScore = 0;
	if (profile.targetRoles.length) {
		weight += 40;
		evidenceWeight += 40;
		knownWeight += 40;
		for (const role of profile.targetRoles) {
			const exact = hasPhrase(job.title, role);
			if (exact) {
				titleScore = 40;
				break;
			}
			const synonym = roleSynonyms(role)
				.slice(1)
				.some((term) => hasPhrase(job.title, term));
			if (synonym) {
				titleScore = Math.max(titleScore, 32);
				continue;
			}
			const terms = words(role);
			const overlap = terms.filter((term) => titleWords.has(term)).length;
			if (terms.length && overlap === terms.length) {
				titleScore = Math.max(titleScore, 28);
			} else if (overlap) {
				titleScore = Math.max(titleScore, Math.round((20 * overlap) / terms.length));
			} else if (terms.length > 0 && terms.every((term) => getDescriptionWords().has(term))) {
				titleScore = Math.max(titleScore, 8);
			}
		}
		points += titleScore;
	}
	const unknowns: string[] = [];
	const hasGeoPreference = Boolean(profile.locations.length || profile.searchRegions?.length);
	if (hasGeoPreference || profile.maxOfficeDays === 0) {
		weight += 25;
		evidenceWeight += 25;
		if (!hasGeoPreference) {
			if (job.isRemote || job.workplace === "remote") {
				points += 25;
				knownWeight += 25;
			} else if (job.workplace === "onsite" || job.workplace === "hybrid") {
				knownWeight += 25;
			} else unknowns.push("location");
		} else {
			const location = profile.locations.some((place) => hasPhrase(job.location, place));
			const country =
				job.allowedCountries?.includes("*") ||
				profile.searchRegions?.some((region) => job.allowedCountries?.includes(region));
			if (location || country) {
				points += location || job.isRemote ? 25 : 20;
				knownWeight += 25;
			} else unknowns.push("location");
		}
	}
	if (profile.experienceLevels.length) {
		weight += 15;
		evidenceWeight += 15;
		if (job.experienceLevel) {
			knownWeight += 15;
			const levels = ["internship", "entry", "mid", "senior", "lead", "staff", "executive"];
			if (profile.experienceLevels.includes(job.experienceLevel as CareerProfileData["experienceLevels"][number]))
				points += 15;
			else if (
				profile.experienceLevels.some(
					(level) => Math.abs(levels.indexOf(level) - levels.indexOf(job.experienceLevel ?? "")) === 1,
				)
			)
				points += 7;
		} else unknowns.push("experience");
	}
	const minimum = annual(profile.minBase);
	if (minimum !== null) {
		weight += 10;
		evidenceWeight += 10;
		if (job.currency === profile.minBase.currency && (job.salaryMin !== null || job.salaryMax !== null)) {
			knownWeight += 10;
			if ((job.salaryMin ?? 0) >= minimum) points += 10;
			else if ((job.salaryMax ?? 0) >= minimum) points += 6;
		} else unknowns.push("salary");
	}
	const age = job.lastCheckedAt ? now.getTime() - new Date(job.lastCheckedAt).getTime() : Infinity;
	points += age <= 2 * 86_400_000 ? 10 : age <= 7 * 86_400_000 ? 7 : age <= 14 * 86_400_000 ? 3 : 0;
	const score = Math.round((100 * points) / weight);
	const haystackLower = profile.excludedKeywords.length
		? `${job.title} ${job.company ?? ""} ${job.description}`.toLowerCase()
		: "";
	return {
		score: profile.targetRoles.length && titleScore <= 8 ? Math.min(30, score) : score,
		scoreVersion: JOB_SCORE_VERSION,
		titleRelevance: titleScore,
		evidenceCoverage: evidenceWeight ? Math.round((100 * knownWeight) / evidenceWeight) : 0,
		uncertainties: unknowns,
		eligible:
			!profile.excludedKeywords.some((word) => haystackLower.includes(word.toLowerCase())) &&
			!(
				minimum !== null &&
				job.currency === profile.minBase.currency &&
				job.salaryMax !== null &&
				job.salaryMax < minimum
			) &&
			!(
				profile.searchRegions?.length &&
				((job.allowedCountries?.length &&
					!job.allowedCountries.includes("*") &&
					!profile.searchRegions.some((code) => job.allowedCountries?.includes(code))) ||
					profile.searchRegions.every((code) => job.excludedCountries?.includes(code)))
			),
	};
}
