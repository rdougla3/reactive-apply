import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("@reactive-resume/env/server", () => ({
	env: {
		APP_URL: "https://applicant.observalabs.link",
	},
}));

import { buildLinkHubUrl, mintOpaqueRefToken, normalizeAndValidateHandle, validateSafeOutboundUrl } from "./service";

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

	it("mints opaque lowercase tokens without company identifiers and builds clean URLs", () => {
		const tokenA = mintOpaqueRefToken(8);
		const tokenB = mintOpaqueRefToken(8);
		expect(tokenA).toMatch(/^[23456789abcdefghjkmnpqrstuvwxyz]{8}$/);
		expect(tokenA).not.toBe(tokenB);
		expect(buildLinkHubUrl("dougl", tokenA)).toBe(`https://applicant.observalabs.link/u/dougl/${tokenA}`);
	});
});
