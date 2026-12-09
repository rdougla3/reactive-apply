import z from "zod";
import { linkHubService } from "@reactive-resume/api/features/link-hub";
import { auth } from "@reactive-resume/auth/config";
import { escapeHtml } from "@reactive-resume/utils/string";

const HUB_SECURITY_HEADERS: Record<string, string> = {
	"Cache-Control": "private, no-store",
	"X-Content-Type-Options": "nosniff",
	"X-Frame-Options": "DENY",
	"X-Robots-Tag": "noindex, nofollow",
	"Referrer-Policy": "no-referrer",
	"Content-Security-Policy":
		"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

const BEACON_JS = `(() => {
  const token = document.body?.dataset?.hubToken;
  if (!token) return;
  const send = (payload) => {
    const body = JSON.stringify(payload);
    if (navigator.sendBeacon) {
      navigator.sendBeacon("/api/hub/events", new Blob([body], { type: "application/json" }));
    } else {
      fetch("/api/hub/events", { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => {});
    }
  };
  let opened = false;
  const recordOpen = () => {
    if (opened || document.visibilityState !== "visible") return;
    opened = true;
    setTimeout(() => {
      if (document.visibilityState === "visible") send({ token, eventType: "open" });
    }, 650);
  };
  if (document.visibilityState === "visible") recordOpen();
  else document.addEventListener("visibilitychange", recordOpen, { once: true });
  for (const anchor of document.querySelectorAll("a[data-item-id]")) {
    anchor.addEventListener("click", () => {
      send({ token, eventType: "click", itemId: anchor.getAttribute("data-item-id") });
    });
  }
})();
`;

export function handleLinkHubBeaconScript(): Response {
	return new Response(BEACON_JS, {
		status: 200,
		headers: {
			"Content-Type": "application/javascript; charset=utf-8",
			"Cache-Control": "public, max-age=3600",
			"X-Content-Type-Options": "nosniff",
		},
	});
}

export function renderLinkHubHtml(
	page: NonNullable<Awaited<ReturnType<typeof linkHubService.getPublicHubPage>>>,
): string {
	const title = escapeHtml(page.displayName);
	const headlineHtml = page.headline ? `<p class="headline">${escapeHtml(page.headline)}</p>` : "";
	const tokenAttr = page.validToken ? ` data-hub-token="${escapeHtml(page.validToken)}"` : "";

	const itemsHtml =
		page.items.length > 0
			? page.items
					.map((item) => {
						const badge = item.pinned ? `<span class="badge">Featured</span>` : "";
						return `<a class="hub-card${item.pinned ? " pinned" : ""}" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer" data-item-id="${escapeHtml(item.id)}"><span class="label">${escapeHtml(item.label)}</span>${badge}<span class="arrow" aria-hidden="true">&rarr;</span></a>`;
					})
					.join("\n")
			: `<p class="empty">No public links added yet.</p>`;

	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, nofollow" />
<title>${title} — Links</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: #0b0f19;
    color: #f3f4f6;
    display: flex;
    justify-content: center;
    padding: 3.5rem 1.25rem;
  }
  @media (prefers-color-scheme: light) {
    body { background: #f8fafc; color: #0f172a; }
    .hub-card { background: #ffffff !important; border-color: #e2e8f0 !important; color: #0f172a !important; }
    .hub-card:hover { border-color: #64748b !important; }
    .headline, .empty { color: #475569 !important; }
  }
  main { width: 100%; max-width: 30rem; }
  header { text-align: center; margin-bottom: 2rem; }
  .avatar-initial {
    width: 3.5rem; height: 3.5rem; border-radius: 9999px;
    margin: 0 auto 0.875rem;
    display: grid; place-items: center;
    font-weight: 700; font-size: 1.25rem;
    background: linear-gradient(135deg, #2563eb, #0ea5e9);
    color: #ffffff;
  }
  h1 { margin: 0; font-size: 1.5rem; letter-spacing: -0.02em; }
  .headline { margin: 0.5rem 0 0; font-size: 0.95rem; color: #9ca3af; line-height: 1.45; }
  .links { display: flex; flex-direction: column; gap: 0.75rem; }
  .hub-card {
    display: flex; align-items: center; gap: 0.75rem;
    padding: 0.95rem 1.15rem;
    border-radius: 0.85rem;
    background: #131a2a;
    border: 1px solid #243049;
    color: #f8fafc;
    text-decoration: none;
    font-weight: 500;
    transition: transform 120ms ease, border-color 120ms ease;
  }
  .hub-card:hover { transform: translateY(-1px); border-color: #60a5fa; }
  .hub-card.pinned { border-color: #38bdf8; }
  .label { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .badge {
    font-size: 0.72rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em;
    padding: 0.18rem 0.5rem; border-radius: 9999px;
    background: rgba(56, 189, 248, 0.16); color: #38bdf8;
  }
  .arrow { opacity: 0.65; }
  .empty { text-align: center; color: #9ca3af; }
</style>
</head>
<body${tokenAttr}>
  <main>
    <header>
      <div class="avatar-initial" aria-hidden="true">${escapeHtml(page.displayName.trim().slice(0, 1).toUpperCase() || "A")}</div>
      <h1>${title}</h1>
      ${headlineHtml}
    </header>
    <nav class="links" aria-label="Profile links">
      ${itemsHtml}
    </nav>
  </main>
  ${page.validToken ? `<script src="/u/_beacon.js" defer></script>` : ""}
</body>
</html>`;
}

export async function handlePublicLinkHubPage(request: Request, handle: string, pathToken?: string): Promise<Response> {
	const url = new URL(request.url);
	const token = pathToken ?? url.searchParams.get("ref") ?? undefined;
	const page = await linkHubService.getPublicHubPage(handle, token);
	if (!page) {
		return new Response("Link Hub not found", {
			status: 404,
			headers: { ...HUB_SECURITY_HEADERS, "Content-Type": "text/plain; charset=utf-8" },
		});
	}
	return new Response(renderLinkHubHtml(page), {
		status: 200,
		headers: { ...HUB_SECURITY_HEADERS, "Content-Type": "text/html; charset=utf-8" },
	});
}

const eventBodySchema = z.object({
	token: z.string().trim().min(4).max(24),
	eventType: z.enum(["open", "click"]),
	itemId: z.string().trim().min(1).max(64).nullish(),
});

export async function handleLinkHubEventBeacon(request: Request): Promise<Response> {
	let parsed: z.infer<typeof eventBodySchema>;
	try {
		parsed = eventBodySchema.parse(await request.json());
	} catch {
		return Response.json({ recorded: false }, { status: 400, headers: { "Cache-Control": "no-store" } });
	}

	let viewerUserId: string | null = null;
	if (request.headers.has("cookie")) {
		try {
			const session = await auth.api.getSession({ headers: request.headers });
			viewerUserId = session?.user?.id ?? null;
		} catch {
			viewerUserId = null;
		}
	}

	const cfMeta = (request as Request & { cf?: { asOrganization?: string } }).cf;
	const result = await linkHubService.recordPublicEvent({
		token: parsed.token,
		eventType: parsed.eventType,
		itemId: parsed.itemId ?? null,
		method: request.method,
		userAgent: request.headers.get("user-agent"),
		asOrganization: cfMeta?.asOrganization ?? null,
		viewerUserId,
	});

	return Response.json(
		{ recorded: result.recorded },
		{ status: 202, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } },
	);
}
