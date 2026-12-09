import { beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { encryptJsonField } from "@reactive-resume/utils/field-crypto";
const mocks = vi.hoisted(() => ({
	rows: [] as { id: string; encryptedSubscription: string }[],
	fetch: vi.fn(),
	removed: vi.fn(),
	delivered: vi.fn(),
	env: {
		ENCRYPTION_SECRET: "synthetic-push-encryption-secret-32-characters",
		VAPID_SUBJECT: "mailto:admin@example.test",
		VAPID_PUBLIC_KEY: "",
		VAPID_PRIVATE_KEY: "",
	},
}));
vi.mock("@reactive-resume/env/server", () => ({ env: mocks.env }));
vi.mock("@reactive-resume/utils/url-security.node", () => ({ fetchPublic: mocks.fetch }));
vi.mock("@reactive-resume/db/client", () => ({
	db: {
		select: () => ({ from: () => ({ where: () => ({ limit: async () => mocks.rows }) }) }),
		delete: () => ({ where: mocks.removed }),
		update: () => ({ set: () => ({ where: mocks.delivered }) }),
	},
}));
import { sendInquiryPush } from "./push";

beforeAll(async () => {
	const vapid = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
	mocks.env.VAPID_PUBLIC_KEY = Buffer.from(await crypto.subtle.exportKey("raw", vapid.publicKey)).toString("base64url");
	mocks.env.VAPID_PRIVATE_KEY = (await crypto.subtle.exportKey("jwk", vapid.privateKey)).d ?? "";
	const receiver = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
	const subscription = {
		endpoint: "https://push.example.test/send/synthetic",
		keys: {
			p256dh: Buffer.from(await crypto.subtle.exportKey("raw", receiver.publicKey)).toString("base64url"),
			auth: Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url"),
		},
	};
	mocks.rows = [
		{
			id: "push",
			encryptedSubscription: await encryptJsonField(
				subscription,
				mocks.env.ENCRYPTION_SECRET,
				"push_subscription:alice",
			),
		},
	];
});
beforeEach(() => {
	mocks.fetch.mockReset().mockResolvedValue(new Response(null, { status: 201 }));
	mocks.removed.mockReset();
	mocks.delivered.mockReset();
});
describe("inquiry Web Push delivery", () => {
	it("sends encrypted, VAPID-authenticated notifications and records delivery", async () => {
		await sendInquiryPush({
			userId: "alice",
			title: "Sample Labs: interview invite",
			url: "https://example.test/application",
		});
		const [endpoint, payload] = mocks.fetch.mock.calls[0] ?? [];
		expect(endpoint).toBe("https://push.example.test/send/synthetic");
		expect(payload.headers["content-encoding"]).toBe("aes128gcm");
		expect(payload.headers.authorization).toMatch(/^vapid /);
		expect(Buffer.from(payload.body).toString()).not.toContain("Sample Labs");
		expect(mocks.delivered).toHaveBeenCalledOnce();
	});
	it("removes expired subscriptions and isolates delivery failures", async () => {
		mocks.fetch.mockResolvedValueOnce(new Response(null, { status: 410 }));
		await sendInquiryPush({ userId: "alice", title: "Inquiry", url: "https://example.test/application" });
		expect(mocks.removed).toHaveBeenCalledOnce();
		mocks.fetch.mockRejectedValueOnce(new Error("Unavailable"));
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		await expect(
			sendInquiryPush({ userId: "alice", title: "Inquiry", url: "https://example.test/application" }),
		).resolves.toBeUndefined();
		warn.mockRestore();
	});
});
