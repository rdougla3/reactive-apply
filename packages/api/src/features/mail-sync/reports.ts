import type { MailInboxReference } from "./internal-sync";
import type { GmailEncryptedCredentials } from "./service";
import type {
	MailClassificationEventSnapshot,
	MailClassificationReportReason,
	MailExpectedClassification,
	MailProvider,
} from "@reactive-resume/db/schema";
import { ORPCError } from "@orpc/server";
import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import * as tables from "@reactive-resume/db/schema";
import { env } from "@reactive-resume/env/server";
import { decryptField, decryptJsonField, encryptField, encryptJsonField } from "@reactive-resume/utils/field-crypto";
import { lockUser } from "../documents/ownership";
import { sanitizeInboxUrl, sanitizeRfcMessageId } from "./internal-sync";

export type MailDiagnosticSnapshot = {
	from: string | null;
	subject: string | null;
	listId: string | null;
	snippet: string | null;
};

const MAX_HEADER_LENGTH = 300;
const MAX_SNIPPET_LENGTH = 500;
const GMAIL_DIAGNOSTIC_TIMEOUT_MS = 4_000;

function trimBounded(value: string | null | undefined, max: number): string | null {
	const cleaned = value?.trim();
	if (!cleaned) return null;
	return cleaned.length > max ? `${cleaned.slice(0, max - 1)}…` : cleaned;
}

function extractGmailHexIdFromUrl(inboxUrl: string | null): string | null {
	if (!inboxUrl) return null;
	try {
		const parsed = new URL(inboxUrl);
		if (parsed.hostname !== "mail.google.com") return null;
		const hash = parsed.hash.replace(/^#/, "");
		const lastSegment = hash.split("/").at(-1)?.trim() ?? "";
		return /^[0-9a-f]{12,32}$/i.test(lastSegment) ? lastSegment : null;
	} catch {
		return null;
	}
}

/**
 * Best-effort read-only Gmail metadata fetch invoked exclusively when an admin explicitly flags
 * a misclassified email event. Never fetches raw bodies or attachments (`format=metadata` only).
 */
export async function captureGmailDiagnosticPreview(options: {
	userId: string;
	mailConnectionId: string;
	rfcMessageId: string | null;
	inboxUrl: string | null;
	secret: string;
	fetchImpl?: typeof fetch;
}): Promise<MailDiagnosticSnapshot | null> {
	if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return null;
	const fetcher = options.fetchImpl ?? fetch;

	const [conn] = await db
		.select()
		.from(tables.mailConnection)
		.where(
			and(eq(tables.mailConnection.id, options.mailConnectionId), eq(tables.mailConnection.userId, options.userId)),
		)
		.limit(1);
	if (!conn || conn.provider !== "gmail") return null;

	let refreshToken: string;
	try {
		const creds = await decryptJsonField<GmailEncryptedCredentials>(
			conn.encryptedCredentials,
			options.secret,
			`mail_connection:${options.userId}`,
		);
		refreshToken = creds.refreshToken;
	} catch {
		return null;
	}
	if (!refreshToken) return null;

	const signal = AbortSignal.timeout(GMAIL_DIAGNOSTIC_TIMEOUT_MS);
	try {
		const tokenRes = await fetcher("https://oauth2.googleapis.com/token", {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				client_id: env.GOOGLE_CLIENT_ID,
				client_secret: env.GOOGLE_CLIENT_SECRET,
				refresh_token: refreshToken,
				grant_type: "refresh_token",
			}),
			signal,
		});
		if (!tokenRes.ok) return null;
		const tokenData = (await tokenRes.json()) as { access_token?: string };
		if (!tokenData.access_token) return null;

		const authHeaders = { authorization: `Bearer ${tokenData.access_token}` };
		let gmailMessageId: string | null = null;

		if (options.rfcMessageId) {
			const searchUrl = new URL("https://gmail.googleapis.com/gmail/v1/users/me/messages");
			searchUrl.searchParams.set("maxResults", "1");
			searchUrl.searchParams.set("q", `rfc822msgid:${options.rfcMessageId}`);
			const listRes = await fetcher(searchUrl, { headers: authHeaders, signal });
			if (listRes.ok) {
				const listJson = (await listRes.json()) as { messages?: Array<{ id?: string }> };
				gmailMessageId = listJson.messages?.[0]?.id ?? null;
			}
		}
		if (!gmailMessageId) {
			gmailMessageId = extractGmailHexIdFromUrl(options.inboxUrl);
		}
		if (!gmailMessageId) return null;

		const msgUrl = new URL(
			`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(gmailMessageId)}`,
		);
		msgUrl.searchParams.set("format", "metadata");
		msgUrl.searchParams.append("metadataHeaders", "From");
		msgUrl.searchParams.append("metadataHeaders", "Subject");
		msgUrl.searchParams.append("metadataHeaders", "List-Id");

		const msgRes = await fetcher(msgUrl, { headers: authHeaders, signal });
		if (!msgRes.ok) return null;
		const msgJson = (await msgRes.json()) as {
			snippet?: string;
			payload?: { headers?: Array<{ name?: string; value?: string }> };
		};
		const headers = msgJson.payload?.headers ?? [];
		const findHeader = (target: string) =>
			headers.find((header) => header.name?.toLowerCase() === target.toLowerCase())?.value ?? null;

		const snapshot: MailDiagnosticSnapshot = {
			from: trimBounded(findHeader("From"), MAX_HEADER_LENGTH),
			subject: trimBounded(findHeader("Subject"), MAX_HEADER_LENGTH),
			listId: trimBounded(findHeader("List-Id"), MAX_HEADER_LENGTH),
			snippet: trimBounded(msgJson.snippet, MAX_SNIPPET_LENGTH),
		};
		if (!snapshot.from && !snapshot.subject && !snapshot.listId && !snapshot.snippet) return null;
		return snapshot;
	} catch {
		return null;
	}
}

