import { describe, expect, it } from "vite-plus/test";
import { careerProfileDataSchema, careerProfileUpdateSchema, careerProfileLegacySaveSchema } from "./career";
import { parseDiscoverySettings, normalizedJobPostingSchema } from "./job-feed";

describe("discovery settings", () => {
	it("defaults old profiles on reads while partial and legacy writes preserve omission", () => {
		expect(careerProfileDataSchema.parse({})).toMatchObject({
			excludedKeywords: [],
			experienceLevels: [],
			trackedAtsBoards: [],
		});
		expect(careerProfileUpdateSchema.parse({})).toEqual({});
		expect(careerProfileLegacySaveSchema.parse({})).not.toHaveProperty("experienceLevels");
	});
	it("parses both settings forms and rejects malformed or unsafe board slugs", () => {
		expect(
			parseDiscoverySettings("travel,contract\nonsite", ["senior"], "greenhouse:sample\nashby:company"),
		).toMatchObject({
			excludedKeywords: ["travel", "contract", "onsite"],
			trackedAtsBoards: [
				{ provider: "greenhouse", slug: "sample" },
				{ provider: "ashby", slug: "company" },
			],
		});
		for (const boards of ["other:sample", "lever:../../internal", "ashby:sample:extra"])
			expect(() => parseDiscoverySettings("", [], boards)).toThrow();
	});
	it("rejects bad pay ranges and non-public posting URLs", () => {
		const job = {
			externalKey: "job",
			source: "lever",
			company: "Sample",
			title: "Engineer",
			description: "",
			postedAt: new Date(),
			expiresAt: new Date(),
			applyUrl: "https://example.test/jobs/1?utm_source=board",
		};
		expect(normalizedJobPostingSchema.parse(job).applyUrl).toBe("https://example.test/jobs/1");
		expect(() => normalizedJobPostingSchema.parse({ ...job, applyUrl: "javascript:alert(1)" })).toThrow();
		expect(() => normalizedJobPostingSchema.parse({ ...job, salaryMin: 100, salaryMax: 50 })).toThrow();
	});
});
