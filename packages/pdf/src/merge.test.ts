import { describe, expect, it } from "vite-plus/test";
import { PDFDocument } from "pdf-lib";
import { countPdfPages, mergePdfDocuments } from "./merge";

async function makeSyntheticPdf(pageCount: number, label: string): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	for (let i = 0; i < pageCount; i++) {
		const page = doc.addPage([595, 842]);
		page.drawText(`${label} - page ${i + 1}`, { x: 50, y: 780, size: 14 });
	}
	return await doc.save();
}

describe("PDF page counting and 2-page Cover Letter + Resume merge", () => {
	it("merges a 1-page cover letter and 1-page resume into an exact 2-page combined PDF", async () => {
		const coverLetterPdf = await makeSyntheticPdf(1, "Cover Letter");
		const resumePdf = await makeSyntheticPdf(1, "Tailored Resume");

		expect(await countPdfPages(coverLetterPdf)).toBe(1);
		expect(await countPdfPages(resumePdf)).toBe(1);

		const combined = await mergePdfDocuments([coverLetterPdf, resumePdf]);
		expect(new TextDecoder().decode(combined.subarray(0, 5))).toBe("%PDF-");
		expect(await countPdfPages(combined)).toBe(2);
	});

	it("returns a single input buffer untouched and rejects empty input lists", async () => {
		const solo = await makeSyntheticPdf(1, "Cover Letter Only");
		expect(await mergePdfDocuments([solo])).toBe(solo);
		await expect(mergePdfDocuments([])).rejects.toThrow(/At least one PDF/);
	});
});
