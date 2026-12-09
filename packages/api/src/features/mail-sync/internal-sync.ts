import type { GmailEncryptedCredentials, ImapEncryptedCredentials } from "./service";
import type { MailClassification } from "@reactive-resume/db/schema";
import type { ApplicationStatus, ApplicationTimelineEntry } from "@reactive-resume/schema/applications/data";
import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import z from "zod";
import { db } from "@reactive-resume/db/client";
import * as tables from "@reactive-resume/db/schema";
import { env } from "@reactive-resume/env/server";
import { decryptField, decryptJsonField, encryptField } from "@reactive-resume/utils/field-crypto";
import { generateId } from "@reactive-resume/utils/string";

const COMPANY_SUFFIXES =
	/\b(?:inc|incorporated|llc|ltd|limited|corp|corporation|co|company|technologies|labs|group|holdings)\b/gi;

export function normalizeCompanySlug(value: string): string {
	return value
		.toLowerCase()
		.replace(COMPANY_SUFFIXES, " ")
		.replaceAll(/[^a-z0-9]+/g, "")
		.trim();
}

export type CandidateApplicationForMatch = {
	id: string;
	company: string;
	role: string;
	status: ApplicationStatus;
	sourceUrl: string | null;
	updatedAt: Date;
};

export type IncomingClassifiedMailEvent = {
	mailConnectionId: string;
	providerMessageId: string;
	classification: Exclude<MailClassification, "unmatched_receipt">;
	detectedCompany?: string | null | undefined;
	detectedRole?: string | null | undefined;
	senderDomain?: string | null | undefined;
	summary?: string | null | undefined;
	confidence: number;
	receivedAtIso: string;
};

/**
 * Matches a classified recruitment email against a user's non-trashed applications,
 * prioritizing `saved` (Draft) cards on `application_received` confirmation emails
 * and active (`applied` / `screening` / `interview`) cards on rejections & inquiries.
 */
export function matchEmailToApplication(
	candidates: readonly CandidateApplicationForMatch[],
	event: Pick<IncomingClassifiedMailEvent, "classification" | "detectedCompany" | "detectedRole" | "senderDomain">,
): CandidateApplicationForMatch | null {
	const targetCompanySlug = normalizeCompanySlug(event.detectedCompany ?? "");
	const domainRoot =
		(event.senderDomain ?? "")
			.toLowerCase()
			.replace(/^(?:mail|jobs|careers|talent|recruiting|no-reply|noreply)\./, "")
			.split(".")[0]
			?.replaceAll(/[^a-z0-9]+/g, "") ?? "";

	// Generic ATS sender domains don't uniquely identify an employer on their own.
	const GENERIC_ATS_ROOTS = new Set([
		"greenhouse",
		"lever",
		"ashbyhq",
		"myworkday",
		"myworkdayjobs",
		"workday",
		"icims",
		"smartrecruiters",
		"jobvite",
		"bamboohr",
		"workable",
		"hackerrank",
		"codesignal",
		"codility",
		"gmail",
		"google",
	]);
	const usableDomainSlug = GENERIC_ATS_ROOTS.has(domainRoot) ? "" : domainRoot;

	if (!targetCompanySlug && !usableDomainSlug) return null;

	const roleTokens = new Set(
		(event.detectedRole ?? "")
			.toLowerCase()
			.split(/[^a-z0-9]+/)
			.filter((token) => token.length >= 3),
	);

	let best: { app: CandidateApplicationForMatch; score: number } | null = null;
	for (const candidate of candidates) {
		// Never mutate already-closed applications automatically.
		if (candidate.status === "closed") continue;

		const appCompanySlug = normalizeCompanySlug(candidate.company);
		if (!appCompanySlug) continue;

		let companyScore = 0;
		if (targetCompanySlug && appCompanySlug === targetCompanySlug) {
			companyScore = 30;
		} else if (
			targetCompanySlug &&
			targetCompanySlug.length >= 4 &&
			(appCompanySlug.includes(targetCompanySlug) || targetCompanySlug.includes(appCompanySlug))
		) {
			companyScore = 20;
		} else if (usableDomainSlug && usableDomainSlug.length >= 4 && appCompanySlug === usableDomainSlug) {
			companyScore = 18;
		}

		if (companyScore === 0) continue;

		let stageBonus = 0;
		if (event.classification === "application_received") {
			// Confirmation emails are meant to promote Studio Drafts (`saved` -> `applied`) first.
			stageBonus = candidate.status === "saved" ? 12 : 4;
		} else {
			// Rejections and inquiries target already-submitted applications first, then drafts if user forgot to mark applied.
			stageBonus = candidate.status !== "saved" ? 10 : 3;
		}

		let roleBonus = 0;
		if (roleTokens.size > 0) {
			const candidateRoleLower = candidate.role.toLowerCase();
			for (const token of roleTokens) {
				if (candidateRoleLower.includes(token)) roleBonus += 4;
			}
		}

		const total = companyScore + stageBonus + Math.min(16, roleBonus);
		if (!best || total > best.score || (total === best.score && candidate.updatedAt > best.app.updatedAt)) {
			best = { app: candidate, score: total };
		}
	}

	return best?.app ?? null;
}

