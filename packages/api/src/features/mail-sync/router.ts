import z from "zod";
import { evaluateGmailConnectGate } from "@reactive-resume/auth/gmail-gate";
import {
	MAIL_CLASSIFICATIONS,
	MAIL_CLASSIFICATION_REPORT_REASONS,
	MAIL_CLASSIFIER_STAGES,
	MAIL_EXPECTED_CLASSIFICATIONS,
} from "@reactive-resume/db/schema";
import { env } from "@reactive-resume/env/server";
import { adminProcedure, protectedProcedure } from "../../context";
import { mailClassificationReportService } from "./reports";
import { mailSyncService } from "./service";

const lookbackDaysSchema = z.union([z.literal(7), z.literal(30), z.literal(90)]);
const mailProviderSchema = z.enum(["gmail", "imap"]);

const mailEventLinkFields = {
	inboxUrl: z.string().nullable(),
	messageId: z.string().nullable(),
	provider: mailProviderSchema.nullable(),
};

const mailReportReasonSchema = z.enum(MAIL_CLASSIFICATION_REPORT_REASONS);
const mailExpectedClassificationSchema = z.enum(MAIL_EXPECTED_CLASSIFICATIONS);
const mailClassificationReportOutputSchema = z.object({
	id: z.string(),
	mailSyncEventId: z.string().nullable(),
	reason: mailReportReasonSchema,
	expectedClassification: mailExpectedClassificationSchema.nullable(),
	correctedCompany: z.string().nullable(),
	correctedRole: z.string().nullable(),
	note: z.string(),
	eventSnapshot: z.object({
		classification: z.enum(MAIL_CLASSIFICATIONS),
		detectedCompany: z.string().nullable(),
		detectedRole: z.string().nullable(),
		confidence: z.number(),
		scheduledAt: z.string().nullable(),
		durationMinutes: z.number().nullable(),
		emailReceivedAt: z.string(),
		applicationId: z.string().nullable(),
		classifierTrace: z
			.object({
				senderDomain: z.string().nullable().optional(),
				stage: z.enum(MAIL_CLASSIFIER_STAGES).nullable().optional(),
				ruleId: z.string().nullable().optional(),
			})
			.nullable(),
	}),
	summary: z.string().nullable(),
	...mailEventLinkFields,
	diagnostic: z
		.object({
			from: z.string().nullable(),
			subject: z.string().nullable(),
			listId: z.string().nullable(),
			snippet: z.string().nullable(),
		})
		.nullable(),
	resolvedAt: z.string().nullable(),
	createdAt: z.string(),
	updatedAt: z.string(),
});

