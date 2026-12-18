import type { Application } from "@/features/applications/types";
// @vitest-environment happy-dom
import type { ApplicationReview } from "@reactive-resume/ai/application-review";
import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { defaultResumeData } from "@reactive-resume/schema/resume/default";
import { PrepareReview } from "./prepare-review";

const state = vi.hoisted(() => ({
	answers: [{ id: "written", question: "Why us?", answer: "Written by hand", factIds: [] as string[] }],
	save: vi.fn(async (next: { answers: { id: string; question: string; answer: string; factIds: string[] }[] }) => {
		state.answers = next.answers;
		return true;
	}),
	prepare: vi.fn(),
	updateLetter: vi.fn(),
	checkFit: vi.fn(async () => ({})),
	fit: null as null | Record<string, unknown>,
	usable: true,
	defaultResumeId: null as string | null,
	documents: [] as { id: string; type: "resume" | "letter"; name: string }[],
}));

vi.mock("../hooks", async (importOriginal) => ({
	...(await importOriginal<typeof import("../hooks")>()),
	useDefaultProvider: () => ({ provider: {} }),
	useWorkspace: () => ({ settled: async () => ({ answers: state.answers }), save: state.save }),
	useSavedItems: () => ({ data: state.fit ? [state.fit] : [], isPending: false }),
	useGenerate: () => ({ run: state.checkFit, isPending: false, failure: null }),
}));
vi.mock("@tanstack/react-router", () => ({
	Link: ({ children }: { children?: ReactNode }) => <a href="/">{children}</a>,
	useRouteContext: () => ({ session: { user: { id: "owner" } } }),
}));
vi.mock("@/features/resume/editor/proposals/proposal-list", () => ({ ChangeSet: () => null }));
vi.mock("@/libs/orpc/client", () => ({
	client: {
		applications: { ai: { prepare: state.prepare } },
		coverLetters: { update: state.updateLetter },
	},
	orpc: {
		applications: {
			key: () => ["applications"],
			getById: { queryKey: ({ input }: { input: { id: string } }) => ["applications", "getById", input.id] },
		},
		career: {
			fitEvidence: {
				queryOptions: () => ({ queryKey: ["fitEvidence"], queryFn: async () => ({ usable: state.usable }) }),
			},
			profile: {
				queryOptions: () => ({
					queryKey: ["profile"],
					queryFn: async () => ({ defaultResumeId: state.defaultResumeId }),
				}),
			},
		},
		coverLetters: { key: () => ["coverLetters"] },
		documents: {
			key: () => ["documents"],
			list: { queryOptions: () => ({ queryKey: ["documents"], queryFn: async () => state.documents }) },
		},
		resume: { key: () => ["resume"] },
	},
}));

const job = (overrides: Partial<Application> = {}) =>
	({
		id: "job",
		company: "Fictional Cedar",
		role: "Engineer",
		resumeId: "resume",
		jobDescription: "Build things.",
		requirements: [],
		...overrides,
	}) as Application;

const mount = (application: Application) =>
	render(
		<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
			<I18nProvider i18n={i18n}>
				<PrepareReview application={application} disabled={false} />
			</I18nProvider>
		</QueryClientProvider>,
	);

beforeEach(() => {
	i18n.loadAndActivate({ locale: "en", messages: {} });
	sessionStorage.clear();
	state.fit = null;
	state.usable = true;
	state.defaultResumeId = null;
	state.documents = [];
	state.prepare.mockReset();
	state.updateLetter.mockReset();
	state.checkFit.mockClear();
});
afterEach(() => {
	vi.unstubAllGlobals();
});

// A prepared answer joins the ones already written; keeping it must never replace them.
it("keeps a prepared answer beside the existing answers without crypto.randomUUID (HTTP LAN origins)", async () => {
	vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });
	const review: ApplicationReview = {
		threadId: null,
		assistantText: "",
		generationStatus: "ready",
		resume: { id: "resume", data: defaultResumeData, updatedAt: new Date(), isLocked: false },
		sets: [],
		letter: null,
		answers: [{ question: "Notice period?", answer: { answer: "Two weeks", factIds: [] }, note: null }],
		failed: [],
		knowledge: { factCount: 4, storyCount: 1, fitCheckedAt: "2026-12-10T12:00:00.000Z" },
	};
	sessionStorage.setItem("career-draft:owner:prepare-review:job", JSON.stringify(review));
	mount(job());
	fireEvent.click(screen.getByRole("button", { name: "Prepare drafts" }));
	expect(await screen.findByText(/Drew on 4 facts and 1 story from Knowledge, guided by your Fit check/)).toBeVisible();
	expect(state.save).not.toHaveBeenCalled();
	fireEvent.click(await screen.findByRole("button", { name: "Keep answer" }));
	await waitFor(() => expect(state.save).toHaveBeenCalled());
	expect(await screen.findByText("Kept")).toBeVisible();
	expect(screen.getByRole("button", { name: "Done" })).toBeVisible();
	expect(state.save.mock.lastCall).toEqual([
		{
			answers: [
				{ id: "written", question: "Why us?", answer: "Written by hand", factIds: [] },
				{ id: expect.any(String), question: "Notice period?", answer: "Two weeks", factIds: [] },
			],
		},
		{ answers: [{ id: "written", question: "Why us?", answer: "Written by hand", factIds: [] }] },
	]);

	fireEvent.click(screen.getByRole("button", { name: "Undo" }));
	await screen.findByRole("button", { name: "Keep answer" });
	expect(state.answers).toEqual([{ id: "written", question: "Why us?", answer: "Written by hand", factIds: [] }]);
});

