// @vitest-environment happy-dom
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
vi.mock("@/features/career/shared", () => ({ useCareerTime: () => ({ when: (value: string) => value }) }));
const mocks = vi.hoisted(() => ({ pending: vi.fn(), inquiries: vi.fn(), resolve: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children?: ReactNode }) => <a href="/application">{children}</a>,
}));
vi.mock("@/libs/orpc/client", () => ({
	orpc: {
		applications: { key: () => ["applications"] },
		mailSync: {
			key: () => ["mail"],
			pendingConfirmations: { queryOptions: () => ({ queryKey: ["mail", "pending"], queryFn: mocks.pending }) },
			recentInquiries: { queryOptions: () => ({ queryKey: ["mail", "inquiries"], queryFn: mocks.inquiries }) },
			resolveConfirmation: { mutationOptions: () => ({ mutationFn: mocks.resolve }) },
		},
	},
}));
import { MailTriageBanner } from "./triage-banner";
beforeEach(() => {
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	mocks.pending.mockReset().mockResolvedValue([
		{
			id: "event",
			detectedCompany: "Sample Labs",
			detectedRole: "Engineer",
			emailReceivedAt: "2026-12-01T12:00:00Z",
		},
	]);
	mocks.inquiries.mockReset().mockResolvedValue([
		{
			id: "inquiry",
			classification: "coding_challenge",
			detectedCompany: "Other Labs",
			applicationId: "application",
			emailReceivedAt: "2026-12-01T12:00:00Z",
		},
	]);
	mocks.resolve.mockReset().mockResolvedValue({ action: "tracked", applicationId: "application" });
});
afterEach(cleanup);
function mount() {
	render(
		<I18nProvider i18n={i18n}>
			<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
				<MailTriageBanner />
			</QueryClientProvider>
		</I18nProvider>,
	);
}
it("confirms or dismisses receipts through the existing confirmation contract", async () => {
	mount();
	fireEvent.click(await screen.findByRole("button", { name: "Add as applied" }));
	await waitFor(() =>
		expect(mocks.resolve).toHaveBeenCalledWith({ eventId: "event", action: "track" }, expect.anything()),
	);
	await waitFor(() => expect(screen.getByRole("button", { name: "Dismiss" })).not.toBeDisabled());
	fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
	await waitFor(() =>
		expect(mocks.resolve).toHaveBeenCalledWith({ eventId: "event", action: "dismiss" }, expect.anything()),
	);
	expect(screen.getByText("Coding challenge")).toBeTruthy();
	expect(screen.getByRole("link", { name: "Open application" })).toBeTruthy();
});
it("keeps the banner absent when there is no mail to review", async () => {
	mocks.pending.mockResolvedValue([]);
	mocks.inquiries.mockResolvedValue([]);
	mount();
	await waitFor(() => expect(mocks.inquiries).toHaveBeenCalled());
	expect(screen.queryByRole("region", { name: "Mail to review" })).toBeNull();
});
