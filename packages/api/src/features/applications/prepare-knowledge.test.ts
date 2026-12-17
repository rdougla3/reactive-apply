import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("../career/service", () => ({ careerService: {} }));

import { buildPrepareKnowledge } from "./prepare-knowledge";

const fact = (id: string, text: string) => ({
	id,
	text,
	category: "accomplishment",
	applicationId: null,
	source: { kind: "manual", id: "m" },
	updatedAt: new Date(),
});
const story = {
	id: "story-1",
	data: {
		title: "Fictional migration",
		situation: "Legacy queue",
		task: "Replace it",
		action: "Led the rewrite",
		result: "Fewer pages",
		reflection: "",
		factIds: ["fact-1"],
		tags: [],
		applicationId: null,
	},
};

describe("buildPrepareKnowledge", () => {
	it("returns null when Knowledge is empty", () => {
		expect(buildPrepareKnowledge({ facts: [], stories: [] }, null)).toBeNull();
	});

	it("includes every fact and story in full, plus the Fit mapping to known facts only", () => {
		const facts = Array.from({ length: 45 }, (_, index) => fact(`fact-${index}`, `Fictional fact number ${index}`));
		const block = buildPrepareKnowledge({ facts, stories: [story] } as never, {
			kind: "fit",
			headline: "",
			summary: "",
			requirements: [
				{ text: "Queues", origin: "posting", status: "supported", evidence: "", factIds: ["fact-1", "forgotten"] },
			],
			checks: [],
			ask: null,
		});
		expect(block).toContain("<<<KNOWLEDGE_START>>>");
		// More than the assistant's 30-item search limit: nothing is left out.
		expect(block).toContain("[fact-44] (accomplishment) Fictional fact number 44");
		expect(block).toContain("[story-1] Fictional migration");
		expect(block).toContain("Action: Led the rewrite");
		expect(block).toContain("- Queues (supported): fact-1");
		expect(block).not.toContain("forgotten");
	});
});