export type TransitionPlan =
	| {
			kind: "update_application";
			nextStatus: ApplicationStatus;
			closedReason: "not-selected" | null;
			setSubmittedAt: boolean;
			isInquiryAlert: boolean;
			timelineNote: string;
	  }
	| {
			kind: "unmatched_receipt";
	  }
	| {
			kind: "record_only";
	  };

export function computeApplicationTransition(
	matched: CandidateApplicationForMatch | null,
	event: Pick<IncomingClassifiedMailEvent, "classification" | "summary" | "detectedCompany">,
): TransitionPlan {
	if (!matched) {
		if (event.classification === "application_received" && event.detectedCompany?.trim()) {
			return { kind: "unmatched_receipt" };
		}
		return { kind: "record_only" };
	}

	const summarySuffix = event.summary?.trim() ? `: ${event.summary.trim()}` : "";

	switch (event.classification) {
		case "application_received": {
			if (matched.status === "saved") {
				return {
					kind: "update_application",
					nextStatus: "applied",
					closedReason: null,
					setSubmittedAt: true,
					isInquiryAlert: false,
					timelineNote: `Application receipt confirmed via email${summarySuffix}`,
				};
			}
			return { kind: "record_only" };
		}
		case "rejection": {
			return {
				kind: "update_application",
				nextStatus: "closed",
				closedReason: "not-selected",
				setSubmittedAt: false,
				isInquiryAlert: false,
				timelineNote: `Rejection email detected automatically${summarySuffix}`,
			};
		}
		case "pre_screen":
		case "coding_challenge": {
			const nextStatus: ApplicationStatus =
				matched.status === "interview" || matched.status === "offer" ? matched.status : "screening";
			const label =
				event.classification === "coding_challenge"
					? "Coding challenge / assessment requested"
					: "Pre-screening inquiry received";
			return {
				kind: "update_application",
				nextStatus,
				closedReason: null,
				setSubmittedAt: matched.status === "saved",
				isInquiryAlert: true,
				timelineNote: `${label}${summarySuffix}`,
			};
		}
		case "interview_invite": {
			const nextStatus: ApplicationStatus = matched.status === "offer" ? "offer" : "interview";
			return {
				kind: "update_application",
				nextStatus,
				closedReason: null,
				setSubmittedAt: matched.status === "saved",
				isInquiryAlert: true,
				timelineNote: `Interview invitation received${summarySuffix}`,
			};
		}
	}
}

export const internalMailEventsBatchSchema = z.object({
	connectionId: z.string().min(1),
	newSyncCursor: z.string().max(512).nullish(),
	backfillCompleted: z.boolean().optional(),
	syncError: z.string().max(500).nullish(),
	reauthRequired: z.boolean().optional(),
	events: z
		.array(
			z.object({
				mailConnectionId: z.string().min(1),
				providerMessageId: z.string().min(1).max(256),
				classification: z.enum([
					"application_received",
					"rejection",
					"pre_screen",
					"coding_challenge",
					"interview_invite",
				]),
				detectedCompany: z.string().max(200).nullish(),
				detectedRole: z.string().max(200).nullish(),
				senderDomain: z.string().max(200).nullish(),
				summary: z.string().max(400).nullish(),
				confidence: z.number().int().min(0).max(100).default(90),
				receivedAtIso: z.iso.datetime({ offset: true }),
			}),
		)
		.max(100),
});

