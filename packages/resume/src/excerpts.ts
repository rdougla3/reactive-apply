import type { Basics, ResumeData } from "@reactive-resume/schema/resume/data";
import stem from "wink-porter2-stemmer";

export type TailoringMode = "modular_excerpts" | "whole_resume_header_only";

export type ExcerptCandidate = {
	sectionKey: string;
	itemId: string;
	isRequired: boolean;
	skillTags: string[];
	score: number;
	originalOrder: number;
};

export type ExcerptFitResult = {
	data: ResumeData;
	mode: TailoringMode;
	selectedItemIds: string[];
	droppedForBudgetIds: string[];
	pageCount: number;
	overflowedRequired: boolean;
};

export type LinkHubHeaderInjection = {
	url: string;
	displayText?: string;
	mode: "consolidate" | "alongside";
};

const LINK_HUB_CUSTOM_FIELD_ID = "applicant-link-hub-ref";
/** Contact profiles and education entries stay included by default unless explicitly marked `isRequired: false`. */
const DEFAULT_REQUIRED_SECTIONS = new Set(["profiles", "education"]);
const STOP_WORDS = new Set([
	"the",
	"and",
	"for",
	"with",
	"that",
	"this",
	"from",
	"into",
	"your",
	"you",
	"are",
	"our",
	"will",
	"have",
	"has",
	"about",
	"role",
	"team",
	"work",
	"years",
]);

function stripHtml(value: string): string {
	return value
		.replaceAll(/<[^>]+>/g, " ")
		.replaceAll(/\s+/g, " ")
		.trim();
}

