// @vitest-environment happy-dom
import type { Application } from "@/features/applications/types";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mocks = vi.hoisted(() => ({
	openDialog: vi.fn(),
	update: vi.fn(),
	copyForJob: vi.fn(),
	documents: vi.fn(),
	navigate: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
	Link: ({ children, ...props }: Record<string, unknown>) => <a {...props}>{children as React.ReactNode}</a>,
	useNavigate: () => mocks.navigate,
}));
vi.mock("@/dialogs/store", () => ({
	useDialogStore: (selector: (state: { openDialog: typeof mocks.openDialog }) => unknown) =>
		selector({ openDialog: mocks.openDialog }),
}));
vi.mock("../hooks", () => ({
	useDefaultProvider: () => ({ provider: null }),
	useWorkspace: () => ({ data: { answers: [], checklist: [] } }),
}));
vi.mock("../shared", () => ({
	useCareerTime: () => ({ date: () => "Dec 12" }),
	useNow: () => new Date("2026-12-12T12:00:00Z"),
}));
vi.mock("./prepare-review", () => ({
	PrepareReview: () => null,
}));
vi.mock("@/features/applications/use-application-actions", () => ({
	useInvalidateApplications: () => vi.fn(),
}));
vi.mock("@/features/applications/use-document-download", () => ({
	useDocumentDownload: () => ({ download: vi.fn(), downloadCombined: vi.fn(), downloading: null }),
}));
vi.mock("@/libs/orpc/client", () => ({
	client: {
		documents: {
			copyForJob: (...args: unknown[]) => mocks.copyForJob(...args),
		},
	},
	orpc: {
		documents: {
			key: () => ["documents"],
			list: {
				queryOptions: () => ({
					queryKey: ["documents", "list"],
					queryFn: () => mocks.documents(),
				}),
			},
			copyForJob: {
				mutationOptions: () => ({
					mutationFn: mocks.copyForJob,
				}),
			},
		},
		applications: {
			update: {
				mutationOptions: () => ({
					mutationFn: mocks.update,
				}),
			},
		},
	},
}));

import { Preparation } from "./preparation";

const baseApplication: Application = {
	id: "app-linear",
	company: "Linear",
	role: "Senior Product Engineer",
	status: "saved",
	laneId: null,
	sourceUrl: "https://linear.app/careers",
	location: "Remote",
	salary: null,
	jobDescription: "Build fast, craft-driven product tools.",
	notes: null,
	tags: [],
	contacts: [],
	activity: [],
	appliedAt: new Date("2026-12-10T10:00:00Z"),
	createdAt: new Date("2026-12-10T10:00:00Z"),
	updatedAt: new Date("2026-12-10T10:00:00Z"),
	resumeId: "res-1",
	coverLetterId: null,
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
	mocks.openDialog.mockReset();
	mocks.update.mockReset().mockResolvedValue(undefined);
	mocks.copyForJob.mockReset().mockResolvedValue("res-copy");
	mocks.navigate.mockReset();
	mocks.documents.mockReset().mockResolvedValue([
		{
			id: "res-1",
			type: "resume",
			name: "Master Resume",
			isLocked: false,
			editedAt: "2026-12-12T10:00:00Z",
		},
		{
			id: "cl-1",
			type: "letter",
			name: "General Product Letter",
			isLocked: false,
			editedAt: "2026-12-12T10:00:00Z",
		},
	]);
});

afterEach(cleanup);

function renderPreparation(application: Application = baseApplication) {
	const cache = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
	render(
		<I18nProvider i18n={i18n}>
			<QueryClientProvider client={cache}>
				<Preparation application={application} disabled={false} />
			</QueryClientProvider>
		</I18nProvider>,
	);
}

it("renders Cover letter with a selectable document title and 3-dot copy menu matching Resume", async () => {
	renderPreparation();

	// Both Resume and Cover letter use the inline document title combobox (no separate "Use an existing letter" button).
	expect(await screen.findByRole("combobox", { name: "Resume" })).toBeTruthy();
	expect(screen.getByRole("combobox", { name: "Cover letter" })).toBeTruthy();
	expect(screen.queryByRole("combobox", { name: "Use an existing letter" })).toBeNull();
	expect(screen.queryByText("Use an existing letter…")).toBeNull();

	// Cover letter has its own 3-dot menu with "Copy a base letter for this job".
	const letterOptions = screen.getByRole("button", { name: "Cover letter options" });
	fireEvent.click(letterOptions);

	const copyItem = await screen.findByRole("menuitem", { name: "Copy a base letter for this job" });
	fireEvent.click(copyItem);

	await waitFor(() =>
		expect(mocks.openDialog).toHaveBeenCalledWith("document.new", {
			context: "letters",
			applicationId: "app-linear",
			sourceResumeId: "res-1",
			letterFrom: "letter",
		}),
	);
});

it("shows the default base resume under What you'll send when the job has no resume of its own", async () => {
	mocks.documents.mockResolvedValue([
		{ id: "res-1", type: "resume", name: "Master Resume", isLocked: false, editedAt: "2026-12-12T10:00:00Z" },
		{
			id: "res-2",
			type: "resume",
			name: "Base Resume",
			isLocked: false,
			isDefault: true,
			editedAt: "2026-12-12T10:00:00Z",
		},
	]);
	renderPreparation({ ...baseApplication, status: "saved", resumeId: null } as unknown as Application);
	expect(await screen.findByText("Resume · default · tailored as a copy for this job")).toBeVisible();
	expect(screen.getByRole("combobox", { name: "Resume" })).toHaveTextContent("Base Resume");
	// It is the base itself, so there is nothing to edit directly; Make a copy creates the job's working copy.
	expect(screen.queryByRole("link", { name: "Edit resume" })).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Make a copy" }));
	await waitFor(() =>
		expect(mocks.copyForJob).toHaveBeenCalledWith(
			{ resumeId: "res-2", applicationId: "app-linear" },
			expect.anything(),
		),
	);
});

it("prefers the application's own resume over the default", async () => {
	mocks.documents.mockResolvedValue([
		{ id: "res-1", type: "resume", name: "Master Resume", isLocked: false, editedAt: "2026-12-12T10:00:00Z" },
		{
			id: "res-2",
			type: "resume",
			name: "Base Resume",
			isLocked: false,
			isDefault: true,
			editedAt: "2026-12-12T10:00:00Z",
		},
	]);
	renderPreparation({ ...baseApplication, status: "saved", resumeId: "res-1" } as unknown as Application);
	expect(await screen.findByRole("combobox", { name: "Resume" })).toHaveTextContent("Master Resume");
	expect(screen.queryByText(/default · tailored/)).toBeNull();
});