export const mailSyncRouter = {
	pushStatus: protectedProcedure
		.route({
			method: "POST",
			path: "/mail-sync/push/status",
			tags: ["Mail Sync"],
			operationId: "browserPushStatus",
			summary: "Check this account's browser push subscription",
		})
		.input(z.object({ endpoint: z.url({ protocol: /^https$/ }).max(2048) }))
		.output(z.object({ registered: z.boolean() }))
		.handler(({ context, input }) => mailSyncService.pushStatus(context.user.id, input.endpoint)),
	integrationStatus: protectedProcedure
		.route({
			method: "GET",
			path: "/mail-sync/integration-status",
			tags: ["Mail Sync"],
			operationId: "mailIntegrationStatus",
			summary: "Check available mail integrations",
		})
		.input(z.object({}).optional())
		.output(
			z.object({
				gmailConnectAllowed: z.boolean(),
				imapAllowed: z.boolean(),
				errorFlaggingAllowed: z.boolean(),
			}),
		)
		.handler(({ context }) => {
			const role = (context.user as { role?: string | null }).role ?? null;
			return {
				gmailConnectAllowed:
					Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.ENCRYPTION_SECRET) &&
					evaluateGmailConnectGate({ email: context.user.email, role }).allowed,
				imapAllowed: Boolean(env.ENCRYPTION_SECRET),
				errorFlaggingAllowed: role === "admin",
			};
		}),
	recentInquiries: protectedProcedure
		.route({
			method: "GET",
			path: "/mail-sync/inquiries",
			tags: ["Mail Sync"],
			operationId: "recentMailInquiries",
			summary: "List actionable recruitment inquiries",
		})
		.input(z.object({}).optional())
		.output(
			z.array(
				z.object({
					id: z.string(),
					applicationId: z.string().nullable(),
					classification: z.string(),
					detectedCompany: z.string().nullable(),
					detectedRole: z.string().nullable(),
					summary: z.string().nullable(),
					...mailEventLinkFields,
					scheduledAt: z.string().nullable(),
					durationMinutes: z.number().nullable(),
					handledAt: z.string().nullable(),
					emailReceivedAt: z.string(),
				}),
			),
		)
		.handler(({ context }) => mailSyncService.recentInquiries(context.user.id)),

	upcomingEvents: protectedProcedure
		.route({
			method: "GET",
			path: "/mail-sync/upcoming-events",
			tags: ["Mail Sync"],
			operationId: "upcomingMailEvents",
			summary: "List upcoming calendar-timed recruitment email events",
		})
		.input(z.object({}).optional())
		.output(
			z.array(
				z.object({
					id: z.string(),
					applicationId: z.string().nullable(),
					classification: z.string(),
					detectedCompany: z.string().nullable(),
					detectedRole: z.string().nullable(),
					summary: z.string().nullable(),
					...mailEventLinkFields,
					scheduledAt: z.string(),
					durationMinutes: z.number(),
					emailReceivedAt: z.string(),
				}),
			),
		)
		.handler(({ context }) => mailSyncService.upcomingEvents(context.user.id)),

	applicationEvents: protectedProcedure
		.route({
			method: "GET",
			path: "/mail-sync/applications/{applicationId}/events",
			tags: ["Mail Sync"],
			operationId: "applicationMailEvents",
			summary: "List classified email events and inbox links for an application",
		})
		.input(z.object({ applicationId: z.string().min(1) }))
		.output(
			z.array(
				z.object({
					id: z.string(),
					applicationId: z.string().nullable(),
					classification: z.string(),
					detectedCompany: z.string().nullable(),
					detectedRole: z.string().nullable(),
					summary: z.string().nullable(),
					...mailEventLinkFields,
					scheduledAt: z.string().nullable(),
					durationMinutes: z.number().nullable(),
					handledAt: z.string().nullable(),
					confirmedAt: z.string().nullable(),
					emailReceivedAt: z.string(),
				}),
			),
		)
		.handler(({ context, input }) =>
			mailSyncService.applicationEvents({ userId: context.user.id, applicationId: input.applicationId }),
		),

	setEventHandled: protectedProcedure
		.route({
			method: "POST",
			path: "/mail-sync/events/{eventId}/handled",
			tags: ["Mail Sync"],
			operationId: "setMailEventHandled",
			summary: "Mark or unmark a recruitment email event as handled",
		})
		.input(z.object({ eventId: z.string().min(1), handled: z.boolean() }))
		.output(z.object({ id: z.string(), handledAt: z.string().nullable() }))
		.handler(({ context, input }) =>
			mailSyncService.setEventHandled({
				userId: context.user.id,
				eventId: input.eventId,
				handled: input.handled,
			}),
		),
	listConnections: protectedProcedure
		.route({
			method: "GET",
			path: "/mail-sync/connections",
			tags: ["Mail Sync"],
			operationId: "listMailConnections",
			summary: "List connected Gmail and IMAP mailboxes",
			description: "Returns connected recruitment-tracking mailboxes and their sync status.",
		})
		.input(z.object({}).optional())
		.output(
			z.array(
				z.object({
					id: z.string(),
					provider: z.enum(["gmail", "imap"]),
					email: z.string(),
					status: z.enum(["active", "reauth_required", "paused"]),
					lookbackDays: z.number(),
					backfillRequestedDays: z.number().nullable(),
					lastSyncedAt: z.string().nullable(),
					lastError: z.string().nullable(),
				}),
			),
		)
		.handler(({ context }) => mailSyncService.listConnections(context.user.id)),

	createGmailConnectUrl: protectedProcedure
		.route({
			method: "POST",
			path: "/mail-sync/gmail/connect-url",
			tags: ["Mail Sync"],
			operationId: "createGmailConnectUrl",
			summary: "Start incremental Gmail read-only OAuth connection",
			description:
				"Evaluates the Gmail 100-user quota gate and returns a signed Google OAuth authorization URL requesting `gmail.readonly`.",
		})
		.input(z.object({ lookbackDays: lookbackDaysSchema.optional() }))
		.output(z.object({ url: z.string() }))
		.handler(({ context, input }) =>
			mailSyncService.createGmailConnectUrl({
				userId: context.user.id,
				userEmail: context.user.email,
				userRole: (context.user as { role?: string | null }).role ?? null,
				lookbackDays: input.lookbackDays,
			}),
		),

	connectImap: protectedProcedure
		.route({
			method: "POST",
			path: "/mail-sync/imap/connections",
			tags: ["Mail Sync"],
			operationId: "connectImapMailbox",
			summary: "Connect an IMAP mailbox for automatic status tracking",
			description:
				"Encrypts IMAP host and app-password credentials using AES-256-GCM and registers the mailbox for sync.",
		})
		.input(
			z.object({
				email: z.email(),
				host: z.string().trim().min(3).max(253),
				port: z.number().int().min(1).max(65535).optional(),
				username: z.string().trim().min(1).max(256),
				password: z.string().min(1).max(512),
				tls: z.boolean().optional(),
				lookbackDays: lookbackDaysSchema.optional(),
			}),
		)
		.output(
			z.object({
				id: z.string(),
				provider: z.enum(["gmail", "imap"]),
				email: z.string(),
				status: z.enum(["active", "reauth_required", "paused"]),
				lookbackDays: z.number(),
				lastSyncedAt: z.string().nullable(),
				lastError: z.string().nullable(),
			}),
		)
		.handler(({ context, input }) => mailSyncService.connectImap({ ...input, userId: context.user.id })),

	requestBackfill: protectedProcedure
		.route({
			method: "POST",
			path: "/mail-sync/connections/{connectionId}/backfill",
			tags: ["Mail Sync"],
			operationId: "requestMailBackfill",
			summary: "Request a 30- or 90-day historical email backfill",
			description: "Queues a one-time 30-day or 90-day recruitment email backfill on the next daemon tick.",
		})
		.input(z.object({ connectionId: z.string().min(1), days: z.union([z.literal(30), z.literal(90)]) }))
		.output(z.object({ id: z.string(), backfillRequestedDays: z.number() }))
		.handler(({ context, input }) =>
			mailSyncService.requestBackfill({
				userId: context.user.id,
				connectionId: input.connectionId,
				days: input.days,
			}),
		),

	disconnect: protectedProcedure
		.route({
			method: "DELETE",
			path: "/mail-sync/connections/{connectionId}",
			tags: ["Mail Sync"],
			operationId: "disconnectMailbox",
			summary: "Disconnect a mailbox and revoke stored tokens",
			description:
				"Revokes Google OAuth refresh tokens where applicable and permanently deletes encrypted credentials.",
		})
		.input(z.object({ connectionId: z.string().min(1) }))
		.output(z.void())
		.handler(async ({ context, input }) => {
			await mailSyncService.disconnect({ userId: context.user.id, connectionId: input.connectionId });
		}),

	pendingConfirmations: protectedProcedure
		.route({
			method: "GET",
			path: "/mail-sync/pending-confirmations",
			tags: ["Mail Sync"],
			operationId: "listPendingMailConfirmations",
			summary: "List unmatched quick-apply receipt emails awaiting 1-click confirmation",
			description: "Returns detected 'Thank you for applying' emails that did not match an existing Studio Draft.",
		})
		.input(z.object({}).optional())
		.output(
			z.array(
				z.object({
					id: z.string(),
					classification: z.string(),
					detectedCompany: z.string().nullable(),
					detectedRole: z.string().nullable(),
					summary: z.string().nullable(),
					...mailEventLinkFields,
					emailReceivedAt: z.string(),
				}),
			),
		)
		.handler(({ context }) => mailSyncService.listPendingConfirmations(context.user.id)),

	resolveConfirmation: protectedProcedure
		.route({
			method: "POST",
			path: "/mail-sync/pending-confirmations/{eventId}",
			tags: ["Mail Sync"],
			operationId: "resolvePendingMailConfirmation",
			summary: "Confirm or dismiss a detected quick-apply receipt",
			description: "Creates an Applied tracker entry from an unmatched receipt email or dismisses the prompt.",
		})
		.input(z.object({ eventId: z.string().min(1), action: z.enum(["track", "dismiss"]) }))
		.output(z.object({ action: z.enum(["tracked", "dismissed"]), applicationId: z.string().nullable() }))
		.handler(({ context, input }) =>
			mailSyncService.resolvePendingConfirmation({
				userId: context.user.id,
				eventId: input.eventId,
				action: input.action,
			}),
		),

	vapidPublicKey: protectedProcedure
		.route({
			method: "GET",
			path: "/mail-sync/push/vapid-key",
			tags: ["Mail Sync"],
			operationId: "getVapidPublicKey",
			summary: "Get VAPID public key for Browser Web Push alerts",
			description: "Returns the server's VAPID public key for inquiry alerts, or null when Web Push is not configured.",
		})
		.input(z.object({}).optional())
		.output(z.object({ publicKey: z.string().nullable() }))
		.handler(() => ({
			publicKey: env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT ? env.VAPID_PUBLIC_KEY : null,
		})),

	registerPush: protectedProcedure
		.route({
			method: "POST",
			path: "/mail-sync/push/subscriptions",
			tags: ["Mail Sync"],
			operationId: "registerWebPushSubscription",
			summary: "Register a Browser Web Push subscription for inquiry alerts",
			description: "Encrypts and saves the browser PushSubscription endpoint and ECDH keys.",
		})
		.input(
			z.object({
				endpoint: z.url({ protocol: /^https$/ }),
				p256dh: z.string().min(1).max(256),
				auth: z.string().min(1).max(128),
			}),
		)
		.output(z.object({ registered: z.boolean() }))
		.handler(({ context, input }) => mailSyncService.registerPushSubscription({ ...input, userId: context.user.id })),

	unregisterPush: protectedProcedure
		.route({
			method: "DELETE",
			path: "/mail-sync/push/subscriptions",
			tags: ["Mail Sync"],
			operationId: "unregisterWebPushSubscription",
			summary: "Remove a Browser Web Push subscription",
			description: "Deletes an encrypted Browser Web Push subscription.",
		})
		.input(z.object({ endpoint: z.url({ protocol: /^https$/ }) }))
		.output(z.object({ removed: z.boolean() }))
		.handler(({ context, input }) =>
			mailSyncService.removePushSubscription({ userId: context.user.id, endpoint: input.endpoint }),
		),

	reportMisclassification: adminProcedure
		.route({
			method: "POST",
			path: "/mail-sync/events/{eventId}/report",
			tags: ["Mail Sync"],
			operationId: "reportMailMisclassification",
			summary: "Flag an email classification error for operator review",
			description:
				"Records an operator-flagged classification or extraction error against a mail event, capturing an encrypted metadata-only header and snippet preview when available.",
		})
		.input(
			z.object({
				eventId: z.string().min(1),
				reason: mailReportReasonSchema,
				expectedClassification: mailExpectedClassificationSchema.nullish(),
				correctedCompany: z.string().trim().max(200).nullish(),
				correctedRole: z.string().trim().max(200).nullish(),
				note: z.string().trim().max(2000).default(""),
				dismissEvent: z.boolean().optional(),
			}),
		)
		.output(z.object({ id: z.string(), diagnosticCaptured: z.boolean(), dismissed: z.boolean() }))
		.handler(({ context, input }) =>
			mailClassificationReportService.reportMisclassification({
				userId: context.user.id,
				eventId: input.eventId,
				reason: input.reason,
				expectedClassification: input.expectedClassification,
				correctedCompany: input.correctedCompany,
				correctedRole: input.correctedRole,
				note: input.note,
				dismissEvent: input.dismissEvent,
			}),
		),

	listMisclassificationReports: adminProcedure
		.route({
			method: "GET",
			path: "/mail-sync/reports",
			tags: ["Mail Sync"],
			operationId: "listMailMisclassificationReports",
			summary: "List flagged email classification reports for holistic review",
		})
		.input(
			z
				.object({
					status: z.enum(["open", "resolved", "all"]).default("open"),
					reason: mailReportReasonSchema.optional(),
				})
				.optional(),
		)
		.output(z.array(mailClassificationReportOutputSchema))
		.handler(({ context, input }) =>
			mailClassificationReportService.listReports({
				userId: context.user.id,
				status: input?.status,
				reason: input?.reason,
			}),
		),

	resolveMisclassificationReport: adminProcedure
		.route({
			method: "PATCH",
			path: "/mail-sync/reports/{reportId}",
			tags: ["Mail Sync"],
			operationId: "resolveMailMisclassificationReport",
			summary: "Resolve or reopen a flagged email classification report",
		})
		.input(
			z.object({
				reportId: z.string().min(1),
				resolved: z.boolean(),
				purgeDiagnostic: z.boolean().optional(),
			}),
		)
		.output(z.object({ id: z.string(), resolvedAt: z.string().nullable() }))
		.handler(({ context, input }) =>
			mailClassificationReportService.setReportResolved({
				userId: context.user.id,
				reportId: input.reportId,
				resolved: input.resolved,
				purgeDiagnostic: input.purgeDiagnostic,
			}),
		),

	deleteMisclassificationReport: adminProcedure
		.route({
			method: "DELETE",
			path: "/mail-sync/reports/{reportId}",
			tags: ["Mail Sync"],
			operationId: "deleteMailMisclassificationReport",
			summary: "Delete a flagged email classification report",
		})
		.input(z.object({ reportId: z.string().min(1) }))
		.output(z.void())
		.handler(async ({ context, input }) => {
			await mailClassificationReportService.deleteReport({ userId: context.user.id, reportId: input.reportId });
		}),
};
