import { describe, expect, it } from "vite-plus/test";
import { handlePrivacyPolicy, handleTermsOfService } from "./legal";

describe("public OAuth legal routes (/privacy and /terms)", () => {
	it("serves Privacy Policy with Google Workspace Limited Use & zero raw email retention disclosure", async () => {
		const res = handlePrivacyPolicy();
		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
		const html = await res.text();
		expect(html).toContain("Google Workspace API User Data and Developer Policy");
		expect(html).toContain("Zero Raw Email Retention");
		expect(html).toContain("Optional Browser Capture Extension");
		expect(html).toContain("On-Click Job Posting Capture Only");
	});

	it("serves Terms of Service page cleanly", async () => {
		const res = handleTermsOfService();
		expect(res.status).toBe(200);
		expect(await res.text()).toContain("Terms of Service");
	});
});
