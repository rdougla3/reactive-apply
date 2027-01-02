// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mocks = vi.hoisted(() => ({
	jobs: vi.fn(),
	tailor: vi.fn(),
	dismiss: vi.fn(),
	restore: vi.fn(),
	navigate: vi.fn(),
	toast: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@reactive-resume/ui/components/toast", () => ({ toast: { add: mocks.toast } }));
vi.mock("@/libs/orpc/client", () => ({
	client: {
		jobFeed: {
			tailor: (...args: unknown[]) => mocks.tailor(...args),
			dismiss: (...args: unknown[]) => mocks.dismiss(...args),
			markSeen: vi.fn(async () => undefined),
		},
	},
	orpc: {
		career: {
			profile: { queryOptions: () => ({ queryKey: ["profile"], queryFn: async () => ({ maxOfficeDays: 0 }) }) },
		},
		applications: { key: () => ["applications"] },
		jobFeed: {
			status: {
				queryOptions: () => ({ queryKey: ["status"], queryFn: async () => ({ managed: true, retrieval: "ready" }) }),
			},
			key: () => ["jobs"],
			recommended: {
				queryOptions: ({ input }: { input: unknown }) => ({
					queryKey: ["jobs", input],
					queryFn: () => mocks.jobs(input),
				}),
			},
			tailor: { mutationOptions: () => ({ mutationFn: mocks.tailor }) },
			dismiss: { mutationOptions: () => ({ mutationFn: mocks.dismiss }) },
			undismiss: { mutationOptions: () => ({ mutationFn: mocks.restore }) },
		},
	},
}));
import { RecommendedFeed } from "./recommended-feed";

beforeEach(() => {
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	mocks.jobs.mockReset().mockResolvedValue([
		{
			id: "job",
			company: "Sample Labs",
			title: "Software engineer",
			location: "Chicago",
			source: "lever",
			currency: null,
			salaryMin: null,
			salaryMax: null,
			matches: ["Software engineer"],
			applyUrl: "https://example.test/job",
		},
	]);
	mocks.tailor.mockReset().mockResolvedValue({ applicationId: "application", created: true });
	mocks.dismiss.mockReset().mockResolvedValue(undefined);
	mocks.restore.mockReset().mockResolvedValue(undefined);
	mocks.navigate.mockReset();
	mocks.toast.mockReset();
});
afterEach(cleanup);
function mount() {
	const cache = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
	render(
		<I18nProvider i18n={i18n}>
			<QueryClientProvider client={cache}>
				<RecommendedFeed />
			</QueryClientProvider>
		</I18nProvider>,
	);
	return cache;
}

it("saves a Draft and navigates directly to its Apply workspace without blocking on feed refetch", async () => {
	const cache = mount();
	const invalidate = vi.spyOn(cache, "invalidateQueries");
	const button = await screen.findByRole("button", { name: "Tailor & draft" });
	// Simulate a slow/hanging feed rebuild after initial load: navigation must not wait on it.
	mocks.jobs.mockImplementation(() => new Promise(() => {}));
	fireEvent.click(button);
	await waitFor(() => expect(mocks.tailor).toHaveBeenCalledWith({ id: "job" }, expect.anything()));
	await waitFor(() =>
		expect(mocks.navigate).toHaveBeenCalledWith({
			to: "/dashboard/applications/$applicationId/{-$tab}",
			params: { applicationId: "application", tab: "apply" },
		}),
	);
	expect(invalidate).toHaveBeenCalledWith({ queryKey: ["applications"] });
	expect(invalidate).toHaveBeenCalledWith({ queryKey: ["jobs"], refetchType: "none" });
});
it("dismisses a job and offers an undo action that restores it", async () => {
	mount();
	fireEvent.click(await screen.findByRole("button", { name: "Not for me" }));
	await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
	const call = mocks.toast.mock.calls[0];
	if (!call) throw new Error("Undo toast missing");
	call[0].actionProps.onClick();
	await waitFor(() => expect(mocks.restore).toHaveBeenCalledWith({ id: "job" }, expect.anything()));
});
it("submits search and displays the saved remote preference", async () => {
	mount();
	await screen.findByRole("button", { name: "Software engineer" });
	await waitFor(() => expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "true"));
	fireEvent.change(screen.getByRole("textbox", { name: "Search roles" }), { target: { value: "systems" } });
	fireEvent.click(screen.getByRole("button", { name: "Search" }));
	await waitFor(() => expect(mocks.jobs).toHaveBeenCalledWith(expect.objectContaining({ query: "systems" })));
});
it("shows a retry action when the job feed cannot load initially, but preserves cached roles if a background refetch fails", async () => {
	mocks.jobs.mockRejectedValueOnce(new Error("Offline"));
	mount();
	expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();

	cleanup();
	mocks.jobs.mockReset();
	mocks.jobs
		.mockResolvedValueOnce([
			{
				id: "job",
				company: "Sample Labs",
				title: "Software engineer",
				location: "Chicago",
				source: "lever",
				currency: null,
				salaryMin: null,
				salaryMax: null,
				unseen: true,
				newToday: true,
				matches: ["Software engineer"],
				applyUrl: "https://example.test/job",
			},
		])
		.mockRejectedValueOnce(new Error("Transient timeout"));
	const cache = mount();
	const title = await screen.findByRole("button", { name: "Software engineer" });
	expect(screen.getByText("New")).toBeTruthy();

	// Expanding marks seen optimistically without firing a redundant recommended query.
	fireEvent.click(title);
	expect(screen.queryByText("New")).toBeNull();
	expect(mocks.jobs).toHaveBeenCalledTimes(1);

	// Simulate a failed background refetch: cached roles must remain visible on screen.
	await cache.invalidateQueries({ queryKey: ["jobs"] });
	await waitFor(() => expect(mocks.jobs).toHaveBeenCalledTimes(2));
	expect(screen.getByRole("button", { name: "Software engineer" })).toBeTruthy();
	expect(screen.queryByText("Couldn't load this. Your saved data hasn't changed.")).toBeNull();
});

it("bulk saves selected jobs without navigating away from review", async () => {
	mount();
	fireEvent.click(await screen.findByRole("checkbox", { name: "Select Software engineer" }));
	fireEvent.click(screen.getByRole("button", { name: "Tailor & draft selected" }));
	await waitFor(() => expect(mocks.tailor).toHaveBeenCalledWith({ id: "job" }));
	expect(mocks.navigate).not.toHaveBeenCalled();
});
it("expands provenance and check details on demand without contradicting structured salary", async () => {
	mocks.jobs.mockResolvedValue([
		{
			id: "job",
			company: "Sample Labs",
			title: "Software engineer",
			location: "Chicago",
			isRemote: true,
			source: "lever",
			currency: "USD",
			salaryMin: 190_000,
			salaryMax: 230_000,
			unknowns: ["salary", "office"],
			matches: ["Software engineer"],
			applyUrl: "https://example.test/job",
		},
	]);
	mount();
	const title = await screen.findByRole("button", { name: "Software engineer" });
	expect(screen.getByText(/USD 190k–230k/)).toBeTruthy();
	expect(title).toHaveAttribute("aria-expanded", "false");
	fireEvent.click(title);
	expect(title).toHaveAttribute("aria-expanded", "true");
	expect(screen.getByText("Matches: Software engineer")).toBeTruthy();
	expect(screen.queryByText("Salary not listed")).toBeNull();
	expect(screen.queryByText("Workplace not stated")).toBeNull();
});
