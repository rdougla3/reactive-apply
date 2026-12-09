import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { signInternalSyncRequest } from "@reactive-resume/utils/field-crypto";

const SYNC_SECRET = "0123456789abcdef0123456789abcdef-internal-sync";

const mocks = vi.hoisted(() => ({
	listDueMailboxes: vi.fn(),
	ingestEvents: vi.fn(),
	completeCallback: vi.fn(),
	createConnectUrl: vi.fn(),
	getSession: vi.fn(),
	workersAi: undefined as { run: ReturnType<typeof vi.fn> } | undefined,
}));

vi.mock("@reactive-resume/env/server", () => ({
	env: {
		APP_URL: "https://applicant.observalabs.link",
		INTERNAL_SYNC_SECRET: "0123456789abcdef0123456789abcdef-internal-sync",
	},
}));

vi.mock("@reactive-resume/api/features/mail-sync", () => ({
	listDueMailboxesForDaemon: mocks.listDueMailboxes,
	ingestDaemonMailEvents: mocks.ingestEvents,
	sendInquiryPush: vi.fn().mockResolvedValue(undefined),
	internalMailEventsBatchSchema: {
		parse: (v: unknown) => v,
	},
	mailSyncService: {
		completeGmailOAuthCallback: mocks.completeCallback,
		createGmailConnectUrl: mocks.createConnectUrl,
	},
}));

vi.mock("@reactive-resume/auth/config", () => ({
	auth: { api: { getSession: mocks.getSession } },
}));

vi.mock("../cloudflare/ai", () => ({
	getCloudflareWorkersAi: () => mocks.workersAi,
}));

import {
	handleGmailOAuthCallback,
	handleInternalClassifyTieBreak,
	handleInternalIngestMailEvents,
	handleInternalListMailboxes,
} from "./mail-sync";

describe("HMAC internal mail-sync & Workers AI tie-breaker HTTP routes", () => {
	beforeEach(() => {
		mocks.listDueMailboxes.mockReset().mockResolvedValue([{ connectionId: "conn-1" }]);
		mocks.ingestEvents.mockReset().mockResolvedValue({ processed: 1, alerts: [] });
		mocks.completeCallback.mockReset().mockResolvedValue({ userId: "u1", connectionId: "conn-1" });
		mocks.workersAi = undefined;
		mocks.getSession.mockReset().mockResolvedValue({ user: { id: "u1" } });
	});

	it("rejects unsigned or tampered daemon requests and permits valid HMAC-signed requests", async () => {
		const unsigned = await handleInternalListMailboxes(
			new Request("https://applicant.observalabs.link/api/internal/sync/mailboxes"),
		);
		expect(unsigned.status).toBe(401);

		const { timestamp, signature } = await signInternalSyncRequest("", SYNC_SECRET);
		const signed = await handleInternalListMailboxes(
			new Request("https://applicant.observalabs.link/api/internal/sync/mailboxes", {
				headers: {
					"x-sync-timestamp": timestamp,
					"x-sync-signature": signature,
				},
			}),
		);
		expect(signed.status).toBe(200);
		expect(await signed.json()).toEqual({ mailboxes: [{ connectionId: "conn-1" }] });
	});

	it("runs Workers AI tie-breaker on signed ambiguous snippets and ingests signed event batches", async () => {
		mocks.workersAi = {
			run: vi.fn().mockResolvedValue({
				response: JSON.stringify({
					classification: "coding_challenge",
					company: "Cloudflare",
					role: "Systems Engineer",
					summary: "Complete online coding assessment within 72 hours",
					confidence: 92,
				}),
			}),
		};

		const tieBody = JSON.stringify({
			subject: "Next steps with Cloudflare Engineering",
			fromDomain: "cloudflare.com",
			snippet: "Please complete our 60-minute systems assessment.",
			knownCompanies: ["Cloudflare"],
		});
		const sig1 = await signInternalSyncRequest(tieBody, SYNC_SECRET);
		const tieRes = await handleInternalClassifyTieBreak(
			new Request("https://applicant.observalabs.link/api/internal/sync/classify-tiebreak", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					"x-sync-timestamp": sig1.timestamp,
					"x-sync-signature": sig1.signature,
				},
				body: tieBody,
			}),
		);
		expect(tieRes.status).toBe(200);
		expect(await tieRes.json()).toMatchObject({
			classification: "coding_challenge",
			company: "Cloudflare",
			available: true,
		});

		const batchBody = JSON.stringify({ connectionId: "conn-1", events: [] });
		const sig2 = await signInternalSyncRequest(batchBody, SYNC_SECRET);
		const batchRes = await handleInternalIngestMailEvents(
			new Request("https://applicant.observalabs.link/api/internal/sync/mail-events", {
				method: "POST",
				headers: {
					"content-type": "application/json",
					"x-sync-timestamp": sig2.timestamp,
					"x-sync-signature": sig2.signature,
				},
				body: batchBody,
			}),
		);
		expect(batchRes.status).toBe(200);
		expect(await batchRes.json()).toEqual({ processed: 1, alerts: [] });
	});

	it("requires a browser account before completing Gmail OAuth", async () => {
		mocks.getSession.mockResolvedValueOnce(null);
		mocks.completeCallback.mockClear();
		const response = await handleGmailOAuthCallback(
			new Request("https://example.test/api/mail/gmail/callback?code=code&state=state"),
		);
		expect(response.status).toBe(302);
		expect(response.headers.get("Location")).toContain("/auth/login");
		expect(mocks.completeCallback).not.toHaveBeenCalled();
	});

	it("completes Gmail OAuth callback and redirects back to job-search settings", async () => {
		const res = await handleGmailOAuthCallback(
			new Request("https://applicant.observalabs.link/api/mail/gmail/callback?code=auth-code&state=signed-state"),
		);
		expect(res.status).toBe(302);
		expect(res.headers.get("Location")).toBe(
			"https://applicant.observalabs.link/dashboard/settings/preferences?gmail=connected",
		);
	});
});