export async function listDueMailboxesForDaemon(limit = 25) {
	const secret = env.ENCRYPTION_SECRET?.trim();
	if (!secret) return [];

	const connections = await db
		.select()
		.from(tables.mailConnection)
		.where(eq(tables.mailConnection.status, "active"))
		.limit(limit);

	const out = [];
	for (const conn of connections) {
		const aad = `mail_connection:${conn.userId}`;
		try {
			const email = await decryptField(conn.encryptedEmail, secret, aad);
			const credentials =
				conn.provider === "gmail"
					? await decryptJsonField<GmailEncryptedCredentials>(conn.encryptedCredentials, secret, aad)
					: await decryptJsonField<ImapEncryptedCredentials>(conn.encryptedCredentials, secret, aad);
			const activeApps = await db
				.select({
					id: tables.application.id,
					company: tables.application.company,
					role: tables.application.role,
					status: tables.application.status,
				})
				.from(tables.application)
				.where(and(eq(tables.application.userId, conn.userId), isNull(tables.application.trashedAt)));

			out.push({
				connectionId: conn.id,
				userId: conn.userId,
				provider: conn.provider,
				email,
				credentials,
				googleClientId: conn.provider === "gmail" ? (env.GOOGLE_CLIENT_ID ?? null) : null,
				googleClientSecret: conn.provider === "gmail" ? (env.GOOGLE_CLIENT_SECRET ?? null) : null,
				syncCursor: conn.syncCursor,
				lookbackDays: conn.backfillRequestedDays ?? conn.lookbackDays,
				isBackfill: conn.backfillRequestedDays !== null,
				knownTargets: activeApps.filter((a) => a.status !== "closed"),
			});
		} catch {
			await db
				.update(tables.mailConnection)
				.set({ status: "reauth_required", lastError: "Stored mailbox credentials could not be decrypted." })
				.where(eq(tables.mailConnection.id, conn.id));
		}
	}
	return out;
}

