import { describe, expect, it } from "vite-plus/test";
import {
	computeEmailBlindIndex,
	decryptField,
	decryptJsonField,
	encryptField,
	encryptJsonField,
	isEncryptedField,
	signInternalSyncRequest,
	verifyInternalSyncRequest,
} from "./field-crypto";

const SECRET_A = "0123456789abcdef0123456789abcdef-master-key-a";
const SECRET_B = "fedcba9876543210fedcba9876543210-master-key-b";

describe("field-crypto", () => {
	it("encrypts and decrypts UTF-8 strings with unique random IVs per call", async () => {
		const plaintext = "Sensitive resume excerpt — Distributed Systems & Security 🔒";
		const aad = "resume:user-123";

		const first = await encryptField(plaintext, SECRET_A, aad);
		const second = await encryptField(plaintext, SECRET_A, aad);

		expect(isEncryptedField(first)).toBe(true);
		expect(first).not.toBe(second);
		expect(first).not.toContain("Distributed Systems");
		expect(await decryptField(first, SECRET_A, aad)).toBe(plaintext);
		expect(await decryptField(second, SECRET_A, aad)).toBe(plaintext);
	});

	it("round-trips structured JSON PII payloads cleanly", async () => {
		const payload = {
			email: "applicant@example.com",
			refreshToken: "1//0g-sensitive-oauth-refresh-token",
			excerpts: ["Built zero-trust gateway", "Reduced tail latency by 42%"],
		};
		const sealed = await encryptJsonField(payload, SECRET_A, "mail_connection:user-42");
		expect(sealed).not.toContain("refreshToken");
		expect(await decryptJsonField<typeof payload>(sealed, SECRET_A, "mail_connection:user-42")).toEqual(payload);
	});

	it("rejects cross-user or cross-table AAD transplantation, wrong secrets, and tampered ciphertexts", async () => {
		const sealed = await encryptField("top-secret-token", SECRET_A, "mail_connection:user-1");

		await expect(decryptField(sealed, SECRET_A, "mail_connection:user-2")).rejects.toThrow();
		await expect(decryptField(sealed, SECRET_A, "ai_provider:user-1")).rejects.toThrow();
		await expect(decryptField(sealed, SECRET_B, "mail_connection:user-1")).rejects.toThrow();

		const flippedChar = sealed.at(-1) === "A" ? "B" : "A";
		const tampered = `${sealed.slice(0, -1)}${flippedChar}`;
		await expect(decryptField(tampered, SECRET_A, "mail_connection:user-1")).rejects.toThrow();
	});

	it("rejects weak secrets shorter than 32 characters", async () => {
		await expect(encryptField("hello", "too-short", "resume:user-1")).rejects.toThrow(/at least 32 characters/);
	});

	it("computes deterministic, case/whitespace-normalized blind indexes separated from encryption keys", async () => {
		const idx1 = await computeEmailBlindIndex("  Alice.Applicant@Example.COM ", SECRET_A);
		const idx2 = await computeEmailBlindIndex("alice.applicant@example.com", SECRET_A);
		const idxOtherSecret = await computeEmailBlindIndex("alice.applicant@example.com", SECRET_B);

		expect(idx1).toMatch(/^[0-9a-f]{64}$/);
		expect(idx1).toBe(idx2);
		expect(idx1).not.toBe(idxOtherSecret);
	});

	it("signs and verifies internal daemon <-> Worker HMAC requests with replay protection", async () => {
		const body = JSON.stringify({ events: [{ applicationId: "app-1", toStatus: "applied" }] });
		const now = 1_796_750_000_000;
		const { timestamp, signature } = await signInternalSyncRequest(body, SECRET_A, now);
		expect(signature).toBe("68f2554436de0593fbdfca76aba1c5fe2abff618f0a2ffe97d2e57025a53930b");

		expect(
			await verifyInternalSyncRequest({
				body,
				timestampHeader: timestamp,
				signatureHeader: signature,
				syncSecret: SECRET_A,
				nowMs: now + 30_000,
			}),
		).toBe(true);

		// Rejects stale replay outside window
		expect(
			await verifyInternalSyncRequest({
				body,
				timestampHeader: timestamp,
				signatureHeader: signature,
				syncSecret: SECRET_A,
				nowMs: now + 10 * 60 * 1000,
			}),
		).toBe(false);

		// Rejects tampered body or wrong secret
		expect(
			await verifyInternalSyncRequest({
				body: `${body} `,
				timestampHeader: timestamp,
				signatureHeader: signature,
				syncSecret: SECRET_A,
				nowMs: now,
			}),
		).toBe(false);
		expect(
			await verifyInternalSyncRequest({
				body,
				timestampHeader: timestamp,
				signatureHeader: signature,
				syncSecret: SECRET_B,
				nowMs: now,
			}),
		).toBe(false);
	});
});
