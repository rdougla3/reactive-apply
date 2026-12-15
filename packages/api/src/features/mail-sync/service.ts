import type { MailInboxReference } from "./internal-sync";
import type { MailClassification, MailProvider } from "@reactive-resume/db/schema";
import type { ApplicationTimelineEntry, InterviewTimelineEntry } from "@reactive-resume/schema/applications/data";
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { ORPCError } from "@orpc/server";
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull } from "drizzle-orm";
import { evaluateGmailConnectGate } from "@reactive-resume/auth/gmail-gate";
import { db } from "@reactive-resume/db/client";
import * as tables from "@reactive-resume/db/schema";
import { env } from "@reactive-resume/env/server";
import {
	computeEmailBlindIndex,
	decryptField,
	decryptJsonField,
	encryptField,
	encryptJsonField,
	signInternalSyncRequest,
	verifyInternalSyncRequest,
} from "@reactive-resume/utils/field-crypto";
import { generateId } from "@reactive-resume/utils/string";
import { lockUser } from "../documents/ownership";
import { sanitizeInboxUrl, sanitizeRfcMessageId } from "./internal-sync";

const GMAIL_READONLY_SCOPE = "openid email https://www.googleapis.com/auth/gmail.readonly";
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

export type GmailEncryptedCredentials = {
	refreshToken: string;
};

export type ImapEncryptedCredentials = {
	host: string;
	port: number;
	username: string;
	password: string;
	tls: boolean;
};

type GmailOAuthState = {
	userId: string;
	lookbackDays: 7 | 30 | 90;
	nonce: string;
};

function requireEncryptionSecret(): string {
	const secret = env.ENCRYPTION_SECRET?.trim();
	if (!secret) {
		throw new ORPCError("PRECONDITION_FAILED", {
			message: "Mailbox credential encryption requires ENCRYPTION_SECRET to be configured on the server.",
		});
	}
	return secret;
}

function getOAuthStateSigningSecret(): string {
	const base = env.AUTH_SECRET.trim();
	return base.length >= 32 ? base : createHash("sha256").update(base).digest("hex");
}

function assertPublicImapHost(rawHost: string): string {
	const host = rawHost.trim().toLowerCase();
	if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
		throw new ORPCError("BAD_REQUEST", { message: "IMAP host must be a public mail server hostname." });
	}
	if (isIP(host) !== 0) {
		throw new ORPCError("BAD_REQUEST", { message: "IMAP host must be a DNS hostname rather than a raw IP address." });
	}
	if (!/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) {
		throw new ORPCError("BAD_REQUEST", { message: "Invalid IMAP server hostname." });
	}
	return host;
}

export function getGmailRedirectUri(): string {
	return `${env.APP_URL.replace(/\/$/, "")}/api/mail/gmail/callback`;
}

export async function encodeGmailOAuthState(payload: GmailOAuthState, nowMs: number = Date.now()): Promise<string> {
	const body = JSON.stringify(payload);
	const { timestamp, signature } = await signInternalSyncRequest(body, getOAuthStateSigningSecret(), nowMs);
	return Buffer.from(JSON.stringify({ body, timestamp, signature }), "utf8").toString("base64url");
}

export async function decodeGmailOAuthState(encoded: string, nowMs: number = Date.now()): Promise<GmailOAuthState> {
	let envelope: { body?: unknown; timestamp?: unknown; signature?: unknown };
	try {
		envelope = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as typeof envelope;
	} catch {
		throw new ORPCError("BAD_REQUEST", { message: "Invalid OAuth state parameter." });
	}
	if (
		typeof envelope.body !== "string" ||
		typeof envelope.timestamp !== "string" ||
		typeof envelope.signature !== "string"
	) {
		throw new ORPCError("BAD_REQUEST", { message: "Malformed OAuth state parameter." });
	}
	const valid = await verifyInternalSyncRequest({
		body: envelope.body,
		timestampHeader: envelope.timestamp,
		signatureHeader: envelope.signature,
		syncSecret: getOAuthStateSigningSecret(),
		nowMs,
		maxSkewMs: OAUTH_STATE_TTL_MS,
	});
	if (!valid) {
		throw new ORPCError("BAD_REQUEST", { message: "OAuth state expired or invalid. Start Gmail connection again." });
	}
	const parsed = JSON.parse(envelope.body) as GmailOAuthState;
	if (!parsed.userId || ![7, 30, 90].includes(parsed.lookbackDays)) {
		throw new ORPCError("BAD_REQUEST", { message: "Invalid OAuth state payload." });
	}
	return parsed;
}

