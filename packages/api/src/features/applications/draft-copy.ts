import type { ResumeData } from "@reactive-resume/schema/resume/data";
import { ORPCError } from "@orpc/client";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { db } from "@reactive-resume/db/client";
import * as tables from "@reactive-resume/db/schema";
import { injectLinkHubIntoResume } from "@reactive-resume/resume/excerpts";
import { careerProfileDataSchema } from "@reactive-resume/schema/career";
import { isLive } from "../documents/live";
import { lockUser } from "../documents/ownership";
import { linkHubService } from "../link-hub/service";
import { resumeService } from "../resume/service";
import { activeApplications } from "./access";

/** "{source} · {company}" for a copy made for a job, "{source} (copy)" without one. Older copies used " — ". */
export function suggestJobCopyName(sourceName: string, company?: string) {
	const base = sourceName.split(/ [·—] /)[0]?.trim() || sourceName;
	return (company ? `${base} · ${company}` : `${base} (copy)`).slice(0, 100);
}

export async function injectApplicationLinkHub(
	userId: string,
	applicationId: string,
	data: ResumeData,
): Promise<ResumeData> {
	if (!data || typeof data !== "object" || !("basics" in data) || !data.basics) return data;
	const mintedRef = await linkHubService.ensureApplicationRef({ userId, applicationId }).catch(() => null);
	if (!mintedRef) return data;
	return injectLinkHubIntoResume(data, {
		url: mintedRef.url,
		...(mintedRef.displayText ? { displayText: mintedRef.displayText } : {}),
		mode: mintedRef.headerMode,
	});
}

async function resolveDraftSourceResumeId(userId: string): Promise<string | null> {
	const [profileRow] = await db.select().from(tables.careerProfile).where(eq(tables.careerProfile.userId, userId));
	const { defaultResumeId } = careerProfileDataSchema.parse(profileRow?.data ?? {});
	if (defaultResumeId) {
		const [pinned] = await db
			.select({ id: tables.resume.id })
			.from(tables.resume)
			.where(and(eq(tables.resume.id, defaultResumeId), eq(tables.resume.userId, userId), isLive(tables.resume)));
		if (pinned) return pinned.id;
	}

	const [baseResume] = await db
		.select({ id: tables.resume.id })
		.from(tables.resume)
		.where(and(eq(tables.resume.userId, userId), isLive(tables.resume), isNull(tables.resume.applicationId)))
		.orderBy(desc(tables.resume.updatedAt), asc(tables.resume.id))
		.limit(1);
	if (baseResume) return baseResume.id;

	const [anyLiveResume] = await db
		.select({ id: tables.resume.id })
		.from(tables.resume)
		.where(and(eq(tables.resume.userId, userId), isLive(tables.resume)))
		.orderBy(desc(tables.resume.updatedAt), asc(tables.resume.id))
		.limit(1);
	return anyLiveResume?.id ?? null;
}

/**
 * Ensures a newly drafted (or saved without a resume) application has its own working copy of the user's default
 * base resume with the application's tracked Link Hub address injected into `basics`. LLM tailoring stays in the editor.
 */
export async function ensureApplicationDraftResume(userId: string, applicationId: string): Promise<string | null> {
	const [application] = await db
		.select({
			id: tables.application.id,
			company: tables.application.company,
			status: tables.application.status,
			resumeId: tables.application.resumeId,
			sentResumeVersionId: tables.application.sentResumeVersionId,
		})
		.from(tables.application)
		.where(and(eq(tables.application.id, applicationId), activeApplications(userId)));
	if (!application) return null;
	if (application.status !== "saved" || application.sentResumeVersionId) return application.resumeId;
	if (application.resumeId) {
		await linkHubService.ensureApplicationRef({ userId, applicationId }).catch(() => null);
		return application.resumeId;
	}

	const sourceResumeId = await resolveDraftSourceResumeId(userId);
	if (!sourceResumeId) {
		await linkHubService.ensureApplicationRef({ userId, applicationId }).catch(() => null);
		return null;
	}

	const source = await resumeService.getById({ id: sourceResumeId, userId }).catch(() => null);
	if (!source) return null;

	const data = await injectApplicationLinkHub(userId, applicationId, source.data);
	const name = suggestJobCopyName(source.name, application.company);

	for (let attempt = 0; attempt < 3; attempt++) {
		try {
			return await resumeService.create({
				userId,
				name,
				tags: source.tags,
				locale: source.data.metadata.page.locale as never,
				data,
				aiOperationIds: source.aiOperationIds,
				inTransaction: async (tx, copyId) => {
					await lockUser(tx, userId);
					const [current] = await tx
						.select({
							status: tables.application.status,
							resumeId: tables.application.resumeId,
							sentResumeVersionId: tables.application.sentResumeVersionId,
						})
						.from(tables.application)
						.where(and(eq(tables.application.id, applicationId), activeApplications(userId)));
					if (!current || current.status !== "saved" || current.sentResumeVersionId || current.resumeId) {
						throw new ORPCError("ALREADY_DRAFTED", { data: { resumeId: current?.resumeId ?? null } });
					}
					await tx.update(tables.resume).set({ applicationId }).where(eq(tables.resume.id, copyId));
					await tx.update(tables.application).set({ resumeId: copyId }).where(eq(tables.application.id, applicationId));
				},
			});
		} catch (error) {
			if (error instanceof ORPCError && error.code === "ALREADY_DRAFTED") {
				return (error.data as { resumeId?: string | null } | undefined)?.resumeId ?? null;
			}
			if (error instanceof ORPCError && error.code === "RESUME_SLUG_ALREADY_EXISTS") {
				const [current] = await db
					.select({ resumeId: tables.application.resumeId })
					.from(tables.application)
					.where(and(eq(tables.application.id, applicationId), activeApplications(userId)));
				if (current?.resumeId) return current.resumeId;
				continue;
			}
			throw error;
		}
	}
	return null;
}
