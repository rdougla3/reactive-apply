import { describe, expect, it, vi } from "vite-plus/test";

const envMock = vi.hoisted(() => ({
	FLAG_DISABLE_GMAIL_CONNECT: false,
	GMAIL_ALLOWED_EMAILS: [] as string[],
}));

vi.mock("@reactive-resume/env/server", () => ({
	env: envMock,
}));

import { evaluateGmailConnectGate } from "./gmail-gate";

describe("evaluateGmailConnectGate", () => {
	it("allows any signed-in user when FLAG_DISABLE_GMAIL_CONNECT is false", () => {
		envMock.FLAG_DISABLE_GMAIL_CONNECT = false;
		envMock.GMAIL_ALLOWED_EMAILS = [];

		expect(evaluateGmailConnectGate({ email: "candidate@example.com", role: "user" })).toEqual({ allowed: true });
	});

	it("blocks non-allowlisted standard users when FLAG_DISABLE_GMAIL_CONNECT is true", () => {
		envMock.FLAG_DISABLE_GMAIL_CONNECT = true;
		envMock.GMAIL_ALLOWED_EMAILS = ["friend@example.com"];

		const blocked = evaluateGmailConnectGate({ email: "stranger@example.com", role: "user" });
		expect(blocked.allowed).toBe(false);
		if (!blocked.allowed) {
			expect(blocked.reason).toBe("GMAIL_CONNECT_RESTRICTED");
		}
	});

	it("allows allowlisted emails (case-insensitively) and admin users even when gated", () => {
		envMock.FLAG_DISABLE_GMAIL_CONNECT = true;
		envMock.GMAIL_ALLOWED_EMAILS = ["friend@example.com"];

		expect(evaluateGmailConnectGate({ email: "  Friend@Example.com ", role: "user" })).toEqual({ allowed: true });
		expect(evaluateGmailConnectGate({ email: "owner@observalabs.link", role: "admin" })).toEqual({ allowed: true });
	});
});
