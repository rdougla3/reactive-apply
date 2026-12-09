import { describe, expect, it } from "vite-plus/test";
import { handlePwaShareIntake } from "./share-intake";

describe("handlePwaShareIntake (Mobile PWA Share Sheet)", () => {
	it("parses shared title/text/URL, strips tracking query params, and redirects to #posting= draft intake", () => {
		const response = handlePwaShareIntake(
			new Request(
				"https://applicant.observalabs.link/api/intake/share?title=Senior+Systems+Engineer+%E2%80%94+Cloudflare+(Austin)&text=Check+out+this+role+https%3A%2F%2Fboards.greenhouse.io%2Fcloudflare%2Fjobs%2F6259102%3Futm_source%3Dshare",
			),
		);

		expect(response.status).toBe(303);
		const location = response.headers.get("Location");
		if (!location) throw new Error("Expected redirect Location header");
		const target = new URL(location);
		expect(target.pathname).toBe("/dashboard/applications/");
		const decoded = JSON.parse(decodeURIComponent(target.hash.replace(/^#posting=/, "")));
		expect(decoded).toMatchObject({
			url: "https://boards.greenhouse.io/cloudflare/jobs/6259102",
			role: "Senior Systems Engineer",
			company: "Cloudflare",
			location: "Austin",
		});
	});
});
