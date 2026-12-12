import { t } from "@lingui/core/macro";

export type MobileFeedJobLike = {
	id: string;
	source: string;
	company: string;
	title: string;
	location: string;
	isRemote?: boolean | undefined;
	salaryMin: number | null;
	salaryMax: number | null;
	currency: string | null;
	score?: number | undefined;
	unseen?: boolean | undefined;
	newToday?: boolean | undefined;
	discoveredVia?: string | null | undefined;
	matches: string[];
	keywordOverlap?: string[] | undefined;
};

export function formatJobSource(source: string): string {
	switch (source) {
		case "greenhouse":
			return "Greenhouse";
		case "lever":
			return "Lever";
		case "ashby":
			return "Ashby";
		case "remotive":
			return "Remotive";
		case "linkedin":
			return "LinkedIn";
		case "indeed":
			return "Indeed";
		case "glassdoor":
			return "Glassdoor";
		case "zip_recruiter":
			return "ZipRecruiter";
		case "web":
			return t`Web discovery`;
		default:
			return source;
	}
}

export function formatWorkplaceLabel(job: Pick<MobileFeedJobLike, "location" | "isRemote">): string {
	if (job.isRemote && job.location) {
		return /remote/i.test(job.location) ? job.location : `${t`Remote`} (${job.location})`;
	}
	if (job.isRemote) return t`Remote`;
	return job.location || t`Workplace not stated`;
}

export function formatSalaryShort(job: Pick<MobileFeedJobLike, "currency" | "salaryMin" | "salaryMax">): string | null {
	if (!job.currency || (job.salaryMin === null && job.salaryMax === null)) return null;
	const fmt = (value: number) =>
		value >= 1000 && value % 1000 === 0 ? `${Math.round(value / 1000)}k` : value.toLocaleString();
	if (job.salaryMin !== null && job.salaryMax !== null) {
		return `${job.currency} ${fmt(job.salaryMin)}–${fmt(job.salaryMax)}`;
	}
	if (job.salaryMin !== null) return `${job.currency} ${fmt(job.salaryMin)}+`;
	if (job.salaryMax !== null) return `${job.currency} ${fmt(job.salaryMax)}`;
	return null;
}

export function buildOpportunityRationale(job: MobileFeedJobLike): string {
	const matches = job.matches.filter(Boolean);
	const overlap = (job.keywordOverlap ?? []).filter(Boolean);
	if (matches.length > 0 && overlap.length > 0) {
		const seen = new Set(matches.map((item) => item.toLowerCase()));
		const extras = overlap.filter((item) => !seen.has(item.toLowerCase())).slice(0, 2);
		const summary = matches.slice(0, 2).join(" · ");
		return extras.length > 0 ? t`Matches ${summary} · ${extras.join(", ")}` : t`Matches ${summary}`;
	}
	if (matches.length > 0) {
		return t`Matches ${matches.slice(0, 3).join(" · ")}`;
	}
	if (overlap.length > 0) {
		return t`Fits ${overlap.slice(0, 3).join(", ")}`;
	}
	if (job.discoveredVia) {
		return t`Found via ${job.discoveredVia}`;
	}
	const source = formatJobSource(job.source);
	if (job.isRemote) {
		return t`Remote match from ${source}`;
	}
	return t`Matched from ${source}`;
}

export function getOpportunityBadge(job: MobileFeedJobLike): { kind: "strong" | "new" | "matched"; label: string } {
	if (job.matches.length >= 2 || (job.score ?? 0) >= 25) {
		return { kind: "strong", label: t`Strong match` };
	}
	if (job.newToday || job.unseen) {
		return { kind: "new", label: t`New` };
	}
	return { kind: "matched", label: t`Matched` };
}

/** Suppress repeated badges when multiple visible cards share the exact same tier. */
export function shouldShowOpportunityBadge(jobs: readonly MobileFeedJobLike[]): boolean {
	if (jobs.length <= 1) return true;
	const kinds = new Set(jobs.map((job) => getOpportunityBadge(job).kind));
	return kinds.size > 1;
}
