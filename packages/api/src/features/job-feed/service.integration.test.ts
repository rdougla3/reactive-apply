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

const fixture = vi.hoisted(() => ({
	enabled: false,
	searxng: undefined as string | undefined,
	db: undefined as ReturnType<typeof drizzle> | undefined,
	pool: undefined as Pool | undefined,
}));
vi.mock("@reactive-resume/db/client", () => ({
	get db() {
		return fixture.db;
	},
	getPool() {
		return fixture.pool;
	},
}));
vi.mock("@reactive-resume/env/server", async (importOriginal) => {
	const original = await importOriginal<typeof import("@reactive-resume/env/server")>();
	return {
		...original,
		env: new Proxy(original.env, {
			get(target, key) {
				if (key === "DISCOVERY_ENABLED") return fixture.enabled;
				if (key === "WEB_SEARCH_SEARXNG_URL") return fixture.searxng ?? Reflect.get(target, key);
				return Reflect.get(target, key);
			},
		}),
	};
});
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
		fixture.pool = pool;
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
		fixture.enabled = false;
		fixture.searxng = undefined;
		await getDb().delete(tables.discoveryCache);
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
	it("upserts repeated keys and preserves expired identities with dismissals", async () => {
		await sync.ingestJobPostingsBatch({ postings: [posting("one")] });
		const [job] = await getDb().select().from(tables.jobPosting);
		if (!job) throw new Error("Fixture job missing.");
		await service.dismiss("alice", job.id);
		await getDb()
			.update(tables.jobPosting)
			.set({ expiresAt: new Date(0) });
		expect(
			await sync.ingestJobPostingsBatch({ postings: [posting("two"), posting("two", { title: "Updated title" })] }),
		).toEqual({ upsertedCount: 1, prunedCount: 0 });
		expect(await getDb().select().from(tables.jobPostingDismissal)).toHaveLength(1);
		expect(
			(await getDb().select().from(tables.jobPosting).where(eq(tables.jobPosting.externalKey, "two")))[0]?.title,
		).toBe("Updated title");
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
	it("creates a single tailored resume copy with Link Hub tracking in basics on Tailor & draft", async () => {
		const { resumeService } = await import("../resume/service");
		const { defaultResumeData } = await import("@reactive-resume/schema/resume/default");
		const baseId = await resumeService.create({
			userId: "alice",
			name: "Alice Master",
			tags: ["systems"],
			data: defaultResumeData,
		});
		await setProfile({ defaultResumeId: baseId });
		await getDb().insert(tables.linkHub).values({
			userId: "alice",
			handle: "alice-dev",
			displayName: "Alice",
			enabled: true,
			headerMode: "alongside",
			linkLabel: "Alice Portfolio",
		});
		await sync.ingestJobPostingsBatch({ postings: [posting("databricks-role", { company: "Databricks" })] });
		const [job] = await getDb().select().from(tables.jobPosting);
		if (!job) throw new Error("Fixture job missing.");

		const results = await Promise.all([
			service.tailor("alice", job.id),
			service.tailor("alice", job.id),
			service.tailor("alice", job.id),
		]);
		expect(new Set(results.map((r) => r.applicationId)).size).toBe(1);
		const applicationId = results[0]?.applicationId ?? "";

		const [application] = await getDb()
			.select()
			.from(tables.application)
			.where(eq(tables.application.id, applicationId));
		expect(application?.resumeId).toBeTruthy();
		expect(application?.resumeId).not.toBe(baseId);

		const allResumes = await getDb().select().from(tables.resume).where(eq(tables.resume.userId, "alice"));
		expect(allResumes).toHaveLength(2);

		const copy = await resumeService.getById({ id: application?.resumeId ?? "", userId: "alice" });
		expect(copy.name).toBe("Alice Master · Databricks");
		expect(copy.applicationId).toBe(applicationId);

		const [ref] = await getDb()
			.select()
			.from(tables.applicationRef)
			.where(eq(tables.applicationRef.applicationId, applicationId));
		expect(ref?.token).toBeTruthy();
		expect(copy.data.basics.website.url).toContain(`/u/alice-dev/${ref?.token}`);
		expect(copy.data.basics.website.label).toBe("Alice Portfolio");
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
	it("shares one durable provider request across concurrent cache misses", async () => {
		const { cachedRequest } = await import("../web-access/shared");
		let calls = 0;
		const values = await Promise.all(
			Array.from({ length: 12 }, () =>
				cachedRequest(["test", "shared"], null, AbortSignal.timeout(5000), async () => {
					calls++;
					await new Promise((resolve) => setTimeout(resolve, 30));
					return [{ url: "https://example.test/jobs/one" }];
				}),
			),
		);
		expect(calls).toBe(1);
		expect(values.every((value) => value[0]?.url === "https://example.test/jobs/one")).toBe(true);
	});

	it("atomically reserves a global Exa budget under concurrent requests", async () => {
		const { reserveExa } = await import("../web-access/shared");
		await getDb().delete(tables.discoveryBudget);
		const outcomes = await Promise.allSettled(Array.from({ length: 80 }, () => reserveExa(4000)));
		expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(62);
		const rows = await getDb().select().from(tables.discoveryBudget);
		expect(rows.every((row) => row.spent === 248000)).toBe(true);
		// Exhaustion survives another invocation; it is not an instance-local counter.
		await expect(reserveExa(4000)).rejects.toMatchObject({ reason: "quota" });
	});

	it("keeps legacy private discoveries account scoped in the combined feed", async () => {
		await getDb().insert(tables.careerOpportunity).values({
			userId: "alice",
			url: "https://example.test/private/one",
			role: "Private engineer",
			company: "Sample",
			snippet: "Private search result",
		});
		expect((await service.recommended("alice", { limit: 20 })).map((row) => row.title)).toContain("Private engineer");
		expect(await service.recommended("bob", { limit: 20 })).toHaveLength(0);
		const [row] = await getDb().select().from(tables.careerOpportunity);
		if (!row) throw new Error("Missing opportunity");
		await getDb()
			.update(tables.careerOpportunity)
			.set({ dismissedAt: new Date() })
			.where(eq(tables.careerOpportunity.id, row.id));
		expect(await service.recommended("alice", { limit: 20 })).toHaveLength(0);
	});

	it("reconciles old private dismissals and restores both API entry points", async () => {
		await sync.ingestJobPostingsBatch({
			postings: [
				posting("legacy"),
				posting("gh-batch", {
					source: "greenhouse",
					applyUrl: "https://boards.greenhouse.io/acme/jobs/777111222",
				}),
			],
		});
		const publicJobs = await getDb().select().from(tables.jobPosting);
		const publicJob = publicJobs.find((row) => row.externalKey === "legacy");
		const ghJob = publicJobs.find((row) => row.externalKey === "gh-batch");
		if (!publicJob || !ghJob) throw new Error("Missing fixture");
		const preservedUpdatedAt = new Date("2026-10-01T12:00:00Z");
		const [privateJob] = await getDb()
			.insert(tables.careerOpportunity)
			.values([
				{
					userId: "alice",
					url: publicJob.applyUrl,
					role: publicJob.title,
					snippet: "Public fixture",
					dismissedAt: new Date(),
					updatedAt: preservedUpdatedAt,
				},
				{
					userId: "alice",
					url: "https://acme.example/careers/open?gh_jid=777111222",
					role: ghJob.title,
					snippet: "Employer alias fixture",
					updatedAt: preservedUpdatedAt,
				},
				{
					userId: "alice",
					url: "https://unmatched.example/careers/private-only",
					role: "Unmatched role",
					snippet: "Stays private",
					updatedAt: preservedUpdatedAt,
				},
			])
			.returning();
		const visible = await service.recommended("alice", { limit: 20 });
		expect(visible.map((row) => row.id)).toContain(ghJob.id);
		expect(visible.map((row) => row.id)).not.toContain(publicJob.id);
		expect(await getDb().select().from(tables.jobPostingDismissal)).toHaveLength(1);
		const reconciledRows = await getDb().select().from(tables.careerOpportunity);
		expect(reconciledRows.find((row) => row.id === privateJob?.id)?.jobPostingId).toBe(publicJob.id);
		expect(reconciledRows.find((row) => row.id === privateJob?.id)?.updatedAt.toISOString()).toBe(
			preservedUpdatedAt.toISOString(),
		);
		expect(reconciledRows.find((row) => row.url.includes("gh_jid=777111222"))?.jobPostingId).toBe(ghJob.id);
		expect(reconciledRows.find((row) => row.url.includes("unmatched.example"))?.jobPostingId).toBeNull();
		await service.undismiss("alice", `career:${privateJob?.id}`);
		expect((await service.recommended("alice", { limit: 20 })).map((row) => row.id)).toContain(publicJob.id);
		expect(await getDb().select().from(tables.jobPostingDismissal)).toHaveLength(0);
	});
	it("coalesces ATS URL aliases and prevents a manual/save race", async () => {
		const id = "12345678-1234-1234-1234-123456789abc";
		await Promise.all([
			sync.ingestJobPostingsBatch({
				postings: [posting("ats-a", { source: "lever", applyUrl: `https://jobs.lever.co/sample/${id}` })],
			}),
			sync.ingestJobPostingsBatch({
				postings: [posting("ats-b", { source: "web", applyUrl: `https://jobs.lever.co/sample/${id}/apply` })],
			}),
		]);
		const rows = await getDb().select().from(tables.jobPosting);
		expect(rows).toHaveLength(1);
		const [app] = await getDb()
			.insert(tables.application)
			.values({
				userId: "alice",
				company: "Keep notes",
				role: "Original",
				sourceUrl: `https://jobs.lever.co/sample/${id}/apply`,
			})
			.returning();
		const saved = await service.tailor("alice", rows[0]?.id ?? "missing");
		expect(saved).toEqual({ applicationId: app?.id, created: false });
		expect((await getDb().select().from(tables.application))[0]?.company).toBe("Keep notes");
	});
	it("keeps shared work when its first waiter cancels", async () => {
		const { cachedRequest } = await import("../web-access/shared");
		const controller = new AbortController();
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let started!: () => void;
		const entered = new Promise<void>((resolve) => {
			started = resolve;
		});
		const loader = vi.fn(async (signal: AbortSignal) => {
			started();
			await gate;
			signal.throwIfAborted();
			return ["shared"];
		});
		const parts = ["cancel-fixture", randomUUID()];
		const first = cachedRequest(parts, null, controller.signal, loader);
		const firstFailure = first.catch(() => "cancelled");
		await entered;
		const second = cachedRequest(parts, null, AbortSignal.timeout(5000), loader);
		controller.abort();
		release();
		expect(await second).toEqual(["shared"]);
		expect(await firstFailure).toBe("cancelled");
		expect(loader).toHaveBeenCalledTimes(1);
		const rows = await getDb().select().from(tables.discoveryCache);
		expect(rows.some((row) => JSON.stringify(row.value) === '["shared"]')).toBe(true);
	});
	it("marks public jobs seen privately without notifying or leaking review state", async () => {
		await sync.ingestJobPostingsBatch({ postings: [posting("seen")] });
		const [row] = await getDb().select().from(tables.jobPosting);
		await service.markSeen("alice", [row?.id ?? "missing"]);
		expect((await service.recommended("alice", { limit: 20 }))[0]?.unseen).toBe(false);
		expect((await service.recommended("bob", { limit: 20 }))[0]?.unseen).toBe(true);
		expect(await getDb().select().from(tables.careerNotification)).toHaveLength(0);
	});

	it("fences source collectors, recovers abandoned leases, and closes only after two distinct complete scans", async () => {
		fixture.enabled = true;
		const crashed = await sync.claimSourceRun();
		if (!("runLease" in crashed) || !crashed.runLease) throw new Error("Missing initial lease");
		expect(await sync.claimSourceRun()).toEqual({ skip: true });
		// Simulate 30-minute lease expiry after an unfinished daemon run: recovery must not wait 4 hours.
		await getDb()
			.update(tables.discoveryCache)
			.set({ leaseUntil: new Date(0) })
			.where(eq(tables.discoveryCache.key, "ats-source-run-v1"));
		const first = await sync.claimSourceRun();
		if (!("runLease" in first) || !first.runLease) throw new Error("Missing recovered source lease");
		expect(first.runLease).not.toBe(crashed.runLease);
		await sync.ingestJobPostingsBatch({ runLease: first.runLease, postings: [posting("greenhouse:sample:one")] });
		await expect(sync.ingestJobPostingsBatch({ postings: [] })).rejects.toThrow("lease");
		const complete = { prefix: "greenhouse:sample:", complete: true, keys: [] };
		await sync.ingestJobPostingsBatch({ runLease: first.runLease, postings: [], scan: complete });
		await sync.ingestJobPostingsBatch({ runLease: first.runLease, postings: [], scan: complete });
		expect((await getDb().select().from(tables.jobPosting))[0]).toMatchObject({
			availability: "open",
			missingScans: 1,
		});
		await sync.ingestJobPostingsBatch({ runLease: first.runLease, postings: [], completeRun: true });
		// Completed run holds the 4-hour cadence across restarts even after lease is cleared.
		expect(await sync.claimSourceRun()).toEqual({ skip: true });
		await getDb()
			.update(tables.discoveryCache)
			.set({ freshUntil: new Date(0) })
			.where(eq(tables.discoveryCache.key, "ats-source-run-v1"));
		const second = await sync.claimSourceRun();
		if (!("runLease" in second) || !second.runLease) throw new Error("Missing second lease");
		await expect(sync.ingestJobPostingsBatch({ runLease: first.runLease, postings: [] })).rejects.toThrow("lease");
		await sync.ingestJobPostingsBatch({
			runLease: second.runLease,
			postings: [],
			scan: { ...complete, complete: false },
		});
		expect((await getDb().select().from(tables.jobPosting))[0]?.availability).toBe("open");
		await sync.ingestJobPostingsBatch({ runLease: second.runLease, postings: [], scan: complete });
		expect((await getDb().select().from(tables.jobPosting))[0]?.availability).toBe("closed");
	});
	it("returns stale cached items during failure backoff and deduplicates employer gh_jid URLs", async () => {
		const { cachedRequest } = await import("../web-access/shared");
		const parts = ["stale-backoff", randomUUID()];
		await cachedRequest(parts, null, AbortSignal.timeout(5000), async () => ["cached-role"], 1000, 60_000);
		await getDb()
			.update(tables.discoveryCache)
			.set({ freshUntil: new Date(0) });
		expect(
			await cachedRequest(parts, null, AbortSignal.timeout(5000), async () => {
				throw new Error("upstream down");
			}),
		).toEqual(["cached-role"]);
		// Subsequent callers within the 60-second failure backoff also receive the stale snapshot.
		expect(
			await cachedRequest(parts, null, AbortSignal.timeout(5000), async () => {
				throw new Error("still down");
			}),
		).toEqual(["cached-role"]);

		await sync.ingestJobPostingsBatch({
			postings: [
				posting("gh-board", {
					source: "greenhouse",
					applyUrl: "https://boards.greenhouse.io/acme/jobs/5839201003",
				}),
				posting("gh-employer", {
					source: "web",
					applyUrl: "https://acme.example/careers/role?gh_jid=5839201003",
				}),
			],
		});
		expect(await getDb().select().from(tables.jobPosting)).toHaveLength(1);

		const [privateOpp] = await getDb()
			.insert(tables.careerOpportunity)
			.values({
				userId: "alice",
				url: "https://private.example/jobs/legacy-1",
				role: "Legacy engineer",
				company: "Private Co",
				snippet: "Legacy snippet",
			})
			.returning();
		const firstSave = await service.tailor("alice", `career:${privateOpp?.id}`);
		const secondSave = await service.tailor("alice", `career:${privateOpp?.id}`);
		expect(firstSave.created).toBe(true);
		expect(secondSave).toEqual({ applicationId: firstSave.applicationId, created: false });
	});
	it("upgrades populated legacy discovery without publishing private descriptions or dropping dismissals", async () => {
		const migrationSchema = `upgrade_${randomUUID().replaceAll("-", "")}`;
		await admin.query(`CREATE SCHEMA ${migrationSchema}`);
		const legacy = new Pool({ connectionString: databaseUrl, options: `-c search_path=${migrationSchema}` });
		try {
			const root = new URL("../../../../../migrations/", import.meta.url);
			const directories = (await readdir(root)).filter((name) => /^\d+_/.test(name)).sort();
			const upgradeIndex = directories.indexOf("20261210224059_lovely_stark_industries");
			if (upgradeIndex < 0) throw new Error("Migration fixture missing");
			for (const directory of directories.slice(0, upgradeIndex))
				await legacy.query(
					(await readFile(new URL(`${directory}/migration.sql`, root), "utf8")).replaceAll('"public".', ""),
				);
			await legacy.query(
				`insert into "user" (id, name, email, username, display_username) values ('legacy', 'Legacy', 'legacy@example.test', 'legacy', 'legacy')`,
			);
			await legacy.query(
				`insert into job_posting (id, external_key, source, company, title, location, apply_url, description, posted_at, ingested_at, expires_at) values ('public', 'legacy-job', 'greenhouse', 'Public company', 'Engineer', '', 'https://example.test/public', 'Public description', now(), '2026-11-01', now() + interval '45 days')`,
			);
			await legacy.query(
				`insert into career_opportunity (id, user_id, url, snippet, description, dismissed_at) values ('private', 'legacy', 'https://example.test/public', 'Private snippet', 'Private historical text', now())`,
			);
			await legacy.query(`insert into job_posting_dismissal (user_id, job_posting_id) values ('legacy', 'public')`);
			for (const directory of directories.slice(upgradeIndex))
				await legacy.query(
					(await readFile(new URL(`${directory}/migration.sql`, root), "utf8")).replaceAll('"public".', ""),
				);
			expect(
				(await legacy.query(`select description, first_seen_at, publication_known from job_posting`)).rows[0],
			).toMatchObject({
				description: "Public description",
				first_seen_at: new Date("2026-11-01T00:00:00Z"),
				publication_known: false,
			});
			expect((await legacy.query(`select description, job_posting_id from career_opportunity`)).rows[0]).toEqual({
				description: "Private historical text",
				job_posting_id: null,
			});
			expect((await legacy.query(`select * from job_posting_dismissal`)).rows).toHaveLength(1);
		} finally {
			await legacy.end();
			await admin.query(`DROP SCHEMA ${migrationSchema} CASCADE`);
		}
	});

	it("advances bounded web rechecks past jobs whose availability remains unknown", async () => {
		fixture.enabled = false;
		await sync.ingestJobPostingsBatch({ postings: ["a", "b", "c", "d"].map((key) => posting(key, { source: "web" })) });
		const rows = await getDb().select().from(tables.jobPosting);
		await getDb()
			.update(tables.jobPosting)
			.set({ lastCheckedAt: new Date(0) });
		await getDb()
			.insert(tables.careerOpportunity)
			.values(
				rows.map((row) => ({ userId: "alice", jobPostingId: row.id, url: row.applyUrl, snippet: "A public job" })),
			);
		await getDb()
			.insert(tables.careerSchedule)
			.values({
				userId: "alice",
				kind: "discovery",
				enabled: true,
				discoveryPolicy: "searxng-exa-v1",
				nextRunAt: new Date(Date.now() + 86_400_000),
			});
		fixture.enabled = true;
		const discovery = await import("./discovery");
		const check = vi
			.spyOn(discovery, "discoveryPosting")
			.mockResolvedValue({ posting: null, availability: "unknown", checkedAt: null });
		try {
			const { maintainDiscovery } = await import("./maintenance");
			await maintainDiscovery();
			expect(check).toHaveBeenCalledTimes(2);
			await maintainDiscovery();
			expect(check).toHaveBeenCalledTimes(4);
			expect(new Set(check.mock.calls.map((call) => call[1])).size).toBe(4);
			expect((await getDb().select().from(tables.jobPosting)).every((row) => row.availability === "unknown")).toBe(
				true,
			);
		} finally {
			check.mockRestore();
		}
	});

	it("excludes postings matching an already-tracked application by normalized company and role even without sourceUrl", async () => {
		await sync.ingestJobPostingsBatch({
			postings: [
				{
					...posting("dedup-company-role"),
					company: "Acme Corp",
					title: "Senior Platform Engineer",
				},
			],
		});
		expect((await service.recommended("alice", { limit: 20 })).map((row) => row.company)).toContain("Acme Corp");
		await getDb().insert(tables.application).values({
			userId: "alice",
			company: "  acme   corp ",
			role: "senior platform engineer",
			status: "interview",
			sourceUrl: null,
		});
		expect(await service.recommended("alice", { limit: 20 })).toHaveLength(0);
		// Other users still see the public posting.
		expect(await service.recommended("bob", { limit: 20 })).toHaveLength(1);
	});

	it("shares the ranked SWR cache across Today and Roles limits, overlays seen/dismissed live, and serves stale during refresh", async () => {
		await setProfile({
			targetRoles: ["Platform Engineer"],
			maxOfficeDays: 0,
		});
		await sync.ingestJobPostingsBatch({
			postings: [
				posting("swr-1", { title: "Senior Platform Engineer", company: "Alpha" }),
				posting("swr-2", { title: "Platform Engineer", company: "Beta" }),
			],
		});

		const todaySlice = await service.recommended("alice", { limit: 1 });
		expect(todaySlice).toHaveLength(1);
		expect(todaySlice[0]?.unseen).toBe(true);

		// Roles (limit: 30) reuses the exact same ranked cache row populated by Today (limit: 1).
		const rankedRowsBefore = (await getDb().select().from(tables.discoveryCache)).filter((row) =>
			row.key.startsWith("job-feed-ranked-v2:"),
		);
		expect(rankedRowsBefore).toHaveLength(1);

		const rolesSlice = await service.recommended("alice", { limit: 30 });
		expect(rolesSlice).toHaveLength(2);
		const rankedRowsAfter = (await getDb().select().from(tables.discoveryCache)).filter((row) =>
			row.key.startsWith("job-feed-ranked-v2:"),
		);
		expect(rankedRowsAfter).toHaveLength(1);

		// markSeen and dismiss apply immediately via live overlay without invalidating the ranked cache row.
		const firstId = rolesSlice[0]?.id ?? "";
		const secondId = rolesSlice[1]?.id ?? "";
		await service.markSeen("alice", [firstId]);
		const afterSeen = await service.recommended("alice", { limit: 30 });
		expect(afterSeen.find((item) => item.id === firstId)?.unseen).toBe(false);

		await service.dismiss("alice", secondId);
		const afterDismiss = await service.recommended("alice", { limit: 30 });
		expect(afterDismiss.map((item) => item.id)).toEqual([firstId]);

		// Expire freshUntil while keeping staleUntil valid: stale items return immediately and background SWR refreshes freshUntil.
		const cacheKey = rankedRowsAfter[0]?.key ?? "";
		await getDb()
			.update(tables.discoveryCache)
			.set({ freshUntil: new Date(0), staleUntil: new Date(Date.now() + 3_600_000) })
			.where(eq(tables.discoveryCache.key, cacheKey));
		const staleServed = await service.recommended("alice", { limit: 30 });
		expect(staleServed.map((item) => item.id)).toEqual([firstId]);
	});

	it("collects managed web postings directly from Career preferences without requiring an alert schedule", async () => {
		await getDb()
			.insert(tables.careerProfile)
			.values({
				userId: "alice",
				data: careerProfileDataSchema.parse({
					targetRoles: ["Distributed Systems Engineer"],
					locations: ["Remote"],
					maxOfficeDays: 0,
				}),
			})
			.onConflictDoUpdate({
				target: tables.careerProfile.userId,
				set: {
					data: careerProfileDataSchema.parse({
						targetRoles: ["Distributed Systems Engineer"],
						locations: ["Remote"],
						maxOfficeDays: 0,
					}),
				},
			});
		fixture.enabled = true;
		fixture.searxng = "http://searxng.internal:8080";
		const discovery = await import("./discovery");
		const collect = vi.spyOn(discovery, "collectProfileDiscovery").mockImplementation(async (userId) => {
			await sync.ingestDiscoveredPosting(
				"https://jobs.example.test/distributed-systems-engineer",
				"Distributed Systems Engineer",
				{
					text: "Design distributed consensus services. Remote role.",
					company: "Northwind Cloud",
					page: {
						role: "Distributed Systems Engineer",
						company: "Northwind Cloud",
						location: "Remote",
						description: "Design distributed consensus services. Remote role.",
						language: "en",
						closesAt: "",
						publishedAt: new Date().toISOString(),
					},
				},
				new Date().toISOString(),
				"searxng",
			);
			await getDb()
				.insert(tables.discoveryCache)
				.values({
					key: `discovery-profile-collect:${userId}`,
					userId,
					value: { ingested: 1 },
					freshUntil: new Date(Date.now() + 3_600_000),
					staleUntil: new Date(Date.now() + 86_400_000),
				});
			return { status: "ready" as const, ingested: 1 };
		});
		try {
			const { maintainDiscovery } = await import("./maintenance");
			await maintainDiscovery();
			expect(collect).toHaveBeenCalledWith("alice", expect.any(AbortSignal));
			expect((await service.recommended("alice", { limit: 10 })).map((row) => row.company)).toContain(
				"Northwind Cloud",
			);
		} finally {
			collect.mockRestore();
			fixture.enabled = false;
			fixture.searxng = undefined;
		}
	});
});
