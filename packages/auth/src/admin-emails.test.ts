import { describe, expect, it } from "vite-plus/test";
import { shouldPromoteVerifiedAdmin } from "./admin-emails";

describe("shouldPromoteVerifiedAdmin", () => {
	const allowlist = ["admin@example.test", "ops@example.test"];

	it("promotes verified accounts matching ADMIN_EMAILS case-insensitively", () => {
		expect(
			shouldPromoteVerifiedAdmin({ email: "  ADMIN@Example.Test ", emailVerified: true, role: "user" }, allowlist),
		).toBe(true);
	});

	it("refuses promotion when emailVerified is false or missing", () => {
		expect(
			shouldPromoteVerifiedAdmin({ email: "admin@example.test", emailVerified: false, role: "user" }, allowlist),
		).toBe(false);
		expect(
			shouldPromoteVerifiedAdmin({ email: "admin@example.test", emailVerified: null, role: "user" }, allowlist),
		).toBe(false);
	});

	it("skips accounts already promoted or outside ADMIN_EMAILS", () => {
		expect(
			shouldPromoteVerifiedAdmin({ email: "admin@example.test", emailVerified: true, role: "admin" }, allowlist),
		).toBe(false);
		expect(
			shouldPromoteVerifiedAdmin({ email: "someone@example.test", emailVerified: true, role: "user" }, allowlist),
		).toBe(false);
		expect(shouldPromoteVerifiedAdmin({ email: "admin@example.test", emailVerified: true, role: "user" }, [])).toBe(
			false,
		);
	});
});
