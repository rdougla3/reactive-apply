// Deployed on a Zone Route over the existing Cloudflare Tunnel DNS record (`applicant.observalabs.link/*`).
// Static files come from Workers Static Assets ($0/mo); dynamic routes pass through to `applicant-server` via Tunnel.
// Must use `global_fetch_private_origin` (never `global_fetch_strictly_public`) so `fetch(request)` reaches the Tunnel origin.

const STATIC_PREFIXES = ["/assets/", "/fonts/", "/images/", "/locales/", "/templates/"];
const STATIC_EXACT = new Set([
	"/push-sw.js",
	"/manifest.webmanifest",
	"/favicon.ico",
	"/favicon.svg",
	"/apple-touch-icon.png",
]);

function isStaticAssetPath(pathname) {
	if (STATIC_EXACT.has(pathname)) return true;
	if (STATIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return true;
	return (
		/\.(?:woff2?|ttf|otf|ico|svg|webp|jpg|jpeg|css|mjs|wasm|map)$/i.test(pathname) &&
		!pathname.startsWith("/api/") &&
		!pathname.startsWith("/uploads/") &&
		!pathname.startsWith("/cards/") &&
		!pathname.startsWith("/u/")
	);
}

function isSpaFallbackCandidate(request, pathname) {
	if (request.method !== "GET" && request.method !== "HEAD") return false;
	if (
		pathname.startsWith("/api/") ||
		pathname.startsWith("/u/") ||
		pathname.startsWith("/uploads/") ||
		pathname.startsWith("/cards/") ||
		pathname.startsWith("/mcp") ||
		pathname.startsWith("/.well-known/") ||
		pathname === "/privacy" ||
		pathname === "/terms"
	) {
		return false;
	}
	const accept = request.headers.get("accept") || "";
	return accept.includes("text/html");
}

export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		const path = url.pathname;

		if (isStaticAssetPath(path)) {
			const assetResp = await env.ASSETS.fetch(request);
			if (assetResp.status !== 404) {
				const out = new Response(assetResp.body, assetResp);
				out.headers.set("X-Hosting-Source", "cloudflare-worker-assets");
				return out;
			}
		}

		try {
			const upstream = await fetch(request, { cf: { cacheTtl: 0 } });
			const response = new Response(upstream.body, upstream);
			response.headers.set("X-Hosting-Source", "applicant-backend");
			if (
				path === "/" ||
				path.startsWith("/api/") ||
				path.startsWith("/u/") ||
				path.startsWith("/dashboard") ||
				path.startsWith("/auth") ||
				!upstream.ok
			) {
				response.headers.set("Cache-Control", "no-store");
			}
			return response;
		} catch {
			if (isSpaFallbackCandidate(request, path)) {
				const shell = await env.ASSETS.fetch(new Request(new URL("/index.html", url), { method: "GET" }));
				const fallback = new Response(request.method === "HEAD" ? null : shell.body, shell);
				fallback.headers.set("X-Hosting-Source", "cloudflare-worker-assets-fallback");
				fallback.headers.set("Cache-Control", "no-store");
				return fallback;
			}
			const isApi = path.startsWith("/api/");
			return new Response(
				isApi
					? JSON.stringify({ error: "Applicant Dashboard backend is temporarily unavailable. Please retry shortly." })
					: "Applicant Dashboard is temporarily unavailable. Please try again shortly.",
				{
					status: 503,
					headers: {
						"Content-Type": isApi ? "application/json; charset=utf-8" : "text/plain; charset=utf-8",
						"Cache-Control": "no-store",
					},
				},
			);
		}
	},
};
