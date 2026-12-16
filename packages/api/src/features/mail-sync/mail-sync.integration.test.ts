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
				if (key === "GOOGLE_CLIENT_ID") return "google-client-id.test";
				if (key === "GOOGLE_CLIENT_SECRET") return "google-client-secret.test";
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
	let reportService: typeof import("./reports").mailClassificationReportService;
	let mailRouter: typeof import("./router").mailSyncRouter;
	let syncAdminEmails: typeof import("@reactive-resume/auth/admin-emails").syncAdminEmails;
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
		reportService = (await import("./reports")).mailClassificationReportService;
		mailRouter = (await import("./router")).mailSyncRouter;
		syncAdminEmails = (await import("@reactive-resume/auth/admin-emails")).syncAdminEmails;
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

	it("enforces adminProcedure, promotes only verified ADMIN_EMAILS, and encrypts Gmail diagnostic snapshots on flag", async () => {
		const { call } = await import("@orpc/server");
		const { encryptField, encryptJsonField, computeEmailBlindIndex } =
			await import("@reactive-resume/utils/field-crypto");

		await getDb()
			.insert(tables.user)
			.values([
				{
					id: "unverified-spoof",
					name: "Spoof",
					email: "ops@example.test",
					emailVerified: false,
					username: "spoof",
					displayUsername: "spoof",
					timezone: "UTC",
				},
				{
					id: "verified-admin",
					name: "Admin",
					email: "admin@example.test",
					emailVerified: true,
					username: "admin",
					displayUsername: "admin",
					timezone: "UTC",
				},
			]);

		const promoted = await syncAdminEmails(["ops@example.test", "admin@example.test"]);
		expect(promoted).toBe(1);

		const [spoofRow] = await getDb().select().from(tables.user).where(eq(tables.user.id, "unverified-spoof"));
		const [adminRow] = await getDb().select().from(tables.user).where(eq(tables.user.id, "verified-admin"));
		const [aliceRow] = await getDb().select().from(tables.user).where(eq(tables.user.id, "alice"));
		expect(spoofRow?.role).toBe("user");
		expect(adminRow?.role).toBe("admin");
		if (!aliceRow || !adminRow) throw new Error("Expected seeded users");

		// Non-admin user is rejected by adminProcedure with FORBIDDEN
		await expect(
			call(
				mailRouter.listMisclassificationReports,
				{ status: "open" },
				{
					context: {
						locale: "en-US",
						reqHeaders: new Headers(),
						authentication: { user: aliceRow, method: "session", permissions: ["read", "write", "delete"] },
					},
				},
			),
		).rejects.toMatchObject({ code: "FORBIDDEN" });

		// Seed a Gmail connection + classified mail event with classifierTrace for verified-admin
		const secret = "0123456789abcdef0123456789abcdef-mail-test-secret";
		const connAad = "mail_connection:verified-admin";
		const [gmailConn] = await getDb()
			.insert(tables.mailConnection)
			.values({
				userId: "verified-admin",
				provider: "gmail",
				emailBlindIndex: await computeEmailBlindIndex("admin@gmail.test", secret),
				encryptedEmail: await encryptField("admin@gmail.test", secret, connAad),
				encryptedCredentials: await encryptJsonField({ refreshToken: "refresh-tok-synthetic" }, secret, connAad),
				status: "active",
			})
			.returning({ id: tables.mailConnection.id });
		if (!gmailConn) throw new Error("Expected Gmail connection");

		const receivedNow = new Date().toISOString();
		await ingestDaemonMailEvents({
			connectionId: gmailConn.id,
			events: [
				{
					mailConnectionId: gmailConn.id,
					providerMessageId: "gmail-msg-901",
					classification: "application_received",
					detectedCompany: "Substack Digest",
					detectedRole: "Weekly Newsletter",
					senderDomain: "substack.com",
					classifierStage: "heuristic",
					classifierRuleId: "subject_thanks_for_applying",
					summary: "False positive newsletter",
					confidence: 62,
					receivedAtIso: receivedNow,
					inboxUrl: "https://mail.google.com/mail/?authuser=admin%40gmail.test#all/18f123456789abcd",
					rfcMessageId: "digest-901@substack.com",
				},
			],
		});

		const pendingBefore = await mailService.listPendingConfirmations("verified-admin");
		expect(pendingBefore).toHaveLength(1);
		const targetEvent = pendingBefore[0];
		if (!targetEvent) throw new Error("Expected unmatched receipt event");

		const mockFetch: typeof fetch = vi.fn(async (input) => {
			const url = String(input);
			if (url.includes("oauth2.googleapis.com/token")) {
				return new Response(JSON.stringify({ access_token: "gmail-access-synthetic" }), { status: 200 });
			}
			if (url.includes("/users/me/messages?")) {
				return new Response(JSON.stringify({ messages: [{ id: "18f123456789abcd" }] }), { status: 200 });
			}
			if (url.includes("/users/me/messages/18f123456789abcd")) {
				return new Response(
					JSON.stringify({
						snippet: "Top engineering articles this week — thank you for subscribing to our digest.",
						payload: {
							headers: [
								{ name: "From", value: "Engineering Weekly <digest@substack.com>" },
								{ name: "Subject", value: "Weekly Engineering Digest #42" },
								{ name: "List-Id", value: "<engineering.substack.com>" },
							],
						},
					}),
					{ status: 200 },
				);
			}
			return new Response("Not Found", { status: 404 });
		}) as unknown as typeof fetch;

		const created = await reportService.reportMisclassification({
			userId: "verified-admin",
			eventId: targetEvent.id,
			reason: "false_positive",
			expectedClassification: "ignore",
			note: "Newsletter matched thank-you heuristic; add List-Id negative filter.",
			dismissEvent: true,
			fetchImpl: mockFetch,
		});
		expect(created.diagnosticCaptured).toBe(true);
		expect(created.dismissed).toBe(true);

		// Dismissing while flagging cleared it from Today pending confirmations immediately
		expect(await mailService.listPendingConfirmations("verified-admin")).toHaveLength(0);

		// Verify encryptedDiagnosticSnapshot is AES-256-GCM ciphertext at rest with zero plaintext header/snippet leakage
		const [rawReport] = await getDb()
			.select()
			.from(tables.mailClassificationReport)
			.where(eq(tables.mailClassificationReport.id, created.id));
		expect(rawReport?.encryptedDiagnosticSnapshot).toMatch(/^enc:v1:/);
		expect(rawReport?.encryptedDiagnosticSnapshot).not.toContain("Weekly Engineering Digest");
		expect(rawReport?.encryptedDiagnosticSnapshot).not.toContain("substack.com");

		// Admin router returns decrypted diagnostic preview + classifierTrace for holistic review
		const openReports = await call(
			mailRouter.listMisclassificationReports,
			{ status: "open" },
			{
				context: {
					locale: "en-US",
					reqHeaders: new Headers(),
					authentication: { user: adminRow, method: "session", permissions: ["read", "write", "delete"] },
				},
			},
		);
		expect(openReports).toHaveLength(1);
		expect(openReports[0]).toMatchObject({
			id: created.id,
			reason: "false_positive",
			expectedClassification: "ignore",
			note: "Newsletter matched thank-you heuristic; add List-Id negative filter.",
			eventSnapshot: {
				classification: "unmatched_receipt",
				detectedCompany: "Substack Digest",
				confidence: 62,
				classifierTrace: {
					senderDomain: "substack.com",
					stage: "heuristic",
					ruleId: "subject_thanks_for_applying",
				},
			},
			diagnostic: {
				from: "Engineering Weekly <digest@substack.com>",
				subject: "Weekly Engineering Digest #42",
				listId: "<engineering.substack.com>",
				snippet: "Top engineering articles this week — thank you for subscribing to our digest.",
			},
		});

		// Resolving with purgeDiagnostic clears the encrypted snippet while preserving the structured benchmark snapshot
		await call(
			mailRouter.resolveMisclassificationReport,
			{ reportId: created.id, resolved: true, purgeDiagnostic: true },
			{
				context: {
					locale: "en-US",
					reqHeaders: new Headers(),
					authentication: { user: adminRow, method: "session", permissions: ["read", "write", "delete"] },
				},
			},
		);
		expect(await reportService.listReports({ userId: "verified-admin", status: "open" })).toHaveLength(0);
		const resolvedReports = await reportService.listReports({ userId: "verified-admin", status: "resolved" });
		expect(resolvedReports).toHaveLength(1);
		expect(resolvedReports[0]?.diagnostic).toBeNull();
	});

	it("resets stale syncCursor on Gmail reconnect and clears transient lastError when queueing backfill", async () => {
		const { encodeGmailOAuthState } = await import("./service");
		const state1 = await encodeGmailOAuthState({ userId: "alice", lookbackDays: 7, nonce: "n1" });
		const mockGoogleFetch: typeof fetch = async (input) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			if (url === "https://oauth2.googleapis.com/token") {
				return Response.json({ access_token: "synthetic-at", refresh_token: "synthetic-rt" });
			}
			if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
				return Response.json({ email: "alice@gmail.com" });
			}
			throw new Error(`Unexpected URL: ${url}`);
		};

		const initial = await mailService.completeGmailOAuthCallback({
			expectedUserId: "alice",
			code: "code-1",
			state: state1,
			fetchImpl: mockGoogleFetch,
		});

		await ingestDaemonMailEvents({
			connectionId: initial.connectionId,
			newSyncCursor: "9500",
			events: [],
		});
		await ingestDaemonMailEvents({
			connectionId: initial.connectionId,
			syncError: "HTTPError: HTTP Error 404: Not Found",
			events: [],
		});

		const [stuckRow] = await getDb()
			.select()
			.from(tables.mailConnection)
			.where(eq(tables.mailConnection.id, initial.connectionId));
		expect(stuckRow?.status).toBe("active");
		expect(stuckRow?.syncCursor).toBe("9500");
		expect(stuckRow?.lastError).toContain("404");

		await mailService.requestBackfill({ userId: "alice", connectionId: initial.connectionId, days: 30 });
		const [afterBackfill] = await getDb()
			.select()
			.from(tables.mailConnection)
			.where(eq(tables.mailConnection.id, initial.connectionId));
		expect(afterBackfill?.lastError).toBeNull();
		expect(afterBackfill?.backfillRequestedDays).toBe(30);

		const state2 = await encodeGmailOAuthState({ userId: "alice", lookbackDays: 7, nonce: "n2" });
		await mailService.completeGmailOAuthCallback({
			expectedUserId: "alice",
			code: "code-2",
			state: state2,
			fetchImpl: mockGoogleFetch,
		});

		const [reconnected] = await getDb()
			.select()
			.from(tables.mailConnection)
			.where(eq(tables.mailConnection.id, initial.connectionId));
		expect(reconnected?.status).toBe("active");
		expect(reconnected?.syncCursor).toBeNull();
		expect(reconnected?.lastError).toBeNull();
	});
});
