// @vitest-environment happy-dom
import type { Application } from "@/features/applications/types";
import type { ApplicationPacket, PacketReview } from "@reactive-resume/schema/applications/autofill";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { countPdfPages, createSyntheticPdfPages } from "@reactive-resume/pdf/merge";

const mocks = vi.hoisted(() => ({
	reviewPacket: vi.fn(),
	exportPacket: vi.fn(),
	getLetter: vi.fn(),
	downloadWithAnchor: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children, ...props }: Record<string, unknown>) => <a {...props}>{children as React.ReactNode}</a>,
}));

vi.mock("@reactive-resume/utils/file", async () => {
	const actual = await vi.importActual<typeof import("@reactive-resume/utils/file")>("@reactive-resume/utils/file");
	return {
		...actual,
		downloadWithAnchor: mocks.downloadWithAnchor,
	};
});

vi.mock("../hooks", () => ({
	useWorkspace: () => ({ data: { answers: [], checklist: [] } }),
}));

vi.mock("@/features/letters/compose", () => ({
	createLetterWordsForLocale: async () => ({
		greeting: (name: string) => `Dear ${name},`,
		teamGreeting: "Dear hiring team,",
		hiringTeam: "Hiring team",
		signOff: "Kind regards,",
	}),
}));

vi.mock("@/libs/orpc/client", () => ({
	client: {
		coverLetters: { getById: mocks.getLetter },
		applications: {
			packet: {
				review: mocks.reviewPacket,
				export: mocks.exportPacket,
			},
		},
	},
	orpc: {
		career: {
			answers: {
				list: {
					queryOptions: () => ({
						queryKey: ["career", "answers"],
						queryFn: async () => [],
					}),
				},
			},
		},
	},
}));

import { ApplicationPacketPanel } from "./application-packet";

function toBase64(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

const baseApplication: Application = {
	id: "app-1",
	company: "Acme Cloud",
	role: "Systems Engineer",
	status: "saved",
	laneId: null,
	sourceUrl: "https://jobs.lever.co/acme/systems-engineer",
	location: "Remote",
	salary: null,
	jobDescription: "Distributed systems role.",
	notes: null,
	tags: [],
	contacts: [],
	activity: [],
	appliedAt: null,
	createdAt: new Date("2026-12-10T10:00:00Z"),
	updatedAt: new Date("2026-12-10T10:00:00Z"),
	resumeId: "res-1",
	coverLetterId: "let-1",
	sentResumeVersionId: null,
	sentCoverLetterVersionId: null,
	sentCheckScore: null,
	resumeFileUrl: null,
	resumeFileName: null,
	coverLetterUrl: null,
	coverLetterName: null,
	postingFileUrl: null,
	postingFileName: null,
	closedReason: null,
	followUpAt: null,
} as unknown as Application;

beforeEach(() => {
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	mocks.reviewPacket.mockReset();
	mocks.exportPacket.mockReset();
	mocks.getLetter.mockReset();
	mocks.downloadWithAnchor.mockReset();
});

afterEach(() => {
	cleanup();
});

it("exports a merged Cover letter + resume PDF packet with letter pages followed by resume pages", async () => {
	const user = userEvent.setup();
	const letterBytes = await createSyntheticPdfPages(1, "CoverLetter");
	const resumeBytes = await createSyntheticPdfPages(2, "Resume");

	mocks.getLetter.mockResolvedValue({
		id: "let-1",
		style: { metadata: { page: { locale: "en-US" } } },
	});

	const review: PacketReview = {
		selection: {
			applicationId: "app-1",
			targetUrl: "https://jobs.lever.co/acme/systems-engineer",
			includeContact: false,
			answerIds: [],
			letterWords: {
				locale: "en-US",
				greeting: "Dear {name},",
				teamGreeting: "Dear hiring team,",
				hiringTeam: "Hiring team",
				signOff: "Kind regards,",
			},
		},
		fingerprint: "f".repeat(64),
		application: { id: "app-1", company: "Acme Cloud", role: "Systems Engineer" },
		contact: null,
		profileRevision: null,
		profileReviewedAt: null,
		experience: "Systems engineering experience",
		letterText: "Dear hiring team, I build distributed systems.",
		answers: [],
		documents: [
			{ kind: "resume", id: "res-1", name: "Ada Resume", revision: "r1" },
			{ kind: "letter", id: "let-1", name: "Ada Cover Letter", revision: "l1" },
		],
	};

	const exportedPacket: ApplicationPacket = {
		format: "reactive-resume-application-packet",
		version: 1,
		approvedAt: "2026-12-14T18:00:00.000Z",
		review,
		documents: [
			{
				kind: "resume",
				id: "res-1",
				versionId: "ver-res-1",
				name: "Ada Resume",
				filename: "Ada-Lovelace-Resume.pdf",
				sha256: "1".repeat(64),
				base64: toBase64(resumeBytes),
			},
			{
				kind: "letter",
				id: "let-1",
				versionId: "ver-let-1",
				name: "Ada Cover Letter",
				filename: "Ada-Lovelace-Cover-Letter.pdf",
				sha256: "2".repeat(64),
				base64: toBase64(letterBytes),
			},
		],
	};

	mocks.reviewPacket.mockResolvedValue(review);
	mocks.exportPacket.mockResolvedValue(exportedPacket);

	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	render(
		<QueryClientProvider client={queryClient}>
			<I18nProvider i18n={i18n}>
				<ApplicationPacketPanel application={baseApplication} />
			</I18nProvider>
		</QueryClientProvider>,
	);

	await user.click(screen.getByRole("button", { name: "Review packet" }));
	const checkbox = await screen.findByRole("checkbox", {
		name: "I reviewed these fields, answers, the address and each document.",
	});
	await waitFor(() => expect(checkbox).toBeEnabled());
	await user.click(checkbox);

	const approveBtn = screen.getByRole("button", { name: "Approve and create packet" });
	await waitFor(() => expect(approveBtn).toBeEnabled());
	await user.click(approveBtn);

	const combinedBtn = await screen.findByRole("button", { name: "Cover letter + resume PDF" });
	expect(screen.getByRole("button", { name: "Download approved PDF: Ada Resume" })).toBeVisible();
	expect(screen.getByRole("button", { name: "Download approved PDF: Ada Cover Letter" })).toBeVisible();
	expect(screen.getByRole("button", { name: "Packet JSON" })).toBeVisible();

	await user.click(combinedBtn);
	await waitFor(() => expect(mocks.downloadWithAnchor).toHaveBeenCalledTimes(1));

	const [downloadedBlob, downloadedFilename] = mocks.downloadWithAnchor.mock.calls[0] as [Blob, string];
	expect(downloadedFilename).toBe("Ada-Lovelace-Resume-with-cover-letter.pdf");
	expect(downloadedBlob.type).toBe("application/pdf");
	const mergedBytes = new Uint8Array(await downloadedBlob.arrayBuffer());
	expect(await countPdfPages(mergedBytes)).toBe(3);
});