export async function ingestDaemonMailEvents(input: z.infer<typeof internalMailEventsBatchSchema>) {
	const [conn] = await db
		.select()
		.from(tables.mailConnection)
		.where(eq(tables.mailConnection.id, input.connectionId))
		.limit(1);
	if (!conn) return { processed: 0, alerts: [] as Array<{ userId: string; title: string; url: string }> };

	const now = new Date();
	if (input.syncError || input.reauthRequired) {
		await db
			.update(tables.mailConnection)
			.set({
				status: input.reauthRequired ? "reauth_required" : conn.status,
				lastError: input.syncError ?? "Authentication expired",
				lastSyncedAt: now,
				updatedAt: now,
			})
			.where(eq(tables.mailConnection.id, conn.id));
		return { processed: 0, alerts: [] as Array<{ userId: string; title: string; url: string }> };
	}

	const secret = env.ENCRYPTION_SECRET?.trim() ?? "";
	const userApps = await db
		.select({
			id: tables.application.id,
			company: tables.application.company,
			role: tables.application.role,
			status: tables.application.status,
			sourceUrl: tables.application.sourceUrl,
			activity: tables.application.activity,
			submittedAt: tables.application.submittedAt,
			updatedAt: tables.application.updatedAt,
		})
		.from(tables.application)
		.where(and(eq(tables.application.userId, conn.userId), isNull(tables.application.trashedAt)));

	let processed = 0;
	const alerts: Array<{ userId: string; title: string; url: string }> = [];

	for (const event of input.events) {
		const providerMessageHash = createHash("sha256")
			.update(`${conn.userId}:${conn.provider}:${event.providerMessageId}`)
			.digest("hex");

		const [alreadySeen] = await db
			.select({ id: tables.mailSyncEvent.id })
			.from(tables.mailSyncEvent)
			.where(eq(tables.mailSyncEvent.providerMessageHash, providerMessageHash))
			.limit(1);
		if (alreadySeen) continue;

		const matched = matchEmailToApplication(userApps, event);
		const plan = computeApplicationTransition(matched, event);
		const receivedAt = new Date(event.receivedAtIso);
		const encryptedSummary =
			event.summary?.trim() && secret
				? await encryptField(event.summary.trim(), secret, `mail_sync_event:${conn.userId}`)
				: null;

		if (plan.kind === "update_application" && matched) {
			const fullMatched = userApps.find((a) => a.id === matched.id);
			const nextActivity: ApplicationTimelineEntry[] = [...(fullMatched?.activity ?? [])];
			if (fullMatched?.status !== plan.nextStatus) {
				nextActivity.push({
					id: generateId(),
					type: "stage",
					at: receivedAt,
					stage: plan.nextStatus,
					...(plan.closedReason ? { closedReason: plan.closedReason } : {}),
					canonicalTransition: true,
				});
			}
			nextActivity.push({
				id: generateId(),
				type: "note",
				at: receivedAt,
				text: plan.timelineNote,
			});

			await db.transaction(async (tx) => {
				await tx
					.update(tables.application)
					.set({
						status: plan.nextStatus,
						...(plan.closedReason ? { closedReason: plan.closedReason } : {}),
						...(plan.setSubmittedAt && !fullMatched?.submittedAt
							? { appliedAt: receivedAt, submittedAt: receivedAt }
							: {}),
						activity: nextActivity,
						updatedAt: now,
					})
					.where(eq(tables.application.id, matched.id));

				await tx.insert(tables.mailSyncEvent).values({
					userId: conn.userId,
					mailConnectionId: conn.id,
					applicationId: matched.id,
					providerMessageHash,
					classification: event.classification,
					detectedCompany: event.detectedCompany ?? matched.company,
					detectedRole: event.detectedRole ?? matched.role,
					encryptedSummary,
					confidence: event.confidence,
					requiresConfirmation: false,
					emailReceivedAt: receivedAt,
				});
			});

			// Keep in-memory candidate stage fresh for subsequent messages in the same sync batch.
			if (fullMatched) {
				fullMatched.status = plan.nextStatus;
				fullMatched.activity = nextActivity;
			}

			if (plan.isInquiryAlert) {
				alerts.push({
					userId: conn.userId,
					title: `${matched.company}: ${plan.timelineNote}`,
					url: `${env.APP_URL.replace(/\/$/, "")}/dashboard/applications/${matched.id}`,
				});
			}
			processed++;
		} else if (plan.kind === "unmatched_receipt") {
			await db.insert(tables.mailSyncEvent).values({
				userId: conn.userId,
				mailConnectionId: conn.id,
				applicationId: null,
				providerMessageHash,
				classification: "unmatched_receipt",
				detectedCompany: event.detectedCompany ?? null,
				detectedRole: event.detectedRole ?? null,
				encryptedSummary,
				confidence: event.confidence,
				requiresConfirmation: true,
				emailReceivedAt: receivedAt,
			});
			processed++;
		} else {
			await db.insert(tables.mailSyncEvent).values({
				userId: conn.userId,
				mailConnectionId: conn.id,
				applicationId: matched?.id ?? null,
				providerMessageHash,
				classification: event.classification,
				detectedCompany: event.detectedCompany ?? null,
				detectedRole: event.detectedRole ?? null,
				encryptedSummary,
				confidence: event.confidence,
				requiresConfirmation: false,
				emailReceivedAt: receivedAt,
			});
			processed++;
		}
	}

	await db
		.update(tables.mailConnection)
		.set({
			...(input.newSyncCursor ? { syncCursor: input.newSyncCursor } : {}),
			...(input.backfillCompleted ? { backfillRequestedDays: null, backfillCompletedAt: now } : {}),
			lastSyncedAt: now,
			lastError: null,
			updatedAt: now,
		})
		.where(eq(tables.mailConnection.id, conn.id));

	return { processed, alerts };
}
