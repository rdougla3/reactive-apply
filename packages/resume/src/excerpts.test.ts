import type { ResumeData } from "@reactive-resume/schema/resume/data";
import { describe, expect, it } from "vite-plus/test";
import { sampleResumeData } from "@reactive-resume/schema/resume/sample";
import { parseResumeDataForWrite } from "@reactive-resume/schema/resume/write";
import { fitResumeExcerptsToPageBudget, injectLinkHubIntoResume, scoreExcerptAgainstJob } from "./excerpts";

function buildFixtureResume(): ResumeData {
	const resume = structuredClone(sampleResumeData);
	resume.sections.experience.items = [
		{
			id: "exp-req-1",
			hidden: false,
			isRequired: true,
			skillTags: ["leadership"],
			company: "CoreSystems",
			position: "Senior Software Engineer",
			location: "Remote",
			period: "2023 - Present",
			website: { url: "", label: "", inlineLink: false },
			description: "<p>Led core reliability architecture across production clusters.</p>",
			roles: [],
		},
		{
			id: "exp-rust",
			hidden: false,
			isRequired: false,
			skillTags: ["rust", "cloudflare-workers", "distributed-systems"],
			company: "EdgeLabs",
			position: "Systems Engineer",
			location: "Austin, TX",
			period: "2021 - 2023",
			website: { url: "", label: "", inlineLink: false },
			description: "<p>Built low-latency Rust & WebAssembly worker pipelines at the edge.</p>",
			roles: [],
		},
		{
			id: "exp-mobile",
			hidden: false,
			isRequired: false,
			skillTags: ["ios", "swift", "uikit"],
			company: "AppCo",
			position: "iOS Developer",
			location: "Chicago, IL",
			period: "2019 - 2021",
			website: { url: "", label: "", inlineLink: false },
			description: "<p>Shipped consumer Swift and UIKit mobile applications.</p>",
			roles: [],
		},
		{
			id: "exp-postgres",
			hidden: false,
			isRequired: false,
			skillTags: ["postgresql", "drizzle"],
			company: "DataWorks",
			position: "Backend Engineer",
			location: "Remote",
			period: "2018 - 2019",
			website: { url: "", label: "", inlineLink: false },
			description: "<p>Designed high-throughput PostgreSQL indexing and query planners.</p>",
			roles: [],
		},
	];
	// Keep other sections minimal so our page-budget test focuses deterministically on experience items.
	for (const [key, section] of Object.entries(resume.sections)) {
		if (key !== "experience" && key !== "profiles") {
			section.items = [];
		}
	}
	resume.customSections = [];
	return resume;
}

