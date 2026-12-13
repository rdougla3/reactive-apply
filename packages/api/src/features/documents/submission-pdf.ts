import type { LinkHubHeaderInjection, TailoringMode } from "@reactive-resume/resume/excerpts";
import type { CoverLetterContent } from "@reactive-resume/schema/cover-letter/data";
import type { ResumeData } from "@reactive-resume/schema/resume/data";
import { ORPCError } from "@orpc/server";
import { and, eq } from "drizzle-orm";
import z from "zod";
import { db } from "@reactive-resume/db/client";
import * as tables from "@reactive-resume/db/schema";
import { env } from "@reactive-resume/env/server";
import { fitResumeExcerptsToPageBudget, injectLinkHubIntoBasics } from "@reactive-resume/resume/excerpts";
import { getResumeExportData } from "@reactive-resume/resume/export-sections";
import { getExportFileName } from "@reactive-resume/utils/file";
import { contentDisposition } from "@reactive-resume/utils/http";
import { activeApplications } from "../applications/access";
import { coverLetterService } from "../cover-letters/service";
import { linkHubService } from "../link-hub/service";
import { resumeService } from "../resume/service";
import { letterExportData } from "./exports";

const submissionPdfModeSchema = z.enum(["combined", "cover-letter", "resume"]);
export type SubmissionPdfMode = z.infer<typeof submissionPdfModeSchema>;

export const submissionPdfInputSchema = z.object({
	id: z.string().min(1).describe("The ID of the job application to compile a submission PDF for."),
	mode: submissionPdfModeSchema.default("combined"),
	tailoringMode: z.enum(["modular_excerpts", "whole_resume_header_only"]).optional(),
	headlineOverride: z.string().trim().max(240).optional(),
	includeLinkHub: z.boolean().default(true),
	manualIncludeIds: z.array(z.string().min(1)).max(100).optional(),
	manualExcludeIds: z.array(z.string().min(1)).max(100).optional(),
});

export type SubmissionPdfInput = z.infer<typeof submissionPdfInputSchema>;

export type RenderPdfBytesFn = (data: ResumeData, includeCoverLetterHeader: boolean) => Promise<Uint8Array>;

async function defaultRenderPdfBytes(data: ResumeData, includeCoverLetterHeader: boolean): Promise<Uint8Array> {
	const { createResumePdfFile } = await import("@reactive-resume/pdf/server");
	const file = await createResumePdfFile({
		data,
		filename: "render.pdf",
		uploadOrigin: env.APP_URL,
		renderOptions: { includeCoverLetterHeader },
	});
	return new Uint8Array(await file.arrayBuffer());
}

/**
 * Pure composition pipeline (testable without database I/O) that tailors resume excerpts
 * to a 1-page Forme budget, injects the tracked Link Hub referral URL into both Cover Letter
 * and Resume headers, and outputs either a 2-page Combined PDF or a 1-page standalone PDF.
 */
