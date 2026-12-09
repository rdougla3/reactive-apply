// @vitest-environment happy-dom
import { describe, expect, it } from "vite-plus/test";
import { captureDocument } from "./content";

// Selection privacy runs in posting-capture-extension.spec.ts: happy-dom has no layout rectangles.
describe("interaction-scoped browser capture", () => {
	it("extracts one structured posting without unrelated DOM, form/session data or a provider request", () => {
		document.body.innerHTML = `<nav>UNRELATED</nav><aside>PRIVATE CHAT</aside><form><input value="PASSWORD"><textarea>SECRET TOKEN</textarea></form><main>ACCOUNT EMAIL</main>`;
		const script = document.createElement("script");
		script.type = "application/ld+json";
		script.textContent = JSON.stringify({
			"@type": "JobPosting",
			title: "Engineer",
			hiringOrganization: { name: "Fictional Co" },
			jobLocation: { address: { addressLocality: "Berlin", addressCountry: "DE" } },
			description: "<p>Build safe tools.</p><script>SESSION</script>",
		});
		document.body.append(script);
		const capture = captureDocument(document, "https://jobs.example.test/role?token=SECRET&utm_source=click");
		expect(capture).toMatchObject({
			role: "Engineer",
			company: "Fictional Co",
			location: "Berlin, DE",
			description: "Build safe tools.",
			url: "https://jobs.example.test/role",
		});
		expect(JSON.stringify(capture)).not.toMatch(/UNRELATED|PRIVATE|PASSWORD|SECRET|SESSION|ACCOUNT/);
	});
	it("does not fall back to the whole page when structured capture is unavailable", () => {
		document.body.innerHTML = "<main>PRIVATE ACCOUNT</main><form>SESSION</form>";
		document.getSelection()?.removeAllRanges();
		expect(captureDocument(document, "https://jobs.example.test/role").description).toBe("");
	});

	it("extracts SPA job-posting containers on known boards (e.g. LinkedIn / Workday) without scraping forms or nav", () => {
		document.body.innerHTML = `
			<nav>MESSAGING INBOX</nav>
			<div class="job-details-jobs-unified-top-card__job-title">Staff Systems Engineer</div>
			<div class="job-details-jobs-unified-top-card__company-name">Cloudflare</div>
			<div class="job-details-jobs-unified-top-card__primary-description-container">Austin, TX (Remote)</div>
			<div id="job-details"><p>Build edge compute and zero-trust services.</p><form><input value="CSRF_SECRET" /></form></div>
		`;
		document.getSelection()?.removeAllRanges();
		const capture = captureDocument(document, "https://www.linkedin.com/jobs/view/4123456789/?trk=secret");
		expect(capture).toMatchObject({
			role: "Staff Systems Engineer",
			company: "Cloudflare",
			location: "Austin, TX (Remote)",
			description: "Build edge compute and zero-trust services.",
			url: "https://www.linkedin.com/jobs/view/4123456789/",
		});
		expect(JSON.stringify(capture)).not.toMatch(/MESSAGING|CSRF_SECRET/);
	});
});
