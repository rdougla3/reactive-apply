// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mocks = vi.hoisted(() => ({
	role: "user" as string | undefined,
	reportMisclassification: vi.fn(),
	listReports: vi.fn(),
	resolveReport: vi.fn(),
	deleteReport: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
	useRouteContext: () => ({
		session: { user: { id: "user-1", role: mocks.role } },
	}),
}));

vi.mock("./shared", () => ({
	useCareerTime: () => ({
		when: (iso: string) => iso,
	}),
}));

vi.mock("@/libs/orpc/client", () => ({
	client: {
		mailSync: {
			reportMisclassification: mocks.reportMisclassification,
			listMisclassificationReports: mocks.listReports,
			resolveMisclassificationReport: mocks.resolveReport,
			deleteMisclassificationReport: mocks.deleteReport,
		},
	},
	orpc: {
		mailSync: {
			key: () => ["mailSync"],
			reportMisclassification: { mutationOptions: () => ({ mutationFn: mocks.reportMisclassification }) },
			listMisclassificationReports: {
				queryOptions: ({ input }: { input: unknown }) => ({
					queryKey: ["mailSync", "reports", input],
					queryFn: () => mocks.listReports(input),
				}),
			},
			resolveMisclassificationReport: { mutationOptions: () => ({ mutationFn: mocks.resolveReport }) },
			deleteMisclassificationReport: { mutationOptions: () => ({ mutationFn: mocks.deleteReport }) },
		},
	},
}));

import { MailClassificationReportsSection } from "../settings/ai/mail-classification-reports";
import { MailEventContextMenu } from "./mail-classification-flag";

beforeEach(() => {
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	mocks.role = "user";
	mocks.reportMisclassification
		.mockReset()
		.mockResolvedValue({ id: "rep-1", diagnosticCaptured: true, dismissed: true });
	mocks.listReports.mockReset().mockResolvedValue([
		{
			id: "rep-1",
			mailSyncEventId: "ev-1",
			reason: "false_positive",
			expectedClassification: "ignore",
			correctedCompany: null,
			correctedRole: null,
			note: "Substack digest matched thank-you keyword",
			eventSnapshot: {
				classification: "unmatched_receipt",
				detectedCompany: "Substack",
				detectedRole: "Weekly Digest",
				confidence: 61,
				scheduledAt: null,
				durationMinutes: null,
				emailReceivedAt: "2026-12-12T10:00:00Z",
				applicationId: null,
				classifierTrace: {
					senderDomain: "substack.com",
					stage: "heuristic",
					ruleId: "thanks_for_applying",
				},
			},
			summary: "Thank you for reading this week's digest",
			inboxUrl: "https://mail.google.com/mail/#all/18f123456789abcd",
			messageId: "digest-1@substack.com",
			provider: "gmail",
			diagnostic: {
				from: "Digest <digest@substack.com>",
				subject: "Weekly Digest #12",
				listId: "<digest.substack.com>",
				snippet: "Top stories from this week...",
			},
			resolvedAt: null,
			createdAt: "2026-12-12T11:00:00Z",
			updatedAt: "2026-12-12T11:00:00Z",
		},
	]);
	mocks.resolveReport.mockReset().mockResolvedValue({ id: "rep-1", resolvedAt: "2026-12-12T12:00:00Z" });
	mocks.deleteReport.mockReset().mockResolvedValue(undefined);
});

afterEach(cleanup);

const sampleEvent = {
	id: "ev-1",
	classification: "unmatched_receipt",
	detectedCompany: "Substack",
	detectedRole: "Weekly Digest",
	inboxUrl: "https://mail.google.com/mail/#all/18f123456789abcd",
};

describe("admin email misclassification flagging & review", () => {
	it("renders zero context menu or developer review UI for non-admin accounts", () => {
		mocks.role = "user";
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		render(
			<I18nProvider i18n={i18n}>
				<QueryClientProvider client={client}>
					<MailEventContextMenu event={sampleEvent}>
						<div data-testid="mail-row">Confirm application to Substack</div>
					</MailEventContextMenu>
					<MailClassificationReportsSection />
				</QueryClientProvider>
			</I18nProvider>,
		);

		fireEvent.contextMenu(screen.getByTestId("mail-row"));
		expect(screen.queryByText(/Flag misclassification/)).toBeNull();
		expect(screen.queryByText("Email classification flags")).toBeNull();
		expect(mocks.listReports).not.toHaveBeenCalled();
	});

	it("opens right-click menu for admins, submits structured flag report, and renders review queue", async () => {
		mocks.role = "admin";
		const onFlagged = vi.fn();
		const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

		render(
			<I18nProvider i18n={i18n}>
				<QueryClientProvider client={client}>
					<MailEventContextMenu event={sampleEvent} onFlagged={onFlagged}>
						<div data-testid="mail-row">Confirm application to Substack</div>
					</MailEventContextMenu>
					<MailClassificationReportsSection />
				</QueryClientProvider>
			</I18nProvider>,
		);

		// Right-click opens context menu with "Flag misclassification…"
		fireEvent.contextMenu(screen.getByTestId("mail-row"));
		const flagItem = await screen.findByText(/Flag misclassification/);
		fireEvent.click(flagItem);

		// Dialog opens; write explanation note and submit
		const noteInput = await screen.findByLabelText("Why is this wrong?");
		fireEvent.change(noteInput, { target: { value: "Newsletter matched thank-you heuristic" } });
		fireEvent.click(screen.getByRole("button", { name: "Save flag" }));

		await waitFor(() =>
			expect(mocks.reportMisclassification).toHaveBeenCalledWith(
				{
					eventId: "ev-1",
					reason: "false_positive",
					expectedClassification: "ignore",
					correctedCompany: null,
					correctedRole: null,
					note: "Newsletter matched thank-you heuristic",
					dismissEvent: true,
				},
				expect.anything(),
			),
		);
		expect(onFlagged).toHaveBeenCalledWith({ dismissed: true });

		// Developer review panel shows the flagged report with diagnostic header/snippet and Resolve action
		expect(await screen.findByText("Email classification flags")).toBeTruthy();
		expect(await screen.findByText("Substack digest matched thank-you keyword")).toBeTruthy();
		expect(screen.getByText(/Weekly Digest #12/)).toBeTruthy();
		expect(screen.getByRole("button", { name: "Export JSON" })).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
		await waitFor(() =>
			expect(mocks.resolveReport).toHaveBeenCalledWith({ reportId: "rep-1", resolved: true }, expect.anything()),
		);
	});
});
