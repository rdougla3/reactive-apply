import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("@reactive-resume/env/server", () => ({
	env: {
		APP_URL: "https://applicant.observalabs.link",
	},
}));

import {
	buildLinkHubCallbackUrl,
	buildLinkHubUrl,
	mintOpaqueRefToken,
	normalizeAndValidateHandle,
	validateMintedPassUrl,
	validateMintEndpointUrl,
	validateSafeOutboundUrl,
} from "./service";

describe("linkHubService helpers", () => {
	it("normalizes valid handles and rejects reserved or malformed slugs", () => {
		expect(normalizeAndValidateHandle("  Doug-Ross99 ")).toBe("doug-ross99");
		expect(() => normalizeAndValidateHandle("api")).toThrow(/reserved/i);
		expect(() => normalizeAndValidateHandle("ab")).toThrow(/3–30/);
		expect(() => normalizeAndValidateHandle("bad--slug")).toThrow(/3–30/);
	});

	it("rejects unsafe javascript: or data: URLs while allowing https:// and mailto:", () => {
		expect(validateSafeOutboundUrl("https://portfolio.observalabs.link/")).toBe("https://portfolio.observalabs.link/");
		expect(validateSafeOutboundUrl("mailto:doug@observalabs.link")).toBe("mailto:doug@observalabs.link");
		expect(() => validateSafeOutboundUrl("javascript:alert(1)")).toThrow(/https:\/\/, http:\/\/, or mailto:/);
	});

	it("validates public HTTPS minting endpoints and rejects cleartext, embedded credentials, or private hosts", () => {
		expect(validateMintEndpointUrl(" https://portfolio.example.com/api/passes/mint ")).toBe(
			"https://portfolio.example.com/api/passes/mint",
		);
		expect(() => validateMintEndpointUrl("http://portfolio.example.com/api/passes/mint")).toThrow(/https:\/\//i);
		expect(() => validateMintEndpointUrl("https://user:pass@portfolio.example.com/api/passes/mint")).toThrow(
			/credentials/i,
		);
		expect(() => validateMintEndpointUrl("https://localhost:8787/api/passes/mint")).toThrow(/public address/i);
		expect(() => validateMintEndpointUrl("https://127.0.0.1/api/passes/mint")).toThrow(/public address/i);
		expect(() => validateMintEndpointUrl("https://192.168.1.50/api/passes/mint")).toThrow(/public address/i);
	});

	it("validates minted pass URLs returned by external endpoints and builds the OpenAPI callback URL", () => {
		expect(validateMintedPassUrl("https://portfolio.example.com/p/k7m4p9x2")).toBe(
			"https://portfolio.example.com/p/k7m4p9x2",
		);
		expect(() => validateMintedPassUrl("javascript:alert(1)")).toThrow(/https:\/\//i);
		expect(() => validateMintedPassUrl("")).toThrow(/valid pass URL/i);
		expect(buildLinkHubCallbackUrl()).toBe("https://applicant.observalabs.link/api/openapi/link-hub/events");
	});

	it("mints opaque lowercase tokens without company identifiers and builds clean URLs", () => {
		const tokenA = mintOpaqueRefToken(8);
		const tokenB = mintOpaqueRefToken(8);
		expect(tokenA).toMatch(/^[23456789abcdefghjkmnpqrstuvwxyz]{8}$/);
		expect(tokenA).not.toBe(tokenB);
		expect(buildLinkHubUrl("dougl", tokenA)).toBe(`https://applicant.observalabs.link/u/dougl/${tokenA}`);
	});
});