type DbLike = Pick<typeof db, "update">;

export async function acknowledgeApplicationInquiries(
	executor: DbLike,
	options: {
		userId: string;
		applicationId: string;
		classifications?: readonly MailClassification[] | undefined;
	},
): Promise<void> {
	// Partial schema mocks in isolated unit tests omit `mailSyncEvent`.
	if (!("mailSyncEvent" in tables)) return;
	const kinds = options.classifications ?? ["pre_screen", "coding_challenge", "interview_invite"];
	await executor
		.update(tables.mailSyncEvent)
		.set({ handledAt: new Date() })
		.where(
			and(
				eq(tables.mailSyncEvent.userId, options.userId),
				eq(tables.mailSyncEvent.applicationId, options.applicationId),
				inArray(tables.mailSyncEvent.classification, [...kinds]),
				isNull(tables.mailSyncEvent.handledAt),
				isNull(tables.mailSyncEvent.dismissedAt),
			),
		);
}

async function decryptMailEventFields(
	row: { encryptedSummary: string | null; encryptedInboxRef: string | null },
	userId: string,
	secret: string | undefined,
): Promise<{
	summary: string | null;
	inboxUrl: string | null;
	messageId: string | null;
	provider: MailProvider | null;
}> {
	const aad = `mail_sync_event:${userId}`;
	let summary: string | null = null;
	let inboxUrl: string | null = null;
	let messageId: string | null = null;
	let provider: MailProvider | null = null;

	if (secret && row.encryptedSummary) {
		try {
			summary = await decryptField(row.encryptedSummary, secret, aad);
		} catch {
			summary = null;
		}
	}
	if (secret && row.encryptedInboxRef) {
		try {
			const parsed = await decryptJsonField<Partial<MailInboxReference>>(row.encryptedInboxRef, secret, aad);
			inboxUrl = sanitizeInboxUrl(parsed.url);
			messageId = sanitizeRfcMessageId(parsed.messageId);
			provider = parsed.provider === "gmail" || parsed.provider === "imap" ? parsed.provider : null;
		} catch {
			inboxUrl = null;
			messageId = null;
			provider = null;
		}
	}

	return { summary, inboxUrl, messageId, provider };
}

function isInquiryAutomaticallyResolved(
	event: {
		id: string;
		classification: MailClassification;
		emailReceivedAt: Date;
	},
	app:
		| {
				status: string;
				trashedAt: Date | null;
				activity: readonly ApplicationTimelineEntry[];
		  }
		| undefined,
	now: Date,
): boolean {
	if (!app) return false;
	if (app.trashedAt !== null || app.status === "closed") return true;
	const receivedMs = event.emailReceivedAt.getTime();

	if (event.classification === "interview_invite" || event.classification === "pre_screen") {
		const hasScheduledRound = app.activity.some((entry) => {
			if (entry.type !== "interview") return false;
			if (entry.mailEventId === event.id) return true;
			const startMs = new Date(entry.at).getTime();
			const endMs = startMs + entry.durationMinutes * 60_000;
			return endMs >= now.getTime() || startMs >= receivedMs;
		});
		if (hasScheduledRound) return true;
	}

	return app.activity.some((entry) => {
		const entryMs = new Date(entry.at).getTime();
		if (entry.type === "note" && entry.followedUp && entryMs > receivedMs) return true;
		if (entry.type === "stage" && entry.canonicalTransition !== false && entryMs > receivedMs + 1_000) return true;
		return false;
	});
}

