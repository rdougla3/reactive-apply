// @vitest-environment happy-dom
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mocks = vi.hoisted(() => ({
	pending: vi.fn(),
	inquiries: vi.fn(),
	connections: vi.fn(),
	upcomingMail: vi.fn(),
	resolve: vi.fn(),
	setHandled: vi.fn(),
	withQueryUndo: vi.fn(),
}));

vi.mock("@reactive-resume/ui/hooks/use-breakpoint", () => ({ useBreakpoint: () => "desktop" }));
vi.mock("@/features/documents/documents-page", () => ({
	DropToImport: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock("@tanstack/react-router", () => ({
	Link: ({ children, className }: { children?: ReactNode; className?: string }) => (
		<a href="/application" className={className}>
			{children}
		</a>
	),
	useRouteContext: () => ({ session: { user: { id: "user-1" } } }),
	useRouter: () => ({ navigate: vi.fn() }),
}));
vi.mock("./shared", () => ({
	CollapseRow: ({ children }: { children: ReactNode }) => <>{children}</>,
	useCareerTime: () => ({
		timeZone: "UTC",
		deviceTimeZone: null,
		locale: "en-US",
		when: (value: string) => value,
		format: (_value: Date | string, _opts: Intl.DateTimeFormatOptions) => "Mon",
		plainTime: () => "14:30",
		time: () => "14:30",
		day: () => "Mon 15 Dec",
	}),
	useNow: () => new Date("2026-12-10T12:00:00Z"),
	withQueryUndo: (opts: { hide: () => void; prepare: () => { commit: () => Promise<unknown> } }) => {
		mocks.withQueryUndo(opts);
		opts.hide();
		void opts.prepare().commit();
	},
}));
vi.mock("@/features/applications/queries", () => ({
	applicationsListQueryOptions: () => ({ queryKey: ["applications"], queryFn: () => Promise.resolve([]) }),
	savedOffersQueryOptions: () => ({ queryKey: ["offers"], queryFn: () => Promise.resolve([]) }),
	useOfferHints: () => new Map(),
	offerHintFor: () => undefined,
}));
vi.mock("@/features/applications/use-application-actions", () => ({
	useApplicationActions: () => ({ logFollowUp: { isPending: false, mutate: vi.fn() } }),
}));
vi.mock("@/libs/orpc/client", () => ({
	client: {
		mailSync: {
			setEventHandled: mocks.setHandled,
		},
	},
	prepareRpc: <TInput, TOutput>(fn: (input: TInput) => Promise<TOutput>, input: TInput) => ({
		commit: () => fn(input),
	}),
	orpc: {
		applications: { key: () => ["applications"] },
		career: {
			schedules: { key: () => ["schedules"] },
		},
		mailSync: {
			key: () => ["mail"],
			pendingConfirmations: { queryOptions: () => ({ queryKey: ["mail", "pending"], queryFn: mocks.pending }) },
			recentInquiries: { queryOptions: () => ({ queryKey: ["mail", "inquiries"], queryFn: mocks.inquiries }) },
			listConnections: { queryOptions: () => ({ queryKey: ["mail", "connections"], queryFn: mocks.connections }) },
			upcomingEvents: { queryOptions: () => ({ queryKey: ["mail", "upcoming"], queryFn: mocks.upcomingMail }) },
			resolveConfirmation: { mutationOptions: () => ({ mutationFn: mocks.resolve }) },
		},
	},
}));

import { ApplicationsPipelineRow, ComingUp, NeedsYou, PickUpSection } from "./today";

beforeEach(() => {
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	mocks.connections.mockReset().mockResolvedValue([]);
	mocks.pending.mockReset().mockResolvedValue([
		{
			id: "receipt-1",
			classification: "unmatched_receipt",
			detectedCompany: "Sample Labs",
			detectedRole: "Systems Engineer",
			summary: null,
			inboxUrl: "https://mail.google.com/mail/?authuser=me%40gmail.com#all/thread-1",
			messageId: "msg-1@gmail.com",
			provider: "gmail",
			emailReceivedAt: "2026-12-10T10:00:00Z",
		},
	]);
	mocks.inquiries.mockReset().mockResolvedValue([
		{
			id: "inquiry-1",
			applicationId: "app-1",
			classification: "coding_challenge",
			detectedCompany: "Other Labs",
			detectedRole: "Backend Engineer",
			summary: "Complete online challenge",
			inboxUrl: "https://mail.google.com/mail/?authuser=me%40gmail.com#all/thread-2",
			messageId: "msg-2@gmail.com",
			provider: "gmail",
			scheduledAt: null,
			durationMinutes: null,
			handledAt: null,
			emailReceivedAt: "2026-12-10T11:00:00Z",
		},
	]);
	mocks.upcomingMail.mockReset().mockResolvedValue([
		{
			id: "cal-1",
			applicationId: null,
			classification: "interview_invite",
			detectedCompany: "Oxide",
			detectedRole: "Kernel Engineer",
			summary: "Technical interview",
			inboxUrl: "https://app.fastmail.com/mail/search:msgid%3Acal-1%40oxide.computer",
			messageId: "cal-1@oxide.computer",
			provider: "imap",
			scheduledAt: "2026-12-15T14:30:00Z",
			durationMinutes: 45,
			emailReceivedAt: "2026-12-10T09:00:00Z",
		},
	]);
	mocks.resolve.mockReset().mockResolvedValue({ action: "tracked", applicationId: "app-new" });
	mocks.setHandled.mockReset().mockResolvedValue({ id: "inquiry-1", handledAt: "2026-12-10T12:00:00Z" });
	mocks.withQueryUndo.mockClear();
});

afterEach(cleanup);

function mount() {
	const now = new Date("2026-12-10T12:00:00Z");
	render(
		<I18nProvider i18n={i18n}>
			<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
				<NeedsYou now={now} />
				<ComingUp now={now} />
			</QueryClientProvider>
		</I18nProvider>,
	);
}

it("folds unmatched receipts, inquiries, calendar invites, and direct inbox links into Needs you and Coming up", async () => {
	mount();

	expect(await screen.findByText(/Confirm application to/)).toBeTruthy();
	expect(screen.getByText(/Complete assessment for/)).toBeTruthy();
	expect(screen.queryByRole("region", { name: "Mail to review" })).toBeNull();

	const emailLinks = await screen.findAllByRole("link", { name: "Open email" });
	expect(emailLinks.map((el) => el.getAttribute("href"))).toEqual([
		"https://mail.google.com/mail/?authuser=me%40gmail.com#all/thread-1",
		"https://mail.google.com/mail/?authuser=me%40gmail.com#all/thread-2",
		"https://app.fastmail.com/mail/search:msgid%3Acal-1%40oxide.computer",
	]);
	expect(screen.getByTestId("coming-up-scroll").className).toContain("overflow-y-auto");

	fireEvent.click(screen.getByRole("button", { name: "Add as applied" }));
	await waitFor(() =>
		expect(mocks.resolve).toHaveBeenCalledWith({ eventId: "receipt-1", action: "track" }, expect.anything()),
	);

	fireEvent.click(screen.getByRole("button", { name: "Done" }));
	await waitFor(() => expect(mocks.setHandled).toHaveBeenCalledWith({ eventId: "inquiry-1", handled: true }));
});

it("counts unread notifications in Needs you, sanitizes unreadable mailbox fallback, and renders truthful Coming up empty copy", async () => {
	mocks.pending.mockResolvedValue([]);
	mocks.inquiries.mockResolvedValue([]);
	mocks.upcomingMail.mockResolvedValue([]);
	mocks.connections.mockResolvedValue([
		{
			id: "conn-1",
			provider: "gmail",
			email: "unreadable-mailbox",
			status: "reauth_required",
			lookbackDays: 7,
			backfillRequestedDays: null,
			lastSyncedAt: null,
			lastError: "expired",
		},
	]);

	const now = new Date("2026-12-10T12:00:00Z");
	render(
		<I18nProvider i18n={i18n}>
			<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
				<NeedsYou
					now={now}
					tile
					unreadNotifications={1}
					notifications={[
						{
							id: "n-1",
							userId: "user-1",
							key: "sched:1",
							title: "Career schedule needs attention",
							body: "This schedule failed.",
							url: "/dashboard/career/schedules",
							readAt: null,
							emailedAt: null,
							emailAttemptedAt: null,
							createdAt: new Date("2026-12-10T11:00:00Z"),
							updatedAt: new Date("2026-12-10T11:00:00Z"),
							applicationId: null,
							notice: { type: "schedule-failed", reason: "failed" },
						},
					]}
				/>
				<ComingUp now={now} tile hasApplications />
			</QueryClientProvider>
		</I18nProvider>,
	);

	expect(await screen.findByText("Reconnect your email account")).toBeTruthy();
	expect(screen.queryByText(/unreadable-mailbox/)).toBeNull();
	expect(screen.getByRole("link", { name: "Reconnect email" })).toBeTruthy();
	// 1 reauth + 1 unread notification = 2 visible actionable rows
	expect(screen.getByRole("heading", { name: /Needs you\s+2/ })).toBeTruthy();
	const scrollContainer = screen.getByTestId("needs-you-scroll");
	expect(scrollContainer.className).toContain("overflow-y-auto");
	expect(scrollContainer.className).toContain("max-h-[min(18rem,34svh)]");
	expect(screen.getByText("No interviews or offer deadlines on your calendar.")).toBeTruthy();

	const needsYouSection = screen.getByRole("region", { name: /Needs you/ });
	const comingUpSection = screen.getByRole("region", { name: /Coming up/ });
	expect(needsYouSection.className).toContain("h-full");
	expect(needsYouSection.className).toContain("flex-1");
	expect(comingUpSection.className).toContain("h-full");
	expect(comingUpSection.className).toContain("flex-1");
});

it("renders Applications inline without borders or Open board, and styles Pick up where you left off rows as tiles", () => {
	const now = new Date("2026-12-30T12:00:00Z");
	const baseApp = {
		laneId: null,
		closedReason: null,
		resumeId: null,
		coverLetterId: null,
		resumeFileUrl: null,
		coverLetterUrl: null,
		salary: null,
		source: null,
		tags: [],
		sourceUrl: null,
		matchScore: null,
		followUpAt: null,
		followUpNote: null,
		contacts: [],
		activity: [],
		appliedAt: new Date("2026-12-20T10:00:00Z"),
	};

	const apps = [
		{
			...baseApp,
			id: "saved-old",
			company: "Cedar Systems",
			role: "Platform Engineer",
			location: "Remote",
			status: "saved" as const,
			createdAt: new Date("2026-12-20T10:00:00Z"),
			updatedAt: new Date("2026-12-22T10:00:00Z"),
		},
		{
			...baseApp,
			id: "applied-active",
			company: "Northwind",
			role: "Staff Engineer",
			location: "Austin",
			status: "applied" as const,
			createdAt: new Date("2026-12-25T10:00:00Z"),
			updatedAt: new Date("2026-12-29T10:00:00Z"),
		},
		{
			...baseApp,
			id: "saved-new",
			company: "Alder Labs",
			role: "Systems Engineer",
			location: "New York",
			status: "saved" as const,
			createdAt: new Date("2026-12-26T10:00:00Z"),
			updatedAt: new Date("2026-12-30T09:00:00Z"),
		},
	];

	render(
		<I18nProvider i18n={i18n}>
			<ApplicationsPipelineRow applications={apps} />
			<PickUpSection applications={apps} now={now} />
		</I18nProvider>,
	);

	const pipelineRow = screen.getByTestId("today-applications-row");
	expect(pipelineRow.className).not.toContain("border-y");
	expect(pipelineRow.textContent).toContain("3");
	expect(pipelineRow.textContent).toContain("active in pipeline");
	expect(pipelineRow.textContent).not.toContain("Open board");

	const pickupScroll = screen.getByTestId("pickup-scroll");
	expect(pickupScroll.className).toContain("max-h-[min(15.5rem,30svh)]");

	const pickUpRegion = screen.getByRole("region", { name: /Pick up where you left off/ });
	expect(pickUpRegion.textContent).toContain("All applications");
	expect(pickUpRegion.textContent).toContain("Alder Labs");
	expect(pickUpRegion.textContent).toContain("Cedar Systems");
	expect(pickUpRegion.textContent).not.toContain("Northwind");
	expect(pickUpRegion.textContent?.indexOf("Alder Labs")).toBeLessThan(
		pickUpRegion.textContent?.indexOf("Cedar Systems") ?? 0,
	);
});