export const mailClassificationReportService = {
	async reportMisclassification(options: {
		userId: string;
		eventId: string;
		reason: MailClassificationReportReason;
		expectedClassification?: MailExpectedClassification | null | undefined;
		correctedCompany?: string | null | undefined;
		correctedRole?: string | null | undefined;
		note: string;
		dismissEvent?: boolean | undefined;
		fetchImpl?: typeof fetch;
	}) {
		const [event] = await db
			.select()
			.from(tables.mailSyncEvent)
			.where(and(eq(tables.mailSyncEvent.id, options.eventId), eq(tables.mailSyncEvent.userId, options.userId)))
			.limit(1);
		if (!event) {
			throw new ORPCError("NOT_FOUND", { message: "Mail event unavailable." });
		}

		const secret = env.ENCRYPTION_SECRET?.trim();
		const eventAad = `mail_sync_event:${options.userId}`;
		const reportAad = `mail_classification_report:${options.userId}`;

		let summary: string | null = null;
		let inboxRef: MailInboxReference | null = null;
		if (secret && event.encryptedSummary) {
			try {
				summary = await decryptField(event.encryptedSummary, secret, eventAad);
			} catch {
				summary = null;
			}
		}
		if (secret && event.encryptedInboxRef) {
			try {
				const parsed = await decryptJsonField<Partial<MailInboxReference>>(event.encryptedInboxRef, secret, eventAad);
				const provider: MailProvider | null =
					parsed.provider === "gmail" || parsed.provider === "imap" ? parsed.provider : null;
				if (provider) {
					inboxRef = {
						url: sanitizeInboxUrl(parsed.url),
						messageId: sanitizeRfcMessageId(parsed.messageId),
						provider,
					};
				}
			} catch {
				inboxRef = null;
			}
		}

		const diagnostic =
			secret && (!inboxRef || inboxRef.provider === "gmail")
				? await captureGmailDiagnosticPreview({
						userId: options.userId,
						mailConnectionId: event.mailConnectionId,
						rfcMessageId: inboxRef?.messageId ?? null,
						inboxUrl: inboxRef?.url ?? null,
						secret,
						...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
					})
				: null;

		const encryptedSummary = summary && secret ? await encryptField(summary, secret, reportAad) : null;
		const encryptedInboxRef =
			inboxRef && secret ? await encryptJsonField<MailInboxReference>(inboxRef, secret, reportAad) : null;
		const encryptedDiagnosticSnapshot =
			diagnostic && secret ? await encryptJsonField<MailDiagnosticSnapshot>(diagnostic, secret, reportAad) : null;

		const eventSnapshot: MailClassificationEventSnapshot = {
			classification: event.classification,
			detectedCompany: event.detectedCompany,
			detectedRole: event.detectedRole,
			confidence: event.confidence,
			scheduledAt: event.scheduledAt?.toISOString() ?? null,
			durationMinutes: event.durationMinutes,
			emailReceivedAt: event.emailReceivedAt.toISOString(),
			applicationId: event.applicationId,
			classifierTrace: event.classifierTrace ?? null,
		};

		const cleanExpected = options.expectedClassification ?? null;
		const cleanCompany = options.correctedCompany?.trim() || null;
		const cleanRole = options.correctedRole?.trim() || null;
		const cleanNote = options.note.trim();

		return await db.transaction(async (tx) => {
			await lockUser(tx, options.userId);
			const [existingOpen] = await tx
				.select({
					id: tables.mailClassificationReport.id,
					encryptedDiagnosticSnapshot: tables.mailClassificationReport.encryptedDiagnosticSnapshot,
				})
				.from(tables.mailClassificationReport)
				.where(
					and(
						eq(tables.mailClassificationReport.userId, options.userId),
						eq(tables.mailClassificationReport.mailSyncEventId, event.id),
						isNull(tables.mailClassificationReport.resolvedAt),
					),
				)
				.limit(1);

			let reportId: string;
			if (existingOpen) {
				await tx
					.update(tables.mailClassificationReport)
					.set({
						reason: options.reason,
						expectedClassification: cleanExpected,
						correctedCompany: cleanCompany,
						correctedRole: cleanRole,
						note: cleanNote,
						eventSnapshot,
						encryptedSummary,
						encryptedInboxRef,
						encryptedDiagnosticSnapshot: encryptedDiagnosticSnapshot ?? existingOpen.encryptedDiagnosticSnapshot,
						updatedAt: new Date(),
					})
					.where(eq(tables.mailClassificationReport.id, existingOpen.id));
				reportId = existingOpen.id;
			} else {
				const [inserted] = await tx
					.insert(tables.mailClassificationReport)
					.values({
						userId: options.userId,
						mailSyncEventId: event.id,
						reason: options.reason,
						expectedClassification: cleanExpected,
						correctedCompany: cleanCompany,
						correctedRole: cleanRole,
						note: cleanNote,
						eventSnapshot,
						encryptedSummary,
						encryptedInboxRef,
						encryptedDiagnosticSnapshot,
					})
					.returning({ id: tables.mailClassificationReport.id });
				if (!inserted) {
					throw new ORPCError("INTERNAL_SERVER_ERROR", { message: "Could not store classification report." });
				}
				reportId = inserted.id;
			}

			let dismissed = false;
			if (options.dismissEvent) {
				const now = new Date();
				const markDismissed =
					options.reason === "false_positive" ||
					Boolean(event.scheduledAt) ||
					(event.requiresConfirmation && !event.confirmedAt);
				await tx
					.update(tables.mailSyncEvent)
					.set(markDismissed ? { handledAt: now, dismissedAt: now } : { handledAt: now })
					.where(eq(tables.mailSyncEvent.id, event.id));
				dismissed = true;
			}

			return {
				id: reportId,
				diagnosticCaptured: Boolean(encryptedDiagnosticSnapshot ?? existingOpen?.encryptedDiagnosticSnapshot),
				dismissed,
			};
		});
	},

	async listReports(options: {
		userId: string;
		status?: "open" | "resolved" | "all" | undefined;
		reason?: MailClassificationReportReason | undefined;
	}) {
		const secret = env.ENCRYPTION_SECRET?.trim();
		const status = options.status ?? "open";
		const conditions = [eq(tables.mailClassificationReport.userId, options.userId)];
		if (status === "open") conditions.push(isNull(tables.mailClassificationReport.resolvedAt));
		if (status === "resolved") conditions.push(isNotNull(tables.mailClassificationReport.resolvedAt));
		if (options.reason) conditions.push(eq(tables.mailClassificationReport.reason, options.reason));

		const rows = await db
			.select()
			.from(tables.mailClassificationReport)
			.where(and(...conditions))
			.orderBy(desc(tables.mailClassificationReport.createdAt))
			.limit(200);

		const reportAad = `mail_classification_report:${options.userId}`;
		return await Promise.all(
			rows.map(async (row) => {
				let summary: string | null = null;
				let inboxUrl: string | null = null;
				let messageId: string | null = null;
				let provider: MailProvider | null = null;
				let diagnostic: MailDiagnosticSnapshot | null = null;

				if (secret && row.encryptedSummary) {
					try {
						summary = await decryptField(row.encryptedSummary, secret, reportAad);
					} catch {
						summary = null;
					}
				}
				if (secret && row.encryptedInboxRef) {
					try {
						const parsed = await decryptJsonField<Partial<MailInboxReference>>(
							row.encryptedInboxRef,
							secret,
							reportAad,
						);
						inboxUrl = sanitizeInboxUrl(parsed.url);
						messageId = sanitizeRfcMessageId(parsed.messageId);
						provider = parsed.provider === "gmail" || parsed.provider === "imap" ? parsed.provider : null;
					} catch {
						inboxUrl = null;
						messageId = null;
						provider = null;
					}
				}
				if (secret && row.encryptedDiagnosticSnapshot) {
					try {
						const parsed = await decryptJsonField<Partial<MailDiagnosticSnapshot>>(
							row.encryptedDiagnosticSnapshot,
							secret,
							reportAad,
						);
						diagnostic = {
							from: parsed.from ?? null,
							subject: parsed.subject ?? null,
							listId: parsed.listId ?? null,
							snippet: parsed.snippet ?? null,
						};
					} catch {
						diagnostic = null;
					}
				}

				return {
					id: row.id,
					mailSyncEventId: row.mailSyncEventId,
					reason: row.reason,
					expectedClassification: row.expectedClassification,
					correctedCompany: row.correctedCompany,
					correctedRole: row.correctedRole,
					note: row.note,
					eventSnapshot: row.eventSnapshot,
					summary,
					inboxUrl,
					messageId,
					provider,
					diagnostic,
					resolvedAt: row.resolvedAt?.toISOString() ?? null,
					createdAt: row.createdAt.toISOString(),
					updatedAt: row.updatedAt.toISOString(),
				};
			}),
		);
	},

	async setReportResolved(options: {
		userId: string;
		reportId: string;
		resolved: boolean;
		purgeDiagnostic?: boolean | undefined;
	}) {
		const resolvedAt = options.resolved ? new Date() : null;
		const [updated] = await db
			.update(tables.mailClassificationReport)
			.set({
				resolvedAt,
				...(options.purgeDiagnostic ? { encryptedDiagnosticSnapshot: null } : {}),
				updatedAt: new Date(),
			})
			.where(
				and(
					eq(tables.mailClassificationReport.id, options.reportId),
					eq(tables.mailClassificationReport.userId, options.userId),
				),
			)
			.returning({
				id: tables.mailClassificationReport.id,
				resolvedAt: tables.mailClassificationReport.resolvedAt,
			});
		if (!updated) throw new ORPCError("NOT_FOUND", { message: "Classification report not found." });
		return {
			id: updated.id,
			resolvedAt: updated.resolvedAt?.toISOString() ?? null,
		};
	},

	async deleteReport(options: { userId: string; reportId: string }) {
		const [deleted] = await db
			.delete(tables.mailClassificationReport)
			.where(
				and(
					eq(tables.mailClassificationReport.id, options.reportId),
					eq(tables.mailClassificationReport.userId, options.userId),
				),
			)
			.returning({ id: tables.mailClassificationReport.id });
		if (!deleted) throw new ORPCError("NOT_FOUND", { message: "Classification report not found." });
	},
};
