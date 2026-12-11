import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as tables from "@reactive-resume/db/schema";
import { truncateCascade } from "../../test-database";

const fixture = vi.hoisted(() => ({ db: undefined as ReturnType<typeof drizzle> | undefined }));
vi.mock("@reactive-resume/db/client", () => ({
	get db() {
		return fixture.db;
	},
}));
vi.mock("@reactive-resume/env/server", async (importOriginal) => {
	const original = await importOriginal<typeof import("@reactive-resume/env/server")>();
	return {
		...original,
		env: new Proxy(original.env, {
			get(target, key) {
				if (key === "ENCRYPTION_SECRET") return "0123456789abcdef0123456789abcdef-mail-test-secret";
				if (key === "APP_URL") return "https://applicant.example.test";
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

describe.skipIf(!databaseUrl)("deep email integration & encrypted inbox links with PostgreSQL", () => {
	let pool: Pool;
	let admin: Pool;
	let mailService: typeof import("./service").mailSyncService;
	let ingestDaemonMailEvents: typeof import("./internal-sync").ingestDaemonMailEvents;
	let applicationService: typeof import("../applications/service").applicationService;
	const schema = `mail_sync_${randomUUID().replaceAll("-", "")}`;

	beforeAll(async () => {
		admin = new Pool({ connectionString: databaseUrl });
		await admin.query(`CREATE SCHEMA ${schema}`);
		pool = new Pool({ connectionString: databaseUrl, options: `-c search_path=${schema} -c statement_timeout=10000` });
		fixture.db = drizzle({ client: pool });
		const root = new URL("../../../../../migrations/", import.meta.url);
		for (const dir of (await readdir(root)).filter((name) => /^\d+_/.test(name)).sort()) {
			await pool.query((await readFile(new URL(`${dir}/migration.sql`, root), "utf8")).replaceAll('"public".', ""));
		}
		mailService = (await import("./service")).mailSyncService;
		ingestDaemonMailEvents = (await import("./internal-sync")).ingestDaemonMailEvents;
		applicationService = (await import("../applications/service")).applicationService;
	}, 30_000);

	afterAll(async () => {
		await pool?.end();
		await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
		await admin?.end();
	});

	beforeEach(async () => {
		await truncateCascade(pool, ['"user"']);
		await getDb().insert(tables.user).values({
			id: "alice",
			name: "Alice",
			email: "alice@example.test",
			username: "alice",
			displayUsername: "alice",
			timezone: "America/Chicago",
		});
	});

	it("encrypts inbox deep links, schedules .ics invites into Coming up, and auto-acknowledges inquiries on user action", async () => {
		const conn = await mailService.connectImap({
			userId: "alice",
			email: "alice@fastmail.com",
			host: "imap.fastmail.com",
			username: "alice@fastmail.com",
			password: "app-password-synthetic",
		});

		const stripeAppId = await applicationService.create({
			userId: "alice",
			company: "Stripe",
			role: "Backend Engineer",
			status: "applied",
		});
		const cloudflareAppId = await applicationService.create({
			userId: "alice",
			company: "Cloudflare",
			role: "Systems Engineer",
			status: "applied",
		});

		const futureSlot = new Date(Date.now() + 3 * 86_400_000).toISOString();
		const receivedNow = new Date().toISOString();

		await ingestDaemonMailEvents({
			connectionId: conn.id,
			newSyncCursor: "105",
			events: [
				{
					mailConnectionId: conn.id,
					providerMessageId: "imap-uid-101",
					classification: "application_received",
					detectedCompany: "Linear",
					detectedRole: "Product Engineer",
					senderDomain: "ashbyhq.com",
					summary: "Application received by Linear",
					confidence: 95,
					receivedAtIso: receivedNow,
					inboxUrl: "https://app.fastmail.com/mail/search:msgid%3Alinear-101%40ashbyhq.com",
					rfcMessageId: "linear-101@ashbyhq.com",
				},
				{
					mailConnectionId: conn.id,
					providerMessageId: "imap-uid-102",
					classification: "coding_challenge",
					detectedCompany: "Stripe",
					detectedRole: "Backend Engineer",
					senderDomain: "hackerrank.com",
					summary: "Complete coding challenge",
					confidence: 96,
					receivedAtIso: receivedNow,
					inboxUrl: "https://app.fastmail.com/mail/search:msgid%3Astripe-102%40hackerrank.com",
					rfcMessageId: "stripe-102@hackerrank.com",
				},
				{
					mailConnectionId: conn.id,
					providerMessageId: "imap-uid-103",
					classification: "interview_invite",
					detectedCompany: "Cloudflare",
					detectedRole: "Systems Engineer",
					senderDomain: "cloudflare.com",
					summary: "Technical round with Systems team",
					confidence: 98,
					receivedAtIso: receivedNow,
					inboxUrl: "https://app.fastmail.com/mail/search:msgid%3Acf-103%40cloudflare.com",
					rfcMessageId: "cf-103@cloudflare.com",
					scheduledAtIso: futureSlot,
					durationMinutes: 45,
				},
				{
					mailConnectionId: conn.id,
					providerMessageId: "imap-uid-104",
					classification: "interview_invite",
					detectedCompany: "Oxide Computer",
					detectedRole: "Kernel Engineer",
					senderDomain: "oxide.computer",
					summary: "Intro chat",
					confidence: 94,
					receivedAtIso: receivedNow,
					inboxUrl: "https://app.fastmail.com/mail/search:msgid%3Aoxide-104%40oxide.computer",
					rfcMessageId: "oxide-104@oxide.computer",
					scheduledAtIso: futureSlot,
					durationMinutes: 30,
				},
			],
		});

		// Verify ciphertext at rest in DB (no plaintext URL stored in encrypted_inbox_ref)
		const rawRows = await getDb().select().from(tables.mailSyncEvent).where(eq(tables.mailSyncEvent.userId, "alice"));
		expect(rawRows).toHaveLength(4);
		for (const row of rawRows) {
			expect(row.encryptedInboxRef).toMatch(/^enc:v1:/);
			expect(row.encryptedInboxRef).not.toContain("fastmail.com");
		}

		// 1. Unmatched receipt exposes decrypted inboxUrl in pendingConfirmations and records mailEventId when tracked
		const pending = await mailService.listPendingConfirmations("alice");
		expect(pending).toHaveLength(1);
		expect(pending[0]).toMatchObject({
			detectedCompany: "Linear",
			inboxUrl: "https://app.fastmail.com/mail/search:msgid%3Alinear-101%40ashbyhq.com",
			messageId: "linear-101@ashbyhq.com",
			provider: "imap",
		});

		const firstPending = pending[0];
		if (!firstPending) throw new Error("Expected pending confirmation");
		const tracked = await mailService.resolvePendingConfirmation({
			userId: "alice",
			eventId: firstPending.id,
			action: "track",
		});
		expect(tracked.action).toBe("tracked");
		if (!tracked.applicationId) throw new Error("Expected tracked applicationId");
		const linearEvents = await mailService.applicationEvents({
			userId: "alice",
			applicationId: tracked.applicationId,
		});
		expect(linearEvents[0]?.inboxUrl).toBe("https://app.fastmail.com/mail/search:msgid%3Alinear-101%40ashbyhq.com");

		// 2. Matched .ics invite (Cloudflare) created an interview round on application.activity and skipped Needs you
		const updatedCloudflare = await applicationService.getById({ userId: "alice", id: cloudflareAppId });
		const cfInterviews = updatedCloudflare.activity.filter((entry) => entry.type === "interview");
		expect(cfInterviews).toHaveLength(1);
		expect(cfInterviews[0]?.durationMinutes).toBe(45);
		expect(cfInterviews[0]?.mailEventId).toBeTruthy();

		// Unmatched .ics invite (Oxide) surfaces in upcomingEvents (`Coming up`), while Cloudflare isn't duplicated there
		const upcoming = await mailService.upcomingEvents("alice");
		expect(upcoming.map((item) => item.detectedCompany)).toEqual(["Oxide Computer"]);
		expect(upcoming[0]?.inboxUrl).toBe("https://app.fastmail.com/mail/search:msgid%3Aoxide-104%40oxide.computer");

		// 3. Unscheduled coding challenge (Stripe) surfaces in recentInquiries (`Needs you`), supports Done + Undo,
		// and automatically clears when the user logs a follow-up!
		const inquiries = await mailService.recentInquiries("alice");
		expect(inquiries.map((item) => item.detectedCompany)).toEqual(["Stripe"]);
		expect(inquiries[0]?.inboxUrl).toBe("https://app.fastmail.com/mail/search:msgid%3Astripe-102%40hackerrank.com");

		// Explicit Done + Undo
		const stripeInquiry = inquiries[0];
		if (!stripeInquiry) throw new Error("Expected Stripe inquiry");
		await mailService.setEventHandled({ userId: "alice", eventId: stripeInquiry.id, handled: true });
		expect((await mailService.recentInquiries("alice")).map((item) => item.detectedCompany)).toEqual([]);

		await mailService.setEventHandled({ userId: "alice", eventId: stripeInquiry.id, handled: false });
		expect((await mailService.recentInquiries("alice")).map((item) => item.detectedCompany)).toEqual(["Stripe"]);

		// Automatic acknowledgement on logging a follow-up
		await applicationService.logFollowUp({ userId: "alice", id: stripeAppId });
		expect((await mailService.recentInquiries("alice")).map((item) => item.detectedCompany)).toEqual([]);
	});
});
