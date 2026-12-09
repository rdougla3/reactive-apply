import type { CoverLetterContent } from "@reactive-resume/schema/cover-letter/data";
import type { ResumeData } from "@reactive-resume/schema/resume/data";
import { describe, expect, it, vi } from "vite-plus/test";
import { createSyntheticPdfPages } from "@reactive-resume/pdf/merge";
import { copyCoverLetterStyle } from "@reactive-resume/resume/cover-letter";
import { sampleResumeData } from "@reactive-resume/schema/resume/sample";

vi.mock("@reactive-resume/env/server", () => ({
	env: {
		APP_URL: "https://applicant.observalabs.link",
	},
}));

import { composeSubmissionPdfBuffer } from "./submission-pdf";

async function fakeFormeRender(data: ResumeData, isCoverLetter: boolean): Promise<Uint8Array> {
	const visibleExp = isCoverLetter ? 1 : data.sections.experience.items.filter((i) => !i.hidden).length;
	const pageTotal = isCoverLetter || visibleExp <= 2 ? 1 : 2;
	return await createSyntheticPdfPages(pageTotal, isCoverLetter ? "CL" : "RESUME");
}

describe("composeSubmissionPdfBuffer", () => {
	const baseResume = structuredClone(sampleResumeData);
	baseResume.sections.experience.items = [
		{
			id: "req-1",
			hidden: false,
			isRequired: true,
			skillTags: ["core"],
			company: "CoreCo",
			position: "Senior Engineer",
			location: "Remote",
			period: "2023 - Present",
			website: { url: "", label: "", inlineLink: false },
			description: "<p>Core systems leadership.</p>",
			roles: [],
		},
		{
			id: "opt-rust",
			hidden: false,
			isRequired: false,
			skillTags: ["rust", "workers"],
			company: "EdgeCo",
			position: "Rust Engineer",
			location: "Remote",
			period: "2021 - 2023",
			website: { url: "", label: "", inlineLink: false },
			description: "<p>Built Rust edge workers.</p>",
			roles: [],
		},
		{
			id: "opt-legacy",
			hidden: false,
			isRequired: false,
			skillTags: ["php"],
			company: "OldWeb",
			position: "Web Dev",
			location: "Chicago",
			period: "2019 - 2021",
			website: { url: "", label: "", inlineLink: false },
			description: "<p>Maintained legacy PHP templates.</p>",
			roles: [],
		},
	];
	for (const [key, section] of Object.entries(baseResume.sections)) {
		if (key !== "experience" && key !== "profiles") section.items = [];
	}
	baseResume.customSections = [];

	const sampleLetter: CoverLetterContent & { name: string } = {
		name: "Cloudflare Cover Letter",
		layout: "structured",
		recipient: "",
		recipientName: "Hiring Team",
		recipientCompany: "Cloudflare",
		letterDate: "2026-12-08",
		greeting: "Dear Hiring Team,",
		content: "<p>Excited to apply for the Rust Workers role.</p>",
		signOff: "Best,\nDoug",
		style: copyCoverLetterStyle(baseResume),
	};

	it("produces an exact 2-page Combined PDF (1p Cover Letter + 1p fitted Resume) with Link Hub URL injected into both", async () => {
		const seenHeaders: string[] = [];
		const result = await composeSubmissionPdfBuffer({
			mode: "combined",
			jobDescription: "Looking for a Rust and Cloudflare Workers engineer.",
			resume: { name: "Master Resume", data: baseResume },
			letter: sampleLetter,
			tailoringMode: "modular_excerpts",
			headlineOverride: "Distributed Systems & Edge Engineer",
			linkHub: {
				url: "https://applicant.observalabs.link/u/dougl/k7m9x2p4",
				mode: "consolidate",
			},
			renderPdfBytes: async (data, isCoverLetter) => {
				seenHeaders.push(`${isCoverLetter ? "CL" : "RES"}:${data.basics.website.url}`);
				return await fakeFormeRender(data, isCoverLetter);
			},
		});

		expect(result.pageCount).toBe(2);
		expect(result.selectedItemIds).toContain("req-1");
		expect(result.selectedItemIds).toContain("opt-rust");
		expect(result.droppedForBudgetIds).toEqual(["opt-legacy"]);
		expect(seenHeaders).toContain("CL:https://applicant.observalabs.link/u/dougl/k7m9x2p4");
		expect(seenHeaders).toContain("RES:https://applicant.observalabs.link/u/dougl/k7m9x2p4");
	});

	it("produces a standalone 1-page Cover Letter PDF when mode is 'cover-letter'", async () => {
		const result = await composeSubmissionPdfBuffer({
			mode: "cover-letter",
			jobDescription: "Rust role",
			letter: sampleLetter,
			linkHub: {
				url: "https://applicant.observalabs.link/u/dougl/k7m9x2p4",
				mode: "alongside",
			},
			renderPdfBytes: fakeFormeRender,
		});

		expect(result.pageCount).toBe(1);
		expect(result.filename).toMatch(/\.pdf$/);
	});
});
