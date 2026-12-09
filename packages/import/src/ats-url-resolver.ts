import type { PagePosting } from "./job-posting";
import { decodeEscapedNewlines } from "./job-posting";

export type AtsApiTarget =
	| { provider: "greenhouse"; apiUrl: string; boardSlug: string; jobId: string }
	| { provider: "lever"; apiUrl: string; siteSlug: string; jobId: string }
	| { provider: "ashby"; apiUrl: string; boardSlug: string; jobId: string }
	| { provider: "workday"; apiUrl: string; tenant: string; site: string };

const SAFE_SLUG = /^[A-Za-z0-9._-]+$/;

/**
 * Maps public job-board URLs from Greenhouse, Lever, Ashby, and Workday to their official
 * structured JSON endpoints so pasting a URL extracts clean fields without brittle HTML scraping.
 */
export function resolveAtsPublicApiTarget(rawUrl: string): AtsApiTarget | null {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		return null;
	}
	if (parsed.protocol !== "https:") return null;
	const host = parsed.hostname.toLowerCase();
	const parts = parsed.pathname.split("/").filter(Boolean);

	// Greenhouse: https://boards.greenhouse.io/<board>/jobs/<id> or job-boards.greenhouse.io/<board>/jobs/<id>
	if (
		(host === "boards.greenhouse.io" || host === "job-boards.greenhouse.io") &&
		parts.length >= 3 &&
		parts[1] === "jobs"
	) {
		const [boardSlug, , jobId] = parts;
		if (!boardSlug || !jobId || !SAFE_SLUG.test(boardSlug) || !/^\d+$/.test(jobId)) return null;
		return {
			provider: "greenhouse",
			boardSlug,
			jobId,
			apiUrl: `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(boardSlug)}/jobs/${encodeURIComponent(jobId)}`,
		};
	}

	// Lever: https://jobs.lever.co/<site>/<uuid>
	if (host === "jobs.lever.co" && parts.length >= 2) {
		const [siteSlug, jobId] = parts;
		if (!siteSlug || !jobId || !SAFE_SLUG.test(siteSlug) || !/^[0-9a-f-]{16,64}$/i.test(jobId)) return null;
		return {
			provider: "lever",
			siteSlug,
			jobId,
			apiUrl: `https://api.lever.co/v0/postings/${encodeURIComponent(siteSlug)}/${encodeURIComponent(jobId)}?mode=json`,
		};
	}

	// Ashby: https://jobs.ashbyhq.com/<board>/<jobId>
	if (host === "jobs.ashbyhq.com" && parts.length >= 2) {
		const [boardSlug, jobId] = parts;
		if (
			!boardSlug ||
			!jobId ||
			!SAFE_SLUG.test(boardSlug) ||
			!SAFE_SLUG.test(jobId) ||
			jobId.toLowerCase() === "application"
		)
			return null;
		return {
			provider: "ashby",
			boardSlug,
			jobId,
			apiUrl: `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(boardSlug)}`,
		};
	}

	// Workday: https://<tenant>.wd5.myworkdayjobs.com/(en-US/)?<site>/job/<location>/<title_id>
	if (host.endsWith(".myworkdayjobs.com")) {
		const tenant = host.split(".")[0];
		if (!tenant || !SAFE_SLUG.test(tenant)) return null;
		const jobIndex = parts.indexOf("job");
		if (jobIndex < 1 || jobIndex >= parts.length - 1) return null;
		const site = parts[jobIndex - 1];
		if (!site || !SAFE_SLUG.test(site)) return null;
		const jobPath = parts.slice(jobIndex).map(encodeURIComponent).join("/");
		return {
			provider: "workday",
			tenant,
			site,
			apiUrl: `https://${host}/wday/cxs/${encodeURIComponent(tenant)}/${encodeURIComponent(site)}/${jobPath}`,
		};
	}

	return null;
}

