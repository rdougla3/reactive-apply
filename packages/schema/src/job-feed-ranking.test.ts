import { expect, it } from "vite-plus/test";
import { careerProfileDataSchema } from "./career";
import { rankJobPosting, postingEvidence } from "./job-feed-ranking";

const now = new Date("2026-12-10T12:00:00Z");
const job = {
	title: "Platform engineer",
	location: "Chicago",
	description: "Platform team",
	isRemote: true,
	experienceLevel: "senior",
	salaryMin: 120000,
	salaryMax: 150000,
	currency: "USD",
	lastCheckedAt: now,
};
const profile = careerProfileDataSchema.parse({
	targetRoles: ["Platform engineer"],
	locations: ["Chicago"],
	experienceLevels: ["senior"],
	minBase: { amount: 100000, currency: "USD", period: "year" },
});
it("prioritizes a fully evidenced target role over an unrelated well-paid fresh job", () => {
	expect(rankJobPosting(job, profile, now).score).toBe(100);
	expect(rankJobPosting({ ...job, title: "Account manager" }, profile, now).score).toBeLessThanOrEqual(30);
});
it("does not reward missing salary or invent freshness from ingestion", () => {
	const unknown = rankJobPosting({ ...job, salaryMin: null, salaryMax: null, lastCheckedAt: null }, profile, now);
	expect(unknown.score).toBe(80);
	expect(unknown.uncertainties).toContain("salary");
	expect(unknown.evidenceCoverage).toBeLessThan(100);
});
it("keeps different currencies incomparable", () => {
	expect(rankJobPosting({ ...job, currency: "JPY" }, profile, now).uncertainties).toContain("salary");
});

it("does not treat remote as worldwide eligibility", () => {
	const germany = careerProfileDataSchema.parse({
		targetRoles: ["Platform engineer"],
		searchRegions: ["DE"],
		maxOfficeDays: 0,
	});
	expect(rankJobPosting({ ...job, allowedCountries: ["US"] }, germany, now).eligible).toBe(false);
	expect(rankJobPosting({ ...job, allowedCountries: [] }, germany, now).eligible).toBe(true);
	expect(rankJobPosting({ ...job, allowedCountries: [] }, germany, now).uncertainties).toContain("location");
	expect(postingEvidence("Remote", "", true).allowedCountries).toEqual([]);
	expect(postingEvidence("Remote - Worldwide", "", true).allowedCountries).toEqual(["*"]);
});
it("recognizes explicit country restrictions without guessing from city names", () => {
	expect(postingEvidence("Remote - US", "", true).allowedCountries).toContain("US");
	expect(postingEvidence("Chicago", "", false).allowedCountries).toEqual([]);
});
it("retrieves engineering synonyms and prevents description-only matches from dominating", () => {
	const target = careerProfileDataSchema.parse({ targetRoles: ["Software engineer"] });
	expect(rankJobPosting({ ...job, title: "Software developer" }, target, now).titleRelevance).toBe(32);
	expect(
		rankJobPosting({ ...job, title: "Account manager", description: "Support a software engineer" }, target, now).score,
	).toBeLessThanOrEqual(30);
});
it("does not hide unknown pay while filtering a comparable range below the minimum", () => {
	expect(rankJobPosting({ ...job, salaryMax: 50000, salaryMin: 40000 }, profile, now).eligible).toBe(false);
	expect(rankJobPosting({ ...job, salaryMax: null, salaryMin: null }, profile, now).eligible).toBe(true);
	expect(rankJobPosting({ ...job, currency: "JPY", salaryMax: 50000, salaryMin: 40000 }, profile, now).eligible).toBe(
		true,
	);
});
it("matches short role acronyms only on whole-word boundaries", () => {
	const nurse = careerProfileDataSchema.parse({ targetRoles: ["Registered nurse"] });
	expect(rankJobPosting({ ...job, title: "ICU RN" }, nurse, now).titleRelevance).toBe(32);
	expect(rankJobPosting({ ...job, title: "Internal Auditor" }, nurse, now).titleRelevance).toBe(0);
	expect(rankJobPosting({ ...job, title: "Software Intern" }, nurse, now).titleRelevance).toBe(0);
	const qa = careerProfileDataSchema.parse({ targetRoles: ["Quality assurance"] });
	expect(rankJobPosting({ ...job, title: "QA Engineer" }, qa, now).titleRelevance).toBe(32);
	expect(rankJobPosting({ ...job, title: "Qatar Country Manager" }, qa, now).titleRelevance).toBe(0);
});
it("scores remote-only preferences without requiring city or country filters", () => {
	const remoteOnly = careerProfileDataSchema.parse({
		targetRoles: ["Platform engineer"],
		searchRegions: [],
		maxOfficeDays: 0,
	});
	expect(rankJobPosting(job, remoteOnly, now)).toMatchObject({
		score: 100,
		evidenceCoverage: 100,
		uncertainties: [],
	});
	expect(rankJobPosting({ ...job, isRemote: false, workplace: "unknown" }, remoteOnly, now).uncertainties).toContain(
		"location",
	);
});