describe("modular excerpts schema & 1-page budget fitter", () => {
	it("validates isRequired, skillTags, and tailoringMode cleanly through writableResumeDataSchema", () => {
		const fixture = buildFixtureResume();
		fixture.metadata.tailoringMode = "modular_excerpts";
		const parsed = parseResumeDataForWrite(fixture);
		expect(parsed.metadata.tailoringMode).toBe("modular_excerpts");
		expect(parsed.sections.experience.items[0]?.isRequired).toBe(true);
		expect(parsed.sections.experience.items[1]?.skillTags).toEqual([
			"rust",
			"cloudflare-workers",
			"distributed-systems",
		]);
	});

	it("ranks matching skillTags higher than unrelated items and fits optional excerpts to a strict 1-page budget", async () => {
		const fixture = buildFixtureResume();
		const jobDescription =
			"We are hiring a Distributed Systems Engineer experienced with Rust, Cloudflare Workers, WebAssembly, and PostgreSQL.";

		const rustItem = fixture.sections.experience.items[1];
		const mobileItem = fixture.sections.experience.items[2];
		if (!rustItem || !mobileItem) throw new Error("Missing fixture items");
		expect(scoreExcerptAgainstJob(rustItem, jobDescription)).toBeGreaterThan(
			scoreExcerptAgainstJob(mobileItem, jobDescription),
		);

		// Simulate Forme page measurement where at most 3 visible experience items fit on 1 page (4 spills onto page 2).
		const measurePages = (candidate: ResumeData) => {
			const visibleExp = candidate.sections.experience.items.filter((item) => !item.hidden).length;
			return visibleExp <= 3 ? 1 : 2;
		};

		const result = await fitResumeExcerptsToPageBudget({
			data: fixture,
			jobDescription,
			measurePages,
			maxPages: 1,
		});

		const profileIds = fixture.sections.profiles.items.map((item) => item.id);
		expect(result.pageCount).toBe(1);
		expect(result.overflowedRequired).toBe(false);
		expect(result.selectedItemIds).toEqual([...profileIds, "exp-req-1", "exp-rust", "exp-postgres"]);
		expect(result.droppedForBudgetIds).toEqual(["exp-mobile"]);
		expect(result.data.sections.experience.items.find((i) => i.id === "exp-mobile")?.hidden).toBe(true);
	});

	it("supports whole_resume_header_only mode without hiding items while tailoring headline and Link Hub URL", async () => {
		const fixture = buildFixtureResume();
		const result = await fitResumeExcerptsToPageBudget({
			data: fixture,
			mode: "whole_resume_header_only",
			jobDescription: "Rust role",
			headlineOverride: "Staff Distributed Systems Engineer",
			linkHub: {
				url: "https://applicant.observalabs.link/u/dougl/k7m9x2",
				mode: "consolidate",
			},
			measurePages: () => 1,
		});

		expect(result.data.basics.headline).toBe("Staff Distributed Systems Engineer");
		expect(result.data.basics.website).toEqual({
			url: "https://applicant.observalabs.link/u/dougl/k7m9x2",
			label: "applicant.observalabs.link/u/dougl/k7m9x2",
		});
		expect(result.data.sections.profiles.hidden).toBe(true);
		expect(result.data.sections.experience.items.every((item) => !item.hidden)).toBe(true);
	});

	it("preserves existing links when Link Hub header mode is 'alongside'", () => {
		const fixture = buildFixtureResume();
		fixture.basics.website = { url: "https://portfolio.observalabs.link", label: "Portfolio" };
		const injected = injectLinkHubIntoResume(fixture, {
			url: "https://applicant.observalabs.link/u/dougl/k7m9x2",
			mode: "alongside",
		});

		expect(injected.basics.website.url).toBe("https://portfolio.observalabs.link");
		expect(injected.basics.customFields.at(-1)).toMatchObject({
			link: "https://applicant.observalabs.link/u/dougl/k7m9x2",
			text: "applicant.observalabs.link/u/dougl/k7m9x2",
		});
	});

	it("stays idempotent across re-exports and replaces prior Link Hub tokens when copying a copy", () => {
		const fixture = buildFixtureResume();
		const initialCustomFieldCount = fixture.basics.customFields.length;
		fixture.basics.website = { url: "", label: "" };
		const first = injectLinkHubIntoResume(fixture, {
			url: "https://applicant.observalabs.link/u/dougl/token001",
			displayText: "Portfolio & GitHub",
			mode: "alongside",
		});
		expect(first.basics.website).toEqual({
			url: "https://applicant.observalabs.link/u/dougl/token001",
			label: "Portfolio & GitHub",
		});
		expect(first.basics.customFields).toHaveLength(initialCustomFieldCount);

		const reexported = injectLinkHubIntoResume(first, {
			url: "https://applicant.observalabs.link/u/dougl/token001",
			displayText: "Portfolio & GitHub",
			mode: "alongside",
		});
		expect(reexported.basics.website).toEqual(first.basics.website);
		expect(reexported.basics.customFields).toHaveLength(initialCustomFieldCount);

		const secondJobCopy = injectLinkHubIntoResume(first, {
			url: "https://applicant.observalabs.link/u/dougl/token002",
			displayText: "Portfolio & GitHub",
			mode: "alongside",
		});
		expect(secondJobCopy.basics.website).toEqual({
			url: "https://applicant.observalabs.link/u/dougl/token002",
			label: "Portfolio & GitHub",
		});
		expect(secondJobCopy.basics.customFields).toHaveLength(initialCustomFieldCount);
	});
});
