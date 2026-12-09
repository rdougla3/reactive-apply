const BOT_UA_PATTERN =
	/bot|crawler|spider|preview|unfurl|slackbot|linkedinbot|discordbot|whatsapp|proofpoint|mimecast|safelinks|headlesschrome|curl|wget|python-requests/i;

/**
 * Filters automated ATS/email link scanners, unfurl bots, HEAD probes, and owner
 * self-previews so Link Hub (`/u/:handle/:token`) open signals reflect human views.
 */
export function isLikelyAutomatedScanner(options: {
	method: string;
	userAgent: string | null | undefined;
	asOrganization?: string | null;
	isOwnerPreview?: boolean;
}): boolean {
	if (options.isOwnerPreview) return true;
	if (options.method.toUpperCase() === "HEAD") return true;
	const ua = options.userAgent?.trim() ?? "";
	if (!ua || BOT_UA_PATTERN.test(ua)) return true;
	const org = options.asOrganization?.toLowerCase() ?? "";
	if (org.includes("proofpoint") || org.includes("mimecast") || org.includes("zscaler")) return true;
	return false;
}
