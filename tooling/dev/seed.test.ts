import { describe, expect, it } from "vite-plus/test";
import { applicationTimelineEntrySchema, contactSchema } from "@reactive-resume/schema/applications/data";
import { careerProfileDataSchema, careerSourceSchema, careerStoryInputSchema } from "@reactive-resume/schema/career";
import { coverLetterStyleSchema } from "@reactive-resume/schema/cover-letter/data";
import { normalizedJobPostingSchema } from "@reactive-resume/schema/job-feed";
import { resumeDataSchema } from "@reactive-resume/schema/resume/data";
import {
	assertLocalDatabaseUrl,
	buildSeedData,
	DEV_SEED_JOB_PREFIX,
	hashBetterAuthPassword,
	parseSeedCliArgs,
	verifyBetterAuthPassword,
} from "./seed";

describe("assertLocalDatabaseUrl", () => {
	it("accepts localhost, IPv4 loopback, and IPv6 loopback URLs", () => {
		expect(assertLocalDatabaseUrl("postgresql://postgres:postgres@localhost:5432/postgres").hostname).toBe("localhost");
		expect(assertLocalDatabaseUrl("postgresql://postgres:postgres@127.0.0.1:5432/postgres").hostname).toBe("127.0.0.1");
		expect(assertLocalDatabaseUrl("postgresql://postgres:postgres@[::1]:5432/postgres").hostname).toBe("[::1]");
	});

	it("rejects non-local database URLs by default", () => {
		expect(() => assertLocalDatabaseUrl("postgresql://user:pass@db.prod.example.com:5432/app")).toThrow(
			/Refusing to seed non-local database/,
		);
	});

	it("allows non-local URLs only when explicitly opted in", () => {
		const url = assertLocalDatabaseUrl("postgresql://user:pass@db.staging.example.com:5432/app", {
			allowNonLocal: true,
		});
		expect(url.hostname).toBe("db.staging.example.com");
	});
});

describe("parseSeedCliArgs", () => {
	it("parses supported flags and ignores pnpm separator", () => {
		expect(parseSeedCliArgs([])).toEqual({ reset: false, allowNonLocal: false, help: false });
		expect(parseSeedCliArgs(["--", "--reset"])).toEqual({ reset: true, allowNonLocal: false, help: false });
		expect(parseSeedCliArgs(["--reset", "--allow-non-local"])).toEqual({
			reset: true,
			allowNonLocal: true,
			help: false,
		});
		expect(parseSeedCliArgs(["-h"])).toEqual({ reset: false, allowNonLocal: false, help: true });
	});

	it("throws on unknown flags", () => {
		expect(() => parseSeedCliArgs(["--unknown"])).toThrow(/Unknown flag/);
	});
});

describe("hashBetterAuthPassword", () => {
	it("produces bcrypt hashes compatible with packages/auth", async () => {
		const hash = await hashBetterAuthPassword("ActivePass123!");
		expect(hash).toMatch(/^\$2[aby]\$10\$/);
		await expect(verifyBetterAuthPassword(hash, "ActivePass123!")).resolves.toBe(true);
		await expect(verifyBetterAuthPassword(hash, "WrongPass123!")).resolves.toBe(false);
	});
});

describe("buildSeedData", () => {
	it("produces schema-valid fixtures for all three personas and shared job postings", () => {
		const fixedNow = new Date("2026-12-12T12:00:00.000Z");
		const bundle = buildSeedData(fixedNow);

		expect(bundle.accounts.map((account) => account.email)).toEqual([
			"empty@example.com",
			"drafts@example.com",
			"active@example.com",
		]);

		const usernames = new Set<string>();
		for (const account of bundle.accounts) {
			expect(usernames.has(account.username)).toBe(false);
			usernames.add(account.username);

			if (account.profile) {
				expect(() => careerProfileDataSchema.parse(account.profile)).not.toThrow();
			}

			for (const resume of account.resumes) {
				expect(() => resumeDataSchema.parse(resume.data)).not.toThrow();
			}

			for (const letter of account.coverLetters) {
				expect(() => coverLetterStyleSchema.parse(letter.style)).not.toThrow();
			}

			for (const app of account.applications) {
				for (const contact of app.contacts) {
					expect(() => contactSchema.parse(contact)).not.toThrow();
				}
				for (const entry of app.activity) {
					expect(() => applicationTimelineEntrySchema.parse(entry)).not.toThrow();
				}
			}

			for (const fact of account.facts) {
				expect(() => careerSourceSchema.parse(fact.source)).not.toThrow();
			}

			for (const story of account.stories) {
				expect(() => careerStoryInputSchema.parse(story)).not.toThrow();
			}
		}

		expect(bundle.jobPostings.length).toBeGreaterThanOrEqual(4);
		for (const posting of bundle.jobPostings) {
			expect(posting.externalKey.startsWith(DEV_SEED_JOB_PREFIX)).toBe(true);
			expect(posting.expiresAt.getTime()).toBeGreaterThan(fixedNow.getTime());
			expect(() =>
				normalizedJobPostingSchema.parse({
					...posting,
					publicationKnown: true,
				}),
			).not.toThrow();
		}
	});
});