export const mailSyncService = {
	async createGmailConnectUrl(options: {
		userId: string;
		userEmail: string;
		userRole?: string | null | undefined;
		lookbackDays?: 7 | 30 | 90 | undefined;
	}): Promise<{ url: string }> {
		requireEncryptionSecret();
		if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
			throw new ORPCError("PRECONDITION_FAILED", {
				message: "Google OAuth client credentials are not configured on this server.",
			});
		}
		const gate = evaluateGmailConnectGate({ email: options.userEmail, role: options.userRole ?? null });
		if (!gate.allowed) {
			throw new ORPCError("FORBIDDEN", { message: gate.message });
		}

		const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)))).toString("base64url");
		const state = await encodeGmailOAuthState({
			userId: options.userId,
			lookbackDays: options.lookbackDays ?? 7,
			nonce,
		});

		const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
		authUrl.searchParams.set("client_id", env.GOOGLE_CLIENT_ID);
		authUrl.searchParams.set("redirect_uri", getGmailRedirectUri());
		authUrl.searchParams.set("response_type", "code");
		authUrl.searchParams.set("scope", GMAIL_READONLY_SCOPE);
		authUrl.searchParams.set("access_type", "offline");
		authUrl.searchParams.set("prompt", "consent");
		authUrl.searchParams.set("include_granted_scopes", "true");
		authUrl.searchParams.set("state", state);

		return { url: authUrl.toString() };
	},

	async completeGmailOAuthCallback(options: {
		expectedUserId: string;
		code: string;
		state: string;
		fetchImpl?: typeof fetch;
	}): Promise<{ userId: string; connectionId: string }> {
		const secret = requireEncryptionSecret();
		if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
			throw new ORPCError("PRECONDITION_FAILED", { message: "Google OAuth is not configured." });
		}
		const statePayload = await decodeGmailOAuthState(options.state);
		if (statePayload.userId !== options.expectedUserId)
			throw new ORPCError("FORBIDDEN", {
				message: "Account changed. Sign in to the original account and reconnect Gmail.",
			});
		const fetcher = options.fetchImpl ?? fetch;

		const tokenResponse = await fetcher("https://oauth2.googleapis.com/token", {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				code: options.code,
				client_id: env.GOOGLE_CLIENT_ID,
				client_secret: env.GOOGLE_CLIENT_SECRET,
				redirect_uri: getGmailRedirectUri(),
				grant_type: "authorization_code",
			}),
		});
		if (!tokenResponse.ok) {
			throw new ORPCError("BAD_GATEWAY", { message: "Failed to exchange Google OAuth authorization code." });
		}
		const tokenData = (await tokenResponse.json()) as {
			access_token?: string;
			refresh_token?: string;
			scope?: string;
		};
		if (!tokenData.access_token || !tokenData.refresh_token) {
			throw new ORPCError("BAD_REQUEST", {
				message: "Google did not return an offline refresh token. Reconnect and approve offline Gmail read access.",
			});
		}

		const profileRes = await fetcher("https://openidconnect.googleapis.com/v1/userinfo", {
			headers: { authorization: `Bearer ${tokenData.access_token}` },
		});
		if (!profileRes.ok) {
			throw new ORPCError("BAD_GATEWAY", { message: "Failed to verify connected Gmail address." });
		}
		const profile = (await profileRes.json()) as { email?: string };
		const gmailAddress = profile.email?.trim().toLowerCase();
		if (!gmailAddress) {
			throw new ORPCError("BAD_GATEWAY", { message: "Google profile did not include an email address." });
		}

		const aad = `mail_connection:${statePayload.userId}`;
		const emailBlindIndex = await computeEmailBlindIndex(gmailAddress, secret);
		const encryptedEmail = await encryptField(gmailAddress, secret, aad);
		const encryptedCredentials = await encryptJsonField<GmailEncryptedCredentials>(
			{ refreshToken: tokenData.refresh_token },
			secret,
			aad,
		);

		const [saved] = await db
			.insert(tables.mailConnection)
			.values({
				userId: statePayload.userId,
				provider: "gmail",
				emailBlindIndex,
				encryptedEmail,
				encryptedCredentials,
				lookbackDays: statePayload.lookbackDays,
				backfillRequestedDays: statePayload.lookbackDays > 7 ? statePayload.lookbackDays : null,
				status: "active",
				lastError: null,
			})
			.onConflictDoUpdate({
				target: [tables.mailConnection.userId, tables.mailConnection.provider, tables.mailConnection.emailBlindIndex],
				set: {
					encryptedEmail,
					encryptedCredentials,
					syncCursor: null,
					lookbackDays: statePayload.lookbackDays,
					backfillRequestedDays: statePayload.lookbackDays > 7 ? statePayload.lookbackDays : null,
					status: "active",
					lastError: null,
					updatedAt: new Date(),
				},
			})
			.returning({ id: tables.mailConnection.id });

		if (!saved) {
			throw new ORPCError("INTERNAL_SERVER_ERROR", { message: "Failed to persist Gmail connection." });
		}
		return { userId: statePayload.userId, connectionId: saved.id };
	},

	async connectImap(input: {
		userId: string;
		email: string;
		host: string;
		port?: number | undefined;
		username: string;
		password: string;
		tls?: boolean | undefined;
		lookbackDays?: 7 | 30 | 90 | undefined;
	}) {
		const secret = requireEncryptionSecret();
		const host = assertPublicImapHost(input.host);
		const normalizedEmail = input.email.trim().toLowerCase();
		const aad = `mail_connection:${input.userId}`;
		const emailBlindIndex = await computeEmailBlindIndex(normalizedEmail, secret);
		const encryptedEmail = await encryptField(normalizedEmail, secret, aad);
		const encryptedCredentials = await encryptJsonField<ImapEncryptedCredentials>(
			{
				host,
				port: input.port ?? 993,
				username: input.username.trim(),
				password: input.password,
				tls: input.tls ?? true,
			},
			secret,
			aad,
		);
		const lookback = input.lookbackDays ?? 7;

		const [row] = await db
			.insert(tables.mailConnection)
			.values({
				userId: input.userId,
				provider: "imap",
				emailBlindIndex,
				encryptedEmail,
				encryptedCredentials,
				lookbackDays: lookback,
				backfillRequestedDays: lookback > 7 ? lookback : null,
				status: "active",
				lastError: null,
			})
			.onConflictDoUpdate({
				target: [tables.mailConnection.userId, tables.mailConnection.provider, tables.mailConnection.emailBlindIndex],
				set: {
					encryptedEmail,
					encryptedCredentials,
					syncCursor: null,
					lookbackDays: lookback,
					backfillRequestedDays: lookback > 7 ? lookback : null,
					status: "active",
					lastError: null,
					updatedAt: new Date(),
				},
			})
			.returning();

		if (!row) throw new ORPCError("INTERNAL_SERVER_ERROR", { message: "Failed to save IMAP connection." });
		return {
			id: row.id,
			provider: row.provider,
			email: normalizedEmail,
			status: row.status,
			lookbackDays: row.lookbackDays,
			lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
			lastError: row.lastError,
		};
	},

	async listConnections(userId: string) {
		const secret = env.ENCRYPTION_SECRET?.trim();
		const rows = await db
			.select()
			.from(tables.mailConnection)
			.where(eq(tables.mailConnection.userId, userId))
			.orderBy(desc(tables.mailConnection.createdAt));

		const aad = `mail_connection:${userId}`;
		return await Promise.all(
			rows.map(async (row) => {
				let email = "encrypted-mailbox";
				if (secret) {
					try {
						email = await decryptField(row.encryptedEmail, secret, aad);
					} catch {
						email = "unreadable-mailbox";
					}
				}
				return {
					id: row.id,
					provider: row.provider,
					email,
					status: row.status,
					lookbackDays: row.lookbackDays,
					backfillRequestedDays: row.backfillRequestedDays,
					lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
					lastError: row.lastError,
				};
			}),
		);
	},

	async requestBackfill(options: { userId: string; connectionId: string; days: 30 | 90 }) {
		const [existing] = await db
			.select({ id: tables.mailConnection.id, status: tables.mailConnection.status })
			.from(tables.mailConnection)
			.where(and(eq(tables.mailConnection.id, options.connectionId), eq(tables.mailConnection.userId, options.userId)))
			.limit(1);
		if (!existing) throw new ORPCError("NOT_FOUND", { message: "Mail connection not found." });

		const [updated] = await db
			.update(tables.mailConnection)
			.set({
				lookbackDays: options.days,
				backfillRequestedDays: options.days,
				...(existing.status === "active" ? { lastError: null } : {}),
				updatedAt: new Date(),
			})
			.where(and(eq(tables.mailConnection.id, options.connectionId), eq(tables.mailConnection.userId, options.userId)))
			.returning({ id: tables.mailConnection.id });

		if (!updated) throw new ORPCError("NOT_FOUND", { message: "Mail connection not found." });
		return { id: updated.id, backfillRequestedDays: options.days };
	},

	async disconnect(options: { userId: string; connectionId: string; fetchImpl?: typeof fetch }) {
		const [existing] = await db
			.select()
			.from(tables.mailConnection)
			.where(and(eq(tables.mailConnection.id, options.connectionId), eq(tables.mailConnection.userId, options.userId)))
			.limit(1);
		if (!existing) throw new ORPCError("NOT_FOUND", { message: "Mail connection not found." });

		const secret = env.ENCRYPTION_SECRET?.trim();
		if (existing.provider === "gmail" && secret) {
			try {
				const creds = await decryptJsonField<GmailEncryptedCredentials>(
					existing.encryptedCredentials,
					secret,
					`mail_connection:${options.userId}`,
				);
				const fetcher = options.fetchImpl ?? fetch;
				await fetcher("https://oauth2.googleapis.com/revoke", {
					method: "POST",
					headers: { "content-type": "application/x-www-form-urlencoded" },
					body: new URLSearchParams({ token: creds.refreshToken }),
				});
			} catch {
				// Best-effort remote revocation; local ciphertext deletion always proceeds.
			}
		}

		await db
			.delete(tables.mailConnection)
			.where(and(eq(tables.mailConnection.id, options.connectionId), eq(tables.mailConnection.userId, options.userId)));
	},

	async pushStatus(userId: string, endpoint: string) {
		const hash = createHash("sha256").update(endpoint).digest("hex");
		const [row] = await db
			.select({ id: tables.webPushSubscription.id })
			.from(tables.webPushSubscription)
			.where(and(eq(tables.webPushSubscription.userId, userId), eq(tables.webPushSubscription.endpointHash, hash)));
		return { registered: Boolean(row) };
	},

	async registerPushSubscription(options: { userId: string; endpoint: string; p256dh: string; auth: string }) {
		const secret = requireEncryptionSecret();
		const endpointHash = createHash("sha256").update(options.endpoint).digest("hex");
		const encryptedSubscription = await encryptJsonField(
			{
				endpoint: options.endpoint,
				keys: { p256dh: options.p256dh, auth: options.auth },
			},
			secret,
			`push_subscription:${options.userId}`,
		);

		await db
			.insert(tables.webPushSubscription)
			.values({
				userId: options.userId,
				endpointHash,
				encryptedSubscription,
			})
			.onConflictDoUpdate({
				target: tables.webPushSubscription.endpointHash,
				set: {
					userId: options.userId,
					encryptedSubscription,
				},
			});
		return { registered: true };
	},

	async removePushSubscription(options: { userId: string; endpoint: string }) {
		const endpointHash = createHash("sha256").update(options.endpoint).digest("hex");
		await db
			.delete(tables.webPushSubscription)
			.where(
				and(
					eq(tables.webPushSubscription.userId, options.userId),
					eq(tables.webPushSubscription.endpointHash, endpointHash),
				),
			);
		return { removed: true };
	},

	async recentInquiries(userId: string) {
		const secret = env.ENCRYPTION_SECRET?.trim();
		const now = new Date();
		const rows = await db
			.select()
			.from(tables.mailSyncEvent)
			.where(
				and(
					eq(tables.mailSyncEvent.userId, userId),
					inArray(tables.mailSyncEvent.classification, ["pre_screen", "coding_challenge", "interview_invite"]),
					isNull(tables.mailSyncEvent.handledAt),
					isNull(tables.mailSyncEvent.dismissedAt),
					gt(tables.mailSyncEvent.emailReceivedAt, new Date(now.getTime() - 30 * 86_400_000)),
				),
			)
			.orderBy(desc(tables.mailSyncEvent.emailReceivedAt))
			.limit(25);

		const appIds = [...new Set(rows.flatMap((row) => (row.applicationId ? [row.applicationId] : [])))];
		const appRows =
			appIds.length > 0
				? await db
						.select({
							id: tables.application.id,
							status: tables.application.status,
							trashedAt: tables.application.trashedAt,
							activity: tables.application.activity,
						})
						.from(tables.application)
						.where(and(eq(tables.application.userId, userId), inArray(tables.application.id, appIds)))
				: [];
		const appsById = new Map(appRows.map((app) => [app.id, app]));

		const actionable = rows
			.filter((row) => {
				// Calendar-timed invites already appear on the agenda in `Coming up`, so don't duplicate them in `Needs you`.
				if (
					row.scheduledAt &&
					row.scheduledAt.getTime() + (row.durationMinutes ?? 60) * 60_000 >= now.getTime() &&
					(row.classification === "interview_invite" || row.classification === "pre_screen")
				) {
					return false;
				}
				return !isInquiryAutomaticallyResolved(
					row,
					row.applicationId ? appsById.get(row.applicationId) : undefined,
					now,
				);
			})
			.slice(0, 15);

		return await Promise.all(
			actionable.map(async (row) => {
				const decrypted = await decryptMailEventFields(row, userId, secret);
				return {
					id: row.id,
					applicationId: row.applicationId,
					classification: row.classification,
					detectedCompany: row.detectedCompany,
					detectedRole: row.detectedRole,
					summary: decrypted.summary,
					inboxUrl: decrypted.inboxUrl,
					messageId: decrypted.messageId,
					provider: decrypted.provider,
					scheduledAt: row.scheduledAt?.toISOString() ?? null,
					durationMinutes: row.durationMinutes,
					handledAt: row.handledAt?.toISOString() ?? null,
					emailReceivedAt: row.emailReceivedAt.toISOString(),
				};
			}),
		);
	},

	async upcomingEvents(userId: string) {
		const secret = env.ENCRYPTION_SECRET?.trim();
		const now = new Date();
		const rows = await db
			.select()
			.from(tables.mailSyncEvent)
			.where(
				and(
					eq(tables.mailSyncEvent.userId, userId),
					isNotNull(tables.mailSyncEvent.scheduledAt),
					isNull(tables.mailSyncEvent.dismissedAt),
					gt(tables.mailSyncEvent.scheduledAt, new Date(now.getTime() - 2 * 3_600_000)),
				),
			)
			.orderBy(asc(tables.mailSyncEvent.scheduledAt))
			.limit(20);

		const appIds = [...new Set(rows.flatMap((row) => (row.applicationId ? [row.applicationId] : [])))];
		const appRows =
			appIds.length > 0
				? await db
						.select({
							id: tables.application.id,
							status: tables.application.status,
							trashedAt: tables.application.trashedAt,
							activity: tables.application.activity,
						})
						.from(tables.application)
						.where(and(eq(tables.application.userId, userId), inArray(tables.application.id, appIds)))
				: [];
		const appsById = new Map(appRows.map((app) => [app.id, app]));

		const standalone = rows.filter((row): row is typeof row & { scheduledAt: Date } => {
			const scheduledAt = row.scheduledAt;
			if (!scheduledAt) return false;
			const endMs = scheduledAt.getTime() + (row.durationMinutes ?? 60) * 60_000;
			if (endMs < now.getTime()) return false;
			if (!row.applicationId) return true;
			const app = appsById.get(row.applicationId);
			if (!app) return true;
			if (app.trashedAt !== null || app.status === "closed") return false;
			const representedByInterview = app.activity.some(
				(entry): entry is InterviewTimelineEntry =>
					entry.type === "interview" &&
					(entry.mailEventId === row.id ||
						Math.abs(new Date(entry.at).getTime() - scheduledAt.getTime()) <= 5 * 60_000),
			);
			return !representedByInterview;
		});

		return await Promise.all(
			standalone.map(async (row) => {
				const decrypted = await decryptMailEventFields(row, userId, secret);
				return {
					id: row.id,
					applicationId: row.applicationId,
					classification: row.classification,
					detectedCompany: row.detectedCompany,
					detectedRole: row.detectedRole,
					summary: decrypted.summary,
					inboxUrl: decrypted.inboxUrl,
					messageId: decrypted.messageId,
					provider: decrypted.provider,
					scheduledAt: row.scheduledAt.toISOString(),
					durationMinutes: row.durationMinutes ?? 60,
					emailReceivedAt: row.emailReceivedAt.toISOString(),
				};
			}),
		);
	},

	async applicationEvents(options: { userId: string; applicationId: string }) {
		const secret = env.ENCRYPTION_SECRET?.trim();
		const rows = await db
			.select()
			.from(tables.mailSyncEvent)
			.where(
				and(
					eq(tables.mailSyncEvent.userId, options.userId),
					eq(tables.mailSyncEvent.applicationId, options.applicationId),
					isNull(tables.mailSyncEvent.dismissedAt),
				),
			)
			.orderBy(desc(tables.mailSyncEvent.emailReceivedAt))
			.limit(50);

		return await Promise.all(
			rows.map(async (row) => {
				const decrypted = await decryptMailEventFields(row, options.userId, secret);
				return {
					id: row.id,
					applicationId: row.applicationId,
					classification: row.classification,
					detectedCompany: row.detectedCompany,
					detectedRole: row.detectedRole,
					summary: decrypted.summary,
					inboxUrl: decrypted.inboxUrl,
					messageId: decrypted.messageId,
					provider: decrypted.provider,
					scheduledAt: row.scheduledAt?.toISOString() ?? null,
					durationMinutes: row.durationMinutes,
					handledAt: row.handledAt?.toISOString() ?? null,
					confirmedAt: row.confirmedAt?.toISOString() ?? null,
					emailReceivedAt: row.emailReceivedAt.toISOString(),
				};
			}),
		);
	},

	async setEventHandled(options: { userId: string; eventId: string; handled: boolean }) {
		return await db.transaction(async (tx) => {
			await lockUser(tx, options.userId);
			const [event] = await tx
				.select()
				.from(tables.mailSyncEvent)
				.where(and(eq(tables.mailSyncEvent.id, options.eventId), eq(tables.mailSyncEvent.userId, options.userId)))
				.for("update");
			if (!event) throw new ORPCError("NOT_FOUND", { message: "Mail event unavailable." });

			const nextStamp = options.handled ? new Date() : null;
			const updateValues =
				event.requiresConfirmation && !event.confirmedAt
					? { handledAt: nextStamp, dismissedAt: nextStamp }
					: { handledAt: nextStamp };

			await tx.update(tables.mailSyncEvent).set(updateValues).where(eq(tables.mailSyncEvent.id, event.id));
			return { id: event.id, handledAt: nextStamp?.toISOString() ?? null };
		});
	},

	async listPendingConfirmations(userId: string) {
		const secret = env.ENCRYPTION_SECRET?.trim();
		const rows = await db
			.select()
			.from(tables.mailSyncEvent)
			.where(
				and(
					eq(tables.mailSyncEvent.userId, userId),
					eq(tables.mailSyncEvent.requiresConfirmation, true),
					isNull(tables.mailSyncEvent.confirmedAt),
					isNull(tables.mailSyncEvent.dismissedAt),
				),
			)
			.orderBy(desc(tables.mailSyncEvent.emailReceivedAt))
			.limit(50);

		const active = rows.filter((row) => !row.confirmedAt && !row.dismissedAt);
		return await Promise.all(
			active.map(async (row) => {
				const decrypted = await decryptMailEventFields(row, userId, secret);
				return {
					id: row.id,
					classification: row.classification,
					detectedCompany: row.detectedCompany,
					detectedRole: row.detectedRole,
					summary: decrypted.summary,
					inboxUrl: decrypted.inboxUrl,
					messageId: decrypted.messageId,
					provider: decrypted.provider,
					emailReceivedAt: row.emailReceivedAt.toISOString(),
				};
			}),
		);
	},

	async resolvePendingConfirmation(options: { userId: string; eventId: string; action: "track" | "dismiss" }) {
		return await db.transaction(async (tx) => {
			await lockUser(tx, options.userId);
			const [event] = await tx
				.select()
				.from(tables.mailSyncEvent)
				.where(and(eq(tables.mailSyncEvent.id, options.eventId), eq(tables.mailSyncEvent.userId, options.userId)))
				.for("update");
			if (!event || !event.requiresConfirmation)
				throw new ORPCError("NOT_FOUND", { message: "Mail event unavailable. Refresh the mail list." });
			if (event.confirmedAt) return { action: "tracked" as const, applicationId: event.applicationId };
			if (event.dismissedAt) return { action: "dismissed" as const, applicationId: null };
			const now = new Date();
			if (options.action === "dismiss") {
				await tx
					.update(tables.mailSyncEvent)
					.set({ dismissedAt: now, handledAt: now })
					.where(eq(tables.mailSyncEvent.id, event.id));
				return { action: "dismissed" as const, applicationId: null };
			}

			const initialActivity: ApplicationTimelineEntry[] = [
				{
					id: generateId(),
					type: "stage",
					at: event.emailReceivedAt,
					stage: "applied",
					canonicalTransition: true,
				},
				{
					id: generateId(),
					type: "note",
					at: event.emailReceivedAt,
					text: "Application receipt confirmed via email",
					mailEventId: event.id,
				},
			];

			const [created] = await tx
				.insert(tables.application)
				.values({
					userId: options.userId,
					company: event.detectedCompany?.trim() || "Unknown Employer",
					role: event.detectedRole?.trim() || "Applied Role",
					status: "applied",
					source: "Email receipt",
					appliedAt: event.emailReceivedAt,
					submittedAt: event.emailReceivedAt,
					activity: initialActivity,
				})
				.returning({ id: tables.application.id });
			if (!created) throw new ORPCError("INTERNAL_SERVER_ERROR", { message: "Failed to create application." });

			await tx
				.update(tables.mailSyncEvent)
				.set({ confirmedAt: now, handledAt: now, applicationId: created.id })
				.where(eq(tables.mailSyncEvent.id, event.id));

			return { action: "tracked" as const, applicationId: created.id };
		});
	},

	async exportData(userId: string) {
		const secret = env.ENCRYPTION_SECRET?.trim();
		const connections = await this.listConnections(userId);
		const rawEvents = await db
			.select()
			.from(tables.mailSyncEvent)
			.where(eq(tables.mailSyncEvent.userId, userId))
			.orderBy(desc(tables.mailSyncEvent.emailReceivedAt));

		const events = await Promise.all(
			rawEvents.map(async (row) => {
				const decrypted = await decryptMailEventFields(row, userId, secret);
				return {
					id: row.id,
					mailConnectionId: row.mailConnectionId,
					applicationId: row.applicationId,
					classification: row.classification,
					detectedCompany: row.detectedCompany,
					detectedRole: row.detectedRole,
					summary: decrypted.summary,
					inboxUrl: decrypted.inboxUrl,
					messageId: decrypted.messageId,
					provider: decrypted.provider,
					scheduledAt: row.scheduledAt?.toISOString() ?? null,
					durationMinutes: row.durationMinutes,
					requiresConfirmation: row.requiresConfirmation,
					confirmedAt: row.confirmedAt?.toISOString() ?? null,
					handledAt: row.handledAt?.toISOString() ?? null,
					dismissedAt: row.dismissedAt?.toISOString() ?? null,
					emailReceivedAt: row.emailReceivedAt.toISOString(),
				};
			}),
		);

		return { connections, events };
	},
};
