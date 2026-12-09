import { buildPwaShareRedirectUrl } from "@reactive-resume/api/features/applications/share-intake";

/**
 * Handles mobile PWA OS Share Sheet (`manifest.webmanifest` `share_target`) GET requests,
 * redirecting to `/dashboard/applications/#posting=...` without storing unreviewed payloads.
 */
export function handlePwaShareIntake(request: Request): Response {
	return new Response(null, {
		status: 303,
		headers: {
			Location: buildPwaShareRedirectUrl(request.url),
			"Cache-Control": "private, no-store",
			"Referrer-Policy": "no-referrer",
		},
	});
}