function humanizeSlug(slug: string): string {
	return slug
		.replaceAll(/[-_]+/g, " ")
		.replace(/\b\w/g, (letter) => letter.toUpperCase())
		.trim();
}

export function parseAtsApiPayload(
	target: AtsApiTarget,
	payload: unknown,
	htmlToText: (html: string) => string,
): PagePosting | null {
	if (!payload || typeof payload !== "object") return null;
	const data = payload as Record<string, unknown>;

	if (target.provider === "greenhouse") {
		const role = typeof data.title === "string" ? data.title.trim() : "";
		const rawContent = typeof data.content === "string" ? data.content : "";
		if (!role || !rawContent) return null;
		const locObj = data.location as { name?: unknown } | undefined;
		const companyName =
			typeof data.company_name === "string" ? data.company_name.trim() : humanizeSlug(target.boardSlug);
		// Greenhouse often HTML-encodes markup (`&lt;p&gt;`) inside `content`.
		const firstPass = htmlToText(rawContent);
		const description = decodeEscapedNewlines(/<\/?[a-z][^<>]*>/i.test(firstPass) ? htmlToText(firstPass) : firstPass);
		return {
			role,
			company: companyName,
			location: typeof locObj?.name === "string" ? locObj.name.trim() : "",
			description,
			language: "",
			closesAt: "",
		};
	}

	if (target.provider === "lever") {
		const role = typeof data.text === "string" ? data.text.trim() : "";
		const descPlain =
			typeof data.descriptionPlain === "string" && data.descriptionPlain.trim()
				? data.descriptionPlain.trim()
				: typeof data.description === "string"
					? htmlToText(data.description)
					: "";
		if (!role || !descPlain) return null;
		const categories = data.categories as { location?: unknown } | undefined;
		const lists = Array.isArray(data.lists)
			? data.lists
					.map((section) => {
						const sec = section as { text?: unknown; content?: unknown };
						const heading = typeof sec.text === "string" ? sec.text.trim() : "";
						const body = typeof sec.content === "string" ? htmlToText(sec.content) : "";
						return [heading, body].filter(Boolean).join("\n");
					})
					.filter(Boolean)
					.join("\n\n")
			: "";
		return {
			role,
			company: humanizeSlug(target.siteSlug),
			location: typeof categories?.location === "string" ? categories.location.trim() : "",
			description: [descPlain, lists].filter(Boolean).join("\n\n"),
			language: "",
			closesAt: "",
		};
	}

	if (target.provider === "ashby") {
		const jobs = Array.isArray(data.jobs) ? (data.jobs as Array<Record<string, unknown>>) : [];
		const match = jobs.find(
			(job) => job.id === target.jobId || (typeof job.jobUrl === "string" && job.jobUrl.includes(target.jobId)),
		);
		if (!match) return null;
		const role = typeof match.title === "string" ? match.title.trim() : "";
		const description =
			typeof match.descriptionPlain === "string" && match.descriptionPlain.trim()
				? match.descriptionPlain.trim()
				: typeof match.descriptionHtml === "string"
					? htmlToText(match.descriptionHtml)
					: "";
		if (!role || !description) return null;
		return {
			role,
			company: humanizeSlug(target.boardSlug),
			location: typeof match.location === "string" ? match.location.trim() : "",
			description,
			language: "",
			closesAt: "",
		};
	}

	if (target.provider === "workday") {
		const info = (data.jobPostingInfo ?? data) as Record<string, unknown>;
		const role = typeof info.title === "string" ? info.title.trim() : "";
		const rawDesc = typeof info.jobDescription === "string" ? info.jobDescription : "";
		if (!role || !rawDesc) return null;
		return {
			role,
			company: humanizeSlug(target.tenant),
			location: typeof info.location === "string" ? info.location.trim() : "",
			description: htmlToText(rawDesc),
			language: "",
			closesAt: "",
		};
	}

	return null;
}