export async function composeSubmissionPdfBuffer(options: {
	mode: SubmissionPdfMode;
	jobDescription: string;
	resume?: { name: string; data: ResumeData } | null;
	letter?: (CoverLetterContent & { name: string }) | null;
	tailoringMode?: TailoringMode | undefined;
	headlineOverride?: string | undefined;
	linkHub?: LinkHubHeaderInjection | null | undefined;
	manualIncludeIds?: readonly string[] | undefined;
	manualExcludeIds?: readonly string[] | undefined;
	renderPdfBytes?: RenderPdfBytesFn;
}): Promise<{
	bytes: Uint8Array<ArrayBuffer>;
	filename: string;
	pageCount: number;
	selectedItemIds: string[];
	droppedForBudgetIds: string[];
	overflowedRequired: boolean;
}> {
	const { countPdfPages, mergePdfDocuments } = await import("@reactive-resume/pdf/merge");
	const renderPdf = options.renderPdfBytes ?? defaultRenderPdfBytes;
	const needsResume = options.mode === "combined" || options.mode === "resume";
	const needsLetter = options.mode === "combined" || options.mode === "cover-letter";

	if (needsResume && !options.resume) {
		throw new ORPCError("BAD_REQUEST", { message: "Link a resume to this application before exporting." });
	}
	if (needsLetter && !options.letter) {
		throw new ORPCError("BAD_REQUEST", { message: "Link a cover letter to this application before exporting." });
	}

	let letterBytes: Uint8Array | null = null;
	if (needsLetter && options.letter) {
		const letterAsResumeData = letterExportData(options.letter);
		if (options.linkHub) {
			letterAsResumeData.basics = injectLinkHubIntoBasics(letterAsResumeData.basics, options.linkHub);
		}
		if (options.headlineOverride?.trim()) {
			letterAsResumeData.basics.headline = options.headlineOverride.trim();
		}
		letterBytes = await renderPdf(letterAsResumeData, true);
	}

	let resumeBytes: Uint8Array | null = null;
	let selectedItemIds: string[] = [];
	let droppedForBudgetIds: string[] = [];
	let overflowedRequired = false;
	let tailoredResumeData: ResumeData | null = null;

	if (needsResume && options.resume) {
		// Cache identical visibility configurations so greedy fitting avoids redundant renders.
		const pageCache = new Map<string, number>();
		const fit = await fitResumeExcerptsToPageBudget({
			data: options.resume.data,
			jobDescription: options.jobDescription,
			mode: options.tailoringMode,
			headlineOverride: options.headlineOverride,
			linkHub: options.linkHub ?? undefined,
			manualIncludeIds: options.manualIncludeIds ? new Set(options.manualIncludeIds) : undefined,
			manualExcludeIds: options.manualExcludeIds ? new Set(options.manualExcludeIds) : undefined,
			measurePages: async (candidate) => {
				const exportReady = getResumeExportData(candidate, "resume");
				const signature = JSON.stringify(exportReady);
				const cached = pageCache.get(signature);
				if (cached !== undefined) return cached;
				const rendered = await renderPdf(exportReady, false);
				const pages = await countPdfPages(rendered);
				pageCache.set(signature, pages);
				return pages;
			},
		});

		tailoredResumeData = fit.data;
		selectedItemIds = fit.selectedItemIds;
		droppedForBudgetIds = fit.droppedForBudgetIds;
		overflowedRequired = fit.overflowedRequired;
		resumeBytes = await renderPdf(getResumeExportData(fit.data, "resume"), false);
	}

	let mergedBytes: Uint8Array;
	let filenameBase: string;
	if (options.mode === "combined" && letterBytes && resumeBytes && options.resume && tailoredResumeData) {
		mergedBytes = await mergePdfDocuments([letterBytes, resumeBytes]);
		filenameBase = `${getExportFileName({ name: options.resume.name, slug: "", data: tailoredResumeData }, "resume")}-with-cover-letter`;
	} else if (options.mode === "cover-letter" && letterBytes && options.letter) {
		mergedBytes = letterBytes;
		filenameBase = getExportFileName(
			{ name: options.letter.name, slug: "", data: letterExportData(options.letter) },
			"cover-letter",
		);
	} else if (resumeBytes && options.resume && tailoredResumeData) {
		mergedBytes = resumeBytes;
		filenameBase = getExportFileName({ name: options.resume.name, slug: "", data: tailoredResumeData }, "resume");
	} else {
		throw new ORPCError("INTERNAL_SERVER_ERROR", { message: "Unable to assemble submission PDF." });
	}

	const ownedBuffer = new Uint8Array(new ArrayBuffer(mergedBytes.byteLength));
	ownedBuffer.set(mergedBytes);
	const pageCount = await countPdfPages(ownedBuffer);

	return {
		bytes: ownedBuffer,
		filename: `${filenameBase}.pdf`,
		pageCount,
		selectedItemIds,
		droppedForBudgetIds,
		overflowedRequired,
	};
}

export async function exportApplicationSubmissionPdf(userId: string, input: SubmissionPdfInput) {
	const [appRow] = await db
		.select()
		.from(tables.application)
		.where(and(eq(tables.application.id, input.id), activeApplications(userId)))
		.limit(1);
	if (!appRow) {
		throw new ORPCError("NOT_FOUND", { message: "Application not found." });
	}

	const needsResume = input.mode === "combined" || input.mode === "resume";
	const needsLetter = input.mode === "combined" || input.mode === "cover-letter";

	if (needsResume && !appRow.resumeId) {
		throw new ORPCError("BAD_REQUEST", { message: "Select a resume on this application before exporting." });
	}
	if (needsLetter && !appRow.coverLetterId) {
		throw new ORPCError("BAD_REQUEST", { message: "Select a cover letter on this application before exporting." });
	}

	const [resume, letter, mintedRef] = await Promise.all([
		needsResume && appRow.resumeId ? resumeService.getById({ id: appRow.resumeId, userId }) : Promise.resolve(null),
		needsLetter && appRow.coverLetterId
			? coverLetterService.getById({ id: appRow.coverLetterId, userId })
			: Promise.resolve(null),
		input.includeLinkHub
			? linkHubService.ensureApplicationRef({ userId, applicationId: appRow.id })
			: Promise.resolve(null),
	]);

	const composed = await composeSubmissionPdfBuffer({
		mode: input.mode,
		jobDescription: appRow.jobDescription ?? "",
		resume: resume ? { name: resume.name, data: resume.data } : null,
		letter,
		tailoringMode: input.tailoringMode,
		headlineOverride: input.headlineOverride,
		linkHub: mintedRef
			? {
					url: mintedRef.url,
					...(mintedRef.displayText ? { displayText: mintedRef.displayText } : {}),
					mode: mintedRef.headerMode,
				}
			: null,
		manualIncludeIds: input.manualIncludeIds,
		manualExcludeIds: input.manualExcludeIds,
	});

	return {
		headers: {
			"content-disposition": contentDisposition(composed.filename),
			...(mintedRef ? { "x-link-hub-url": mintedRef.url } : {}),
			"x-page-count": String(composed.pageCount),
		},
		body: new File([composed.bytes], composed.filename, { type: "application/pdf" }),
	};
}
