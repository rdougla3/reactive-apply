import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as tables from "@reactive-resume/db/schema";
import { careerProfileDataSchema, careerProfileLegacySaveSchema } from "@reactive-resume/schema/career";
import { normalizedJobPostingSchema } from "@reactive-resume/schema/job-feed";
import { truncateCascade } from "../../test-database";

const fixture = vi.hoisted(() => ({ db: undefined as ReturnType<typeof drizzle> | undefined }));
vi.mock("@reactive-resume/db/client", () => ({
	get db() {
		return fixture.db;
	},
}));
function getDb() {
	if (!fixture.db) throw new Error("Test database is not initialized.");
	return fixture.db;
}
const databaseUrl = process.env.INTEGRATIONS_TEST_DATABASE_URL;
if (process.env.REQUIRE_DB_TESTS && !databaseUrl) throw new Error("Run this suite through pnpm test:db exec.");

describe.skipIf(!databaseUrl)("job discovery with PostgreSQL", () => {
	let pool: Pool;
	let admin: Pool;
	let service: typeof import("./service").jobFeedService;
	let sync: typeof import("./internal-sync");
	let mail: typeof import("../mail-sync/service").mailSyncService;
	const schema = `discovery_${randomUUID().replaceAll("-", "")}`;
	const now = new Date();
	const posting = (externalKey: string, overrides: Record<string, unknown> = {}) =>
		normalizedJobPostingSchema.parse({
			externalKey,
			source: "greenhouse",
			company: "Sample Labs",
			title: "Software engineer",
			location: "Chicago",
			isRemote: true,
			description: "Build useful software. This is a remote role.",
			applyUrl: `https://example.test/jobs/${externalKey}`,
			postedAt: now,
			expiresAt: new Date(now.getTime() + 45 * 86_400_000),
			...overrides,
		});
	beforeAll(async () => {
		admin = new Pool({ connectionString: databaseUrl });
		await admin.query(`CREATE SCHEMA ${schema}`);
		pool = new Pool({ connectionString: databaseUrl, options: `-c search_path=${schema} -c statement_timeout=10000` });
		fixture.db = drizzle({ client: pool });
		const root = new URL("../../../../../migrations/", import.meta.url);
		for (const dir of (await readdir(root)).filter((name) => /^\d+_/.test(name)).sort()) {
			await pool.query((await readFile(new URL(`${dir}/migration.sql`, root), "utf8")).replaceAll('"public".', ""));
		}
		service = (await import("./service")).jobFeedService;
		sync = await import("./internal-sync");
		mail = (await import("../mail-sync/service")).mailSyncService;
	}, 30_000);
	afterAll(async () => {
		await pool?.end();
		await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
		await admin?.end();
	});
	beforeEach(async () => {
		await truncateCascade(pool, ['"user"', "job_posting"]);
		for (const id of ["alice", "bob"])
			await getDb()
				.insert(tables.user)
				.values({ id, name: id, email: `${id}@example.test`, username: id, displayUsername: id });
	});
	const setProfile = async (data: Record<string, unknown>) => {
		await getDb()
			.insert(tables.careerProfile)
			.values({ userId: "alice", data: careerProfileDataSchema.parse(data) });
	};
	it("deduplicates query preferences and excludes banned accounts", async () => {
		await setProfile({
			targetRoles: ["Software engineer", "software engineer"],
			locations: ["Chicago"],
			maxOfficeDays: 0,
			trackedAtsBoards: [{ provider: "ashby", slug: "sample" }],
		});
		await getDb().update(tables.user).set({ banned: true }).where(eq(tables.user.id, "bob"));
		await getDb()
			.insert(tables.careerProfile)
			.values({ userId: "bob", data: careerProfileDataSchema.parse({ targetRoles: ["Accountant"] }) });
		expect(await sync.deriveDiscoveryQueries()).toEqual({
			queries: [{ query: "software engineer", location: "Chicago", remoteOnly: true }],
			atsBoards: [{ provider: "ashby", slug: "sample" }],
		});
	});
	it("upserts repeated keys and prunes expired jobs with their dismissals", async () => {
		await sync.ingestJobPostingsBatch({ postings: [posting("one")] });
		const [job] = await getDb().select().from(tables.jobPosting);
		if (!job) throw new Error("Fixture job missing.");
		await service.dismiss("alice", job.id);
		await getDb()
			.update(tables.jobPosting)
			.set({ expiresAt: new Date(0) });
		expect(
			await sync.ingestJobPostingsBatch({ postings: [posting("two"), posting("two", { title: "Updated title" })] }),
		).toEqual({ upsertedCount: 1, prunedCount: 1 });
		expect(await getDb().select().from(tables.jobPostingDismissal)).toHaveLength(0);
		expect((await getDb().select().from(tables.jobPosting))[0]?.title).toBe("Updated title");
	});
	it("ranks title matches first and applies saved experience, pay, remote, and literal exclusion filters", async () => {
		await setProfile({
			targetRoles: ["Software engineer"],
			experienceLevels: ["senior"],
			maxOfficeDays: 0,
			minBase: { amount: 50, currency: "USD", period: "hour" },
			excludedKeywords: ["100% travel"],
		});
		await sync.ingestJobPostingsBatch({
			postings: [
				posting("title", { experienceLevel: "senior", salaryMax: 120000, currency: "USD" }),
				posting("description", { title: "Engineer", description: "Software engineer needed.", salaryMax: null }),
				posting("foreign", { salaryMax: 100, currency: "EUR" }),
				posting("low", { salaryMax: 100000, currency: "USD" }),
				posting("junior", { experienceLevel: "entry" }),
				posting("office", { isRemote: false }),
				posting("excluded", { description: "Software engineer, 100% travel" }),
				posting("expired", { expiresAt: new Date(0) }),
			],
		});
		const jobs = await service.recommended("alice", { limit: 20 });
		expect(jobs.map((j) => j.externalKey)).toEqual(["title", "foreign", "description"]);
		expect(jobs[0]?.matches).toContain("Software engineer");
		const override = await service.recommended("alice", { limit: 20, remoteOnly: false, experienceLevel: "entry" });
		expect(override.map((j) => j.externalKey)).toContain("junior");
		expect(override.map((j) => j.externalKey)).toContain("office");
	});
	it("keeps dismissals private and restores them; concurrent tailor calls return one Draft", async () => {
		await sync.ingestJobPostingsBatch({ postings: [posting("one")] });
		const [job] = await getDb().select().from(tables.jobPosting);
		if (!job) throw new Error("Fixture job missing.");
		await Promise.all([service.dismiss("alice", job.id), service.dismiss("alice", job.id)]);
		expect(await service.recommended("alice", { limit: 20 })).toHaveLength(0);
		expect(await service.recommended("bob", { limit: 20 })).toHaveLength(1);
		await service.undismiss("bob", job.id);
		expect(await service.recommended("alice", { limit: 20 })).toHaveLength(0);
		await service.undismiss("alice", job.id);
		expect(await service.recommended("alice", { limit: 20 })).toHaveLength(1);
		const results = await Promise.all([service.tailor("alice", job.id), service.tailor("alice", job.id)]);
		expect(new Set(results.map((r) => r.applicationId)).size).toBe(1);
		expect(results.filter((r) => r.created)).toHaveLength(1);
		const [application] = await getDb().select().from(tables.application);
		expect(application).toMatchObject({ status: "saved", sourceUrl: job.applyUrl, jobDescription: job.description });
		expect(application?.laneId).toBeTruthy();
		expect(await service.recommended("alice", { limit: 20 })).toHaveLength(0);
		expect(await service.recommended("bob", { limit: 20 })).toHaveLength(1);
	});
	it("preserves omitted discovery preferences in legacy full saves", () => {
		const input = careerProfileLegacySaveSchema.parse({ targetRoles: ["Engineer"] });
		expect(input).not.toHaveProperty("excludedKeywords");
		expect(input).not.toHaveProperty("experienceLevels");
		expect(input).not.toHaveProperty("trackedAtsBoards");
	});
	it("confirms a receipt exactly once and checks event ownership", async () => {
		await getDb().insert(tables.mailConnection).values({
			id: "mail",
			userId: "alice",
			provider: "imap",
			emailBlindIndex: "test",
			encryptedEmail: "synthetic",
			encryptedCredentials: "synthetic",
		});
		await getDb().insert(tables.mailSyncEvent).values({
			id: "event",
			userId: "alice",
			mailConnectionId: "mail",
			providerMessageHash: "synthetic",
			classification: "unmatched_receipt",
			requiresConfirmation: true,
			emailReceivedAt: now,
		});
		await expect(
			mail.resolvePendingConfirmation({ userId: "bob", eventId: "event", action: "track" }),
		).rejects.toThrow();
		const results = await Promise.all(
			[1, 2].map(() => mail.resolvePendingConfirmation({ userId: "alice", eventId: "event", action: "track" })),
		);
		expect(new Set(results.map((r) => r.applicationId)).size).toBe(1);
		expect(await getDb().select().from(tables.application)).toHaveLength(1);
		expect(await mail.listPendingConfirmations("alice")).toHaveLength(0);
	});
});
