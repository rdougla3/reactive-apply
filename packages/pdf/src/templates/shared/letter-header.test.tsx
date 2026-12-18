import type { Template } from "@reactive-resume/schema/templates";
import { describe, expect, it } from "vite-plus/test";
import * as forme from "@formepdf/core";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createCoverLetterResumeData } from "@reactive-resume/resume/cover-letter";
import { sampleResumeData } from "@reactive-resume/schema/resume/sample";
import { renderResume } from "../../forme/render";

const letterIn = (template: Template) => {
	const { notes: _notes, layout: _layout, ...metadata } = { ...sampleResumeData.metadata, template };
	return createCoverLetterResumeData({
		name: "Letter",
		recipient: "<p>Hiring Manager</p>",
		content: "<p>Dear team, I would like to apply.</p>",
		style: {
			basics: sampleResumeData.basics,
			picture: { ...sampleResumeData.picture, hidden: true },
			metadata,
			sectionId: "letter",
			itemId: "letter-item",
		},
	});
};

describe("letters", () => {
	// A letter's page is full width; templates that keep their header in the sidebar still print it.
	it.each(["gengar"] as const)("prints the sender's header in %s", { timeout: 60_000 }, async (template) => {
		const { pdf } = await renderResume(forme, {
			data: letterIn(template),
			template,
			renderOptions: { includeCoverLetterHeader: true },
		});
		const document = await getDocument({ data: pdf }).promise;
		const text = (await (await document.getPage(1)).getTextContent()).items
			.map((item) => ("str" in item ? item.str : ""))
			.join(" ");

		expect(text).toContain(sampleResumeData.basics.name);
		expect(text).toContain("Dear team");
	});

	it("leaves a blank-line gap between the letter date and the opening greeting", { timeout: 60_000 }, async () => {
		const base = letterIn("onyx");
		const data = createCoverLetterResumeData({
			name: "Letter",
			recipient: "<p>Hiring team<br />Fictional Cedar</p><p>December 17, 2026</p>",
			content: "<p>Dear hiring team,</p><p>I would like to apply for the Systems Engineer role.</p>",
			style: {
				basics: base.basics,
				picture: base.picture,
				metadata: {
					...base.metadata,
					template: "onyx",
				},
				sectionId: "letter",
				itemId: "letter-item",
			},
		});
		const { pdf } = await renderResume(forme, {
			data,
			template: "onyx",
			renderOptions: { includeCoverLetterHeader: true },
		});
		const document = await getDocument({ data: pdf }).promise;
		const items = (await (await document.getPage(1)).getTextContent()).items.filter((item) => "str" in item);
		const dateItem = items.find((item) => item.str.includes("December 17, 2026"));
		const greetingItem = items.find((item) => item.str.includes("Dear hiring team,"));
		const bodyItem = items.find((item) => item.str.includes("I would like to apply"));
		expect(dateItem).toBeDefined();
		expect(greetingItem).toBeDefined();
		expect(bodyItem).toBeDefined();
		const dateY = dateItem?.transform[5] ?? 0;
		const greetingY = greetingItem?.transform[5] ?? 0;
		const bodyY = bodyItem?.transform[5] ?? 0;
		const bodyLineHeight = base.metadata.typography.body.fontSize * base.metadata.typography.body.lineHeight;
		// PDF y decreases down the page: date-to-greeting must exceed one line height by a visible gap (at least paragraph spacing).
		expect(dateY - greetingY).toBeGreaterThan(bodyLineHeight * 1.6);
		expect(greetingY - bodyY).toBeGreaterThan(bodyLineHeight);
	});
});
