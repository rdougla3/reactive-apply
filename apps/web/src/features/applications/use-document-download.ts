import { t } from "@lingui/core/macro";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { downloadWithAnchor, generateFilename } from "@reactive-resume/utils/file";
import { toastError } from "@/libs/error-message";
import { client, orpc } from "@/libs/orpc/client";

/** Downloads the current draft of a linked resume, letter, or merged Cover Letter + Resume packet as a PDF. */
export function useDocumentDownload() {
	const [downloading, setDownloading] = useState<string | null>(null);
	const queryClient = useQueryClient();
	const download = async (kind: "resume" | "letter", documentId: string, applicationId?: string | null) => {
		setDownloading(documentId);
		try {
			const { createExportFile } = await import("@/features/resume/export/use-resume-export");
			if (kind === "resume") {
				const resume = await client.resume.getById({ id: documentId });
				const resolvedAppId = applicationId ?? resume.applicationId ?? null;
				const blob = await createExportFile(resume, "pdf", "resume", { applicationId: resolvedAppId });
				if (resolvedAppId) void queryClient.invalidateQueries({ queryKey: orpc.linkHub.key() });
				downloadWithAnchor(blob, generateFilename(resume.name, "pdf"));
			} else {
				const letter = await client.coverLetters.getById({ id: documentId });
				const { createLetterWordsForLocale, letterPageData } = await import("@/features/letters/compose");
				const words = await createLetterWordsForLocale(letter.style.metadata.page.locale);
				const data = letterPageData(letter, words);
				const resolvedAppId = applicationId ?? letter.sourceApplicationId ?? null;
				const blob = await createExportFile({ name: letter.name, slug: "", data }, "pdf", "cover-letter", {
					includeCoverLetterHeader: true,
					applicationId: resolvedAppId,
				});
				if (resolvedAppId) void queryClient.invalidateQueries({ queryKey: orpc.linkHub.key() });
				downloadWithAnchor(blob, generateFilename(letter.name, "pdf"));
			}
		} catch (error) {
			toastError(error, t`Couldn't generate the PDF. Try again.`);
		} finally {
			setDownloading(null);
		}
	};

	const downloadCombined = async (resumeId: string, coverLetterId: string, applicationId?: string | null) => {
		setDownloading("combined");
		try {
			const [
				{ createExportFile, getExportFileName },
				{ createLetterWordsForLocale, letterPageData },
				{ mergePdfDocuments },
				resume,
				letter,
			] = await Promise.all([
				import("@/features/resume/export/use-resume-export"),
				import("@/features/letters/compose"),
				import("@reactive-resume/pdf/merge"),
				client.resume.getById({ id: resumeId }),
				client.coverLetters.getById({ id: coverLetterId }),
			]);
			const resolvedAppId = applicationId ?? resume.applicationId ?? letter.sourceApplicationId ?? null;
			const words = await createLetterWordsForLocale(letter.style.metadata.page.locale);
			const letterData = letterPageData(letter, words);
			const [letterBlob, resumeBlob] = await Promise.all([
				createExportFile({ name: letter.name, slug: "", data: letterData }, "pdf", "cover-letter", {
					includeCoverLetterHeader: true,
					applicationId: resolvedAppId,
				}),
				createExportFile(resume, "pdf", "resume", { applicationId: resolvedAppId }),
			]);
			if (resolvedAppId) void queryClient.invalidateQueries({ queryKey: orpc.linkHub.key() });
			const mergedBytes = await mergePdfDocuments([
				new Uint8Array(await letterBlob.arrayBuffer()),
				new Uint8Array(await resumeBlob.arrayBuffer()),
			]);
			const owned = new Uint8Array(new ArrayBuffer(mergedBytes.byteLength));
			owned.set(mergedBytes);
			downloadWithAnchor(
				new Blob([owned], { type: "application/pdf" }),
				`${getExportFileName(resume)}-with-cover-letter.pdf`,
			);
		} catch (error) {
			toastError(error, t`Couldn't generate the combined PDF. Try again.`);
		} finally {
			setDownloading(null);
		}
	};

	return { download, downloadCombined, downloading };
}
