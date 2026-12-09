import { describe, expect, it } from "vite-plus/test";
import { isLikelyAutomatedScanner } from "./link-hub-guard";

describe("isLikelyAutomatedScanner", () => {
	it("flags HEAD probes, unfurlers, corporate mail security ASNs, and owner self-views", () => {
		expect(isLikelyAutomatedScanner({ method: "HEAD", userAgent: "Mozilla/5.0" })).toBe(true);
		expect(isLikelyAutomatedScanner({ method: "GET", userAgent: "Slackbot-LinkExpanding 1.0" })).toBe(true);
		expect(
			isLikelyAutomatedScanner({ method: "GET", userAgent: "Mozilla/5.0", asOrganization: "Proofpoint, Inc." }),
		).toBe(true);
		expect(isLikelyAutomatedScanner({ method: "GET", userAgent: "Mozilla/5.0", isOwnerPreview: true })).toBe(true);
	});

	it("permits interactive browser requests", () => {
		expect(
			isLikelyAutomatedScanner({
				method: "POST",
				userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
			}),
		).toBe(false);
	});
});
