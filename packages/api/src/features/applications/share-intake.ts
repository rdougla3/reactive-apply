import { readPastedPostingHeader } from "@reactive-resume/import/job-posting";
import { capturePostingUrl, postingCaptureSchema } from "@reactive-resume/schema/applications/capture";

function firstUrlInText(raw: string): string {
	const match = /https?:\/\/[^\s<>)"']+/i.exec(raw);
	return match?.[0] ?? "";
}

export function buildPwaShareRedirectUrl(requestUrl: string): string {
	const reqUrl = new URL(requestUrl);
	const sharedTitle = reqUrl.searchParams.get("title")?.trim() ?? "";
	const sharedText = reqUrl.searchParams.get("text")?.trim() ?? "";
	const rawUrl = reqUrl.searchParams.get("url")?.trim() || firstUrlInText(sharedText) || firstUrlInText(sharedTitle);

	const combinedHeaderSource = [sharedTitle, sharedText].filter(Boolean).join("\n");
	const header = readPastedPostingHeader(combinedHeaderSource);

	const cleanUrl = rawUrl ? capturePostingUrl(rawUrl) : "";
	const description = rawUrl ? sharedText.replace(rawUrl, "").trim() : sharedText;

	const payload = postingCaptureSchema.parse({
		url: cleanUrl,
		role: (header?.role || sharedTitle || "Shared Job Posting").slice(0, 500),
		company: (header?.company ?? "").slice(0, 500),
		location: (header?.location ?? "").slice(0, 500),
		description: description.slice(0, 20_000),
		truncated: description.length > 20_000,
	});

	const destination = new URL("/dashboard/applications/", reqUrl.origin);
	destination.hash = `posting=${encodeURIComponent(JSON.stringify(payload))}`;
	return destination.toString();
}
