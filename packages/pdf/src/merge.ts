import { PDFDocument } from "pdf-lib";

/**
 * Counts rendered pages in a PDF byte buffer without modifying document metadata.
 */
export async function countPdfPages(pdfBytes: Uint8Array): Promise<number> {
	const doc = await PDFDocument.load(pdfBytes, { updateMetadata: false });
	return doc.getPageCount();
}

/**
 * Losslessly concatenates multiple PDF buffers (e.g., Page 1 Cover Letter + Page 2 Tailored Resume)
 * into a single combined PDF while preserving embedded font subsets, vector layers, and URI link annotations.
 */
export async function mergePdfDocuments(documents: readonly Uint8Array[]): Promise<Uint8Array> {
	if (documents.length === 0) {
		throw new Error("At least one PDF document is required to merge");
	}
	if (documents.length === 1 && documents[0]) {
		return documents[0];
	}

	const merged = await PDFDocument.create();
	for (const bytes of documents) {
		const source = await PDFDocument.load(bytes, { updateMetadata: false });
		const indices = source.getPageIndices();
		const copiedPages = await merged.copyPages(source, indices);
		for (const page of copiedPages) {
			merged.addPage(page);
		}
	}
	return await merged.save();
}

/**
 * Generates a lightweight multi-page PDF buffer for deterministic page-budget and merge tests.
 */
export async function createSyntheticPdfPages(pageCount: number, label = "Page"): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	for (let index = 0; index < pageCount; index++) {
		const page = doc.addPage([595, 842]);
		page.drawText(`${label} ${index + 1}`, { x: 48, y: 780, size: 12 });
	}
	return await doc.save();
}
