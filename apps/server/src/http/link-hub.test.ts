import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
	getPublicHubPage: vi.fn(),
	recordPublicEvent: vi.fn(),
	getSession: vi.fn(),
}));

vi.mock("@reactive-resume/api/features/link-hub", () => ({
	linkHubService: {
		getPublicHubPage: mocks.getPublicHubPage,
		recordPublicEvent: mocks.recordPublicEvent,
	},
}));

vi.mock("@reactive-resume/auth/config", () => ({
	auth: {
		api: {
			getSession: mocks.getSession,
		},
	},
}));

import { handleLinkHubBeaconScript, handleLinkHubEventBeacon, handlePublicLinkHubPage } from "./link-hub";

describe("Hosted Link Hub HTTP handlers", () => {
	beforeEach(() => {
		mocks.getPublicHubPage.mockReset();
		mocks.recordPublicEvent.mockReset();
		mocks.getSession.mockReset().mockResolvedValue(null);
	});

	it("renders escaped HTML with strict CSP, noindex, no-referrer, and supports both /u/:handle/:token and ?ref=", async () => {
		mocks.getPublicHubPage.mockResolvedValue({
			userId: "user-1",
			handle: "dougl",
			displayName: 'Doug <script>alert("xss")</script>',
			headline: "Systems & Cloud Engineer",
			validToken: "k7m9x2p4",
			items: [
				{
					id: "item-1",
					userId: "user-1",
					label: "Portfolio",
					url: "https://portfolio.observalabs.link/",
					icon: null,
					skillTags: [],
					sortOrder: 0,
					pinned: true,
				},
			],
		});

		const response = await handlePublicLinkHubPage(
			new Request("https://applicant.observalabs.link/u/dougl?ref=k7m9x2p4"),
			"dougl",
		);
		expect(response.status).toBe(200);
		expect(mocks.getPublicHubPage).toHaveBeenCalledWith("dougl", "k7m9x2p4");
		expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
		expect(response.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
		expect(response.headers.get("Content-Security-Policy")).toContain("script-src 'self'");

		const html = await response.text();
		expect(html).not.toContain('<script>alert("xss")</script>');
		expect(html).toContain('data-hub-token="k7m9x2p4"');
		expect(html).toContain('src="/u/_beacon.js"');
		expect(html).toContain("Featured");
	});

	it("returns 404 when handle does not exist or is disabled, and serves external beacon script", async () => {
		mocks.getPublicHubPage.mockResolvedValue(null);
		const missing = await handlePublicLinkHubPage(new Request("https://applicant.observalabs.link/u/ghost"), "ghost");
		expect(missing.status).toBe(404);

		const script = handleLinkHubBeaconScript();
		expect(script.status).toBe(200);
		expect(script.headers.get("Content-Type")).toContain("application/javascript");
	});

	it("forwards active owner session ID to recordPublicEvent so self-previews are excluded", async () => {
		mocks.getSession.mockResolvedValue({ user: { id: "owner-123" } });
		mocks.recordPublicEvent.mockResolvedValue({ recorded: false, isFirstOpen: false, applicationId: "app-1" });

		const response = await handleLinkHubEventBeacon(
			new Request("https://applicant.observalabs.link/api/hub/events", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					cookie: "better-auth.session_token=abc",
					"user-agent": "Mozilla/5.0",
				},
				body: JSON.stringify({ token: "k7m9x2p4", eventType: "open" }),
			}),
		);

		expect(response.status).toBe(202);
		expect(mocks.recordPublicEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				token: "k7m9x2p4",
				eventType: "open",
				viewerUserId: "owner-123",
			}),
		);
	});
});