it("says why drafts can't be prepared when no resume or posting is set", async () => {
	mount(job({ resumeId: null, jobDescription: null }));
	fireEvent.click(screen.getByRole("button", { name: "Prepare drafts" }));
	const alert = await screen.findByRole("alert");
	expect(alert).toHaveTextContent("Select a resume under What you'll send, or set a default base resume");
	expect(alert).toHaveTextContent("Add the job posting");
});

it("starts from the default base resume when the job has none selected", async () => {
	state.defaultResumeId = "base";
	state.documents = [{ id: "base", type: "resume", name: "Base resume" }];
	state.usable = false;
	mount(job({ resumeId: null }));
	fireEvent.click(screen.getByRole("button", { name: "Prepare drafts" }));
	expect(await screen.findByText(/drafts start from a copy of your default base resume, “Base resume”/)).toBeVisible();
	expect(screen.queryByRole("alert")).not.toBeInTheDocument();
	await waitFor(() => expect(screen.getAllByRole("button", { name: "Prepare drafts" }).at(-1)).toBeEnabled());
});

it("offers a Fit check first, or skipping it, when there is evidence but no Fit check", async () => {
	mount(job());
	fireEvent.click(screen.getByRole("button", { name: "Prepare drafts" }));
	fireEvent.click(await screen.findByRole("button", { name: "Check fit first" }));
	expect(state.checkFit).toHaveBeenCalledWith({ task: "fit" });
	expect(screen.getByRole("button", { name: "Skip fit check" })).toBeVisible();
	expect(state.prepare).not.toHaveBeenCalled();
});

it("reuses an existing Fit check and goes straight to Prepare drafts", async () => {
	state.fit = {
		id: "fit",
		createdAt: new Date("2026-12-10T12:00:00Z"),
		outdated: false,
		data: {
			kind: "fit",
			headline: "A strong match with one gap",
			summary: "",
			requirements: [
				{ text: "Python", origin: "posting", status: "supported", evidence: "", factIds: ["f1"] },
				{ text: "Kubernetes", origin: "posting", status: "missing", evidence: "", factIds: [] },
			],
			checks: [],
			ask: null,
		},
	};
	mount(job());
	fireEvent.click(screen.getByRole("button", { name: "Prepare drafts" }));
	expect(await screen.findByText("A strong match with one gap")).toBeVisible();
	expect(screen.getByText(/1 supported · 0 partial · 1 not shown yet/)).toBeVisible();
	expect(screen.queryByRole("button", { name: "Check fit first" })).not.toBeInTheDocument();
});

it("links the kept cover letter to the application and refreshes linked document caches", async () => {
	const review: ApplicationReview = {
		threadId: null,
		assistantText: "",
		generationStatus: "ready",
		resume: { id: "tailored-res", data: defaultResumeData, updatedAt: new Date(), isLocked: false },
		sets: [],
		letter: {
			document: { id: "tailored-letter", revision: 1, content: "" },
			text: "I am excited to build reliable systems.",
			aiOperationIds: ["op-1"],
		},
		answers: [],
		failed: [],
	};
	state.updateLetter.mockResolvedValue({ id: "tailored-letter", revision: 2 });
	sessionStorage.setItem("career-draft:owner:prepare-review:job", JSON.stringify(review));
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
	render(
		<QueryClientProvider client={queryClient}>
			<I18nProvider i18n={i18n}>
				<PrepareReview application={job({ status: "saved", coverLetterId: null })} disabled={false} />
			</I18nProvider>
		</QueryClientProvider>,
	);
	fireEvent.click(screen.getByRole("button", { name: "Prepare drafts" }));
	fireEvent.click(await screen.findByRole("button", { name: "Keep letter" }));
	await waitFor(() =>
		expect(state.updateLetter).toHaveBeenCalledWith(
			expect.objectContaining({
				id: "tailored-letter",
				expectedRevision: 1,
				applicationId: "job",
			}),
		),
	);
	expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["applications"] });
	expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["documents"] });
	expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["coverLetters"] });
});
