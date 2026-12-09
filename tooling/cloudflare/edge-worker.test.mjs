import assert from "node:assert/strict";
import test from "node:test";
import worker from "./edge-worker.mjs";

function createMockEnv(assets = {}) {
	return {
		ASSETS: {
			async fetch(req) {
				const path = new URL(req.url).pathname;
				if (Object.hasOwn(assets, path)) {
					return new Response(assets[path].body, {
						status: 200,
						headers: { "Content-Type": assets[path].type },
					});
				}
				return new Response("Not Found", { status: 404 });
			},
		},
	};
}

test("serves static assets directly from Workers Assets with header tag", async () => {
	const env = createMockEnv({
		"/push-sw.js": { body: "self.addEventListener('push',()=>{});", type: "application/javascript" },
		"/assets/forme_bg-test.wasm": { body: "wasm", type: "application/wasm" },
	});
	const res1 = await worker.fetch(new Request("https://applicant.observalabs.link/push-sw.js"), env);
	assert.equal(res1.status, 200);
	assert.equal(res1.headers.get("X-Hosting-Source"), "cloudflare-worker-assets");

	const res2 = await worker.fetch(new Request("https://applicant.observalabs.link/assets/forme_bg-test.wasm"), env);
	assert.equal(res2.status, 200);
	assert.equal(res2.headers.get("X-Hosting-Source"), "cloudflare-worker-assets");
});

test("passes /api/* and /u/* through to tunnel origin with no-store on API", async () => {
	const originalFetch = globalThis.fetch;
	globalThis.fetch = async (req) => {
		const path = new URL(req.url).pathname;
		return new Response(JSON.stringify({ path }), {
			status: 200,
			headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=60" },
		});
	};
	try {
		const env = createMockEnv();
		const apiRes = await worker.fetch(new Request("https://applicant.observalabs.link/api/health"), env);
		assert.equal(apiRes.status, 200);
		assert.equal(apiRes.headers.get("X-Hosting-Source"), "applicant-backend");
		assert.equal(apiRes.headers.get("Cache-Control"), "no-store");

		const hubRes = await worker.fetch(new Request("https://applicant.observalabs.link/u/dougl/abc12345"), env);
		assert.equal(hubRes.status, 200);
		assert.equal(hubRes.headers.get("X-Hosting-Source"), "applicant-backend");
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("falls back to SPA index.html for HTML navigations and 503 JSON for /api/* when origin is offline", async () => {
	const originalFetch = globalThis.fetch;
	globalThis.fetch = async () => {
		throw new Error("Tunnel unreachable");
	};
	try {
		const env = createMockEnv({
			"/index.html": { body: "<!doctype html><div id='root'></div>", type: "text/html" },
		});
		const htmlRes = await worker.fetch(
			new Request("https://applicant.observalabs.link/dashboard/applications", {
				headers: { Accept: "text/html,application/xhtml+xml" },
			}),
			env,
		);
		assert.equal(htmlRes.status, 200);
		assert.equal(htmlRes.headers.get("X-Hosting-Source"), "cloudflare-worker-assets-fallback");
		assert.equal(htmlRes.headers.get("Cache-Control"), "no-store");

		const apiRes = await worker.fetch(new Request("https://applicant.observalabs.link/api/health"), env);
		assert.equal(apiRes.status, 503);
		assert.match(apiRes.headers.get("Content-Type") ?? "", /application\/json/);
	} finally {
		globalThis.fetch = originalFetch;
	}
});