function tokenizeAndStem(text: string): Set<string> {
	const tokens = new Set<string>();
	const lower = text.toLowerCase();
	for (const raw of lower.split(/[^\p{L}\p{N}+#-]+/u)) {
		const cleaned = raw.replace(/^[-]+|[-]+$/g, "");
		if (cleaned.length < 2 || STOP_WORDS.has(cleaned)) continue;
		tokens.add(cleaned);
		tokens.add(stem(cleaned));
	}
	return tokens;
}

type MutableItem = {
	id: string;
	hidden: boolean;
	isRequired?: boolean | undefined;
	skillTags?: string[] | undefined;
	[key: string]: unknown;
};

function collectAllSectionItems(data: ResumeData): Array<{ sectionKey: string; item: MutableItem }> {
	const collected: Array<{ sectionKey: string; item: MutableItem }> = [];
	for (const [sectionKey, section] of Object.entries(data.sections)) {
		if (section.hidden) continue;
		for (const item of section.items as unknown as MutableItem[]) {
			collected.push({ sectionKey, item });
		}
	}
	for (const custom of data.customSections) {
		if (custom.hidden || custom.type === "cover-letter") continue;
		for (const item of custom.items as unknown as MutableItem[]) {
			collected.push({ sectionKey: `custom:${custom.id}`, item });
		}
	}
	return collected;
}

function extractItemText(item: MutableItem): string {
	const chunks: string[] = [];
	for (const [key, value] of Object.entries(item)) {
		if (key === "id" || key === "hidden" || key === "isRequired" || key === "skillTags" || key === "website") continue;
		if (typeof value === "string" && value.trim()) {
			chunks.push(stripHtml(value));
		} else if (Array.isArray(value)) {
			for (const entry of value) {
				if (typeof entry === "string") chunks.push(stripHtml(entry));
			}
		}
	}
	return chunks.join(" ");
}

/**
 * Scores a resume item against a job description, weighting explicit `skillTags`
 * matches heavily (10 points per tag match) and content token overlap secondarily.
 */
export function scoreExcerptAgainstJob(
	item: Pick<MutableItem, "skillTags"> & Record<string, unknown>,
	jobDescription: string,
): number {
	const jdLower = jobDescription.toLowerCase();
	const jdTokens = tokenizeAndStem(jobDescription);
	if (jdTokens.size === 0) return 0;

	let score = 0;
	for (const rawTag of item.skillTags ?? []) {
		const tag = rawTag.trim().toLowerCase();
		if (!tag) continue;
		if (jdLower.includes(tag)) {
			score += 12;
			continue;
		}
		const tagParts = tokenizeAndStem(tag);
		let matchedParts = 0;
		for (const part of tagParts) {
			if (jdTokens.has(part)) matchedParts++;
		}
		if (matchedParts > 0) {
			score += Math.min(8, matchedParts * 4);
		}
	}

	const itemTokens = tokenizeAndStem(extractItemText(item as MutableItem));
	let contentHits = 0;
	for (const token of itemTokens) {
		if (jdTokens.has(token)) contentHits++;
	}
	score += Math.min(10, contentHits);
	return score;
}

/**
 * Injects the application's tracked Link Hub URL (`https://applicant.observalabs.link/u/<handle>/<token>`)
 * into a Resume or Cover Letter `Basics` block:
 * - `"consolidate"` sets `basics.website` to the Hub URL and hides separate social `profiles` / external `customFields`
 *   so recruiter clicks route through the tracked Hub.
 * - `"alongside"` preserves existing links and adds/updates a dedicated Link Hub entry in `basics.customFields`
 *   (or `basics.website` if `website.url` is currently blank).
 */
function sameLinkHubAddress(existingUrl: string, targetUrl: string): boolean {
	if (existingUrl === targetUrl) return true;
	try {
		const a = new URL(existingUrl);
		const b = new URL(targetUrl);
		const aParts = a.pathname.split("/").filter(Boolean);
		const bParts = b.pathname.split("/").filter(Boolean);
		return (
			a.origin === b.origin &&
			aParts.length === 3 &&
			bParts.length === 3 &&
			aParts[0] === "u" &&
			bParts[0] === "u" &&
			aParts[1]?.toLowerCase() === bParts[1]?.toLowerCase()
		);
	} catch {
		return false;
	}
}

export function injectLinkHubIntoBasics(basics: Basics, hub: LinkHubHeaderInjection): Basics {
	const next = structuredClone(basics);
	const visibleLabel = hub.displayText?.trim() || hub.url.replace(/^https?:\/\//i, "");
	next.customFields = next.customFields.filter((field) => field.id !== LINK_HUB_CUSTOM_FIELD_ID);

	if (hub.mode === "consolidate") {
		next.website = { url: hub.url, label: visibleLabel };
		next.customFields = next.customFields.filter((field) => !field.link);
		return next;
	}

	if (!next.website.url.trim() || sameLinkHubAddress(next.website.url.trim(), hub.url.trim())) {
		next.website = { url: hub.url, label: visibleLabel };
	} else {
		next.customFields.push({
			id: LINK_HUB_CUSTOM_FIELD_ID,
			icon: "link",
			text: visibleLabel,
			link: hub.url,
		});
	}
	return next;
}

export function injectLinkHubIntoResume(data: ResumeData, hub: LinkHubHeaderInjection): ResumeData {
	const next = structuredClone(data);
	next.basics = injectLinkHubIntoBasics(next.basics, hub);
	if (hub.mode === "consolidate") {
		next.sections.profiles.hidden = true;
	}
	return next;
}

/**
 * Tailors a `ResumeData` copy for a target job description:
 * - In `"whole_resume_header_only"` mode, leaves every section item untouched and updates only header fields
 *   (`headlineOverride` and optional Link Hub URL).
 * - In `"modular_excerpts"` mode, locks all `isRequired === true` items visible, ranks optional non-hidden
 *   candidate items by `skillTags` + job-description relevance, and greedily enables top matches while
 *   `measurePages(candidate) <= maxPages` (default 1 page, so Cover Letter + Resume stays strictly 2 pages).
 */
export type FitResumeExcerptsOptions = {
	data: ResumeData;
	jobDescription: string;
	measurePages: (candidate: ResumeData) => Promise<number> | number;
	mode?: TailoringMode | undefined;
	maxPages?: number | undefined;
	headlineOverride?: string | undefined;
	linkHub?: LinkHubHeaderInjection | undefined;
	manualIncludeIds?: ReadonlySet<string> | undefined;
	manualExcludeIds?: ReadonlySet<string> | undefined;
};

export async function fitResumeExcerptsToPageBudget(options: FitResumeExcerptsOptions): Promise<ExcerptFitResult> {
	const {
		jobDescription,
		measurePages,
		maxPages = 1,
		headlineOverride,
		linkHub,
		manualIncludeIds,
		manualExcludeIds,
	} = options;
	const mode: TailoringMode = options.mode ?? options.data.metadata.tailoringMode ?? "modular_excerpts";

	let working = linkHub ? injectLinkHubIntoResume(options.data, linkHub) : structuredClone(options.data);
	if (headlineOverride !== undefined && headlineOverride.trim()) {
		working.basics.headline = headlineOverride.trim();
	}

	const entries = collectAllSectionItems(working);

	if (mode === "whole_resume_header_only") {
		const visibleIds = entries.filter(({ item }) => !item.hidden).map(({ item }) => item.id);
		const pageCount = await measurePages(working);
		return {
			data: working,
			mode,
			selectedItemIds: visibleIds,
			droppedForBudgetIds: [],
			pageCount,
			overflowedRequired: pageCount > maxPages,
		};
	}

	const candidates: ExcerptCandidate[] = [];
	let order = 0;
	for (const { sectionKey, item } of entries) {
		// Items explicitly hidden in the master resume stay excluded unless manually forced on for this application.
		if (item.hidden && !manualIncludeIds?.has(item.id)) {
			continue;
		}
		if (manualExcludeIds?.has(item.id)) {
			item.hidden = true;
			continue;
		}
		const defaultRequired = DEFAULT_REQUIRED_SECTIONS.has(sectionKey);
		const forced = Boolean((item.isRequired ?? defaultRequired) || manualIncludeIds?.has(item.id));
		const score = scoreExcerptAgainstJob(item, jobDescription);
		candidates.push({
			sectionKey,
			itemId: item.id,
			isRequired: forced,
			skillTags: item.skillTags ?? [],
			score,
			originalOrder: order++,
		});
		// Start with only required / forced items visible, then greedily add ranked optional excerpts.
		item.hidden = !forced;
	}

	const itemById = new Map<string, MutableItem>(entries.map(({ item }) => [item.id, item]));
	let currentPages = await measurePages(working);
	const overflowedRequired = currentPages > maxPages;

	const selectedItemIds = candidates.filter((c) => c.isRequired).map((c) => c.itemId);
	const droppedForBudgetIds: string[] = [];

	const optionalRanked = candidates
		.filter((c) => !c.isRequired)
		.sort((a, b) => b.score - a.score || a.originalOrder - b.originalOrder);

	for (const candidate of optionalRanked) {
		const target = itemById.get(candidate.itemId);
		if (!target) continue;

		if (overflowedRequired) {
			droppedForBudgetIds.push(candidate.itemId);
			continue;
		}

		target.hidden = false;
		const nextPages = await measurePages(working);
		if (nextPages <= maxPages) {
			currentPages = nextPages;
			selectedItemIds.push(candidate.itemId);
		} else {
			target.hidden = true;
			droppedForBudgetIds.push(candidate.itemId);
		}
	}

	return {
		data: working,
		mode,
		selectedItemIds,
		droppedForBudgetIds,
		pageCount: currentPages,
		overflowedRequired,
	};
}
