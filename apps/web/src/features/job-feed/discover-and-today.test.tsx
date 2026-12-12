// @vitest-environment happy-dom
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mocks = vi.hoisted(() => ({
	jobs: vi.fn(),
	profile: vi.fn(),
	tailor: vi.fn(),
	markSeen: vi.fn(),
	navigate: vi.fn(),
	toast: vi.fn(),
}));

vi.mock("@/features/documents/documents-page", () => ({
	DropToImport: () => null,
}));
vi.mock("@/features/documents/use-start-document", () => ({
	useStartDocument: () => ({ startBlank: vi.fn(), trySample: vi.fn(), creating: false }),
}));
vi.mock("@/components/layout/phone-header-actions", () => ({
	PhoneHeaderActions: () => null,
}));
vi.mock("@tanstack/react-router", () => ({
	Link: ({
		children,
		to,
		search,
		hash,
		className,
	}: {
		children?: ReactNode;
		to?: string;
		search?: Record<string, string>;
		hash?: string;
		className?: string;
	}) => {
		const qs = search ? `?${new URLSearchParams(search).toString()}` : "";
		const fragment = hash ? `#${hash}` : "";
		return (
			<a href={`${to ?? ""}${qs}${fragment}`} className={className}>
				{children}
			</a>
		);
	},
	useNavigate: () => mocks.navigate,
	useRouteContext: () => ({ session: { user: { id: "user-1" } } }),
	useRouter: () => ({ navigate: mocks.navigate }),
}));
vi.mock("@reactive-resume/ui/components/toast", () => ({ toast: { add: mocks.toast } }));
vi.mock("@/libs/orpc/client", () => ({
	client: {
		jobFeed: {
			tailor: (...args: unknown[]) => mocks.tailor(...args),
			dismiss: vi.fn(),
			markSeen: (...args: unknown[]) => mocks.markSeen(...args),
		},
	},
	orpc: {
		career: {
			profile: {
				queryOptions: () => ({
					queryKey: ["profile"],
					queryFn: () => mocks.profile(),
				}),
			},
			schedules: {
				queryOptions: () => ({
					queryKey: ["schedules"],
					queryFn: async () => [],
				}),
			},
		},
		applications: { key: () => ["applications"] },
		jobFeed: {
			key: () => ["jobs"],
			status: {
				queryOptions: () => ({
					queryKey: ["status"],
					queryFn: async () => ({ managed: true, retrieval: "ready" }),
				}),
			},
			recommended: {
				queryOptions: ({ input }: { input: unknown }) => ({
					queryKey: ["jobs", input],
					queryFn: () => mocks.jobs(input),
				}),
			},
			tailor: { mutationOptions: () => ({ mutationFn: mocks.tailor }) },
			dismiss: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
			undismiss: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
		},
	},
}));

import { OpportunitiesSection } from "./opportunities-section";
import { RolesPage } from "./roles-page";
import { InitialSetupTile } from "@/features/career/today";

beforeEach(() => {
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	globalThis.localStorage?.clear();
	mocks.profile.mockReset().mockResolvedValue({
		targetRoles: ["Platform Engineer"],
		locations: ["Chicago"],
		maxOfficeDays: 0,
		minBase: { amount: 160_000, currency: "USD", period: "year" },
		excludedKeywords: ["Travel"],
		trackedAtsBoards: [{ provider: "greenhouse", slug: "cloudflare" }],
	});
	mocks.jobs.mockReset().mockResolvedValue([
		{
			id: "job-1",
			company: "Cloudflare",
			title: "Senior Platform Engineer",
			location: "Remote",
			isRemote: true,
			source: "greenhouse",
			currency: "USD",
			salaryMin: 170_000,
			salaryMax: 210_000,
			matches: ["Platform Engineer", "Remote"],
			keywordOverlap: ["Kubernetes"],
			description: "Build resilient edge infrastructure.",
			applyUrl: "https://example.test/jobs/job-1",
		},
	]);
	mocks.tailor.mockReset().mockResolvedValue({ applicationId: "app-1", created: true });
	mocks.markSeen.mockReset().mockResolvedValue(undefined);
	mocks.navigate.mockReset();
	mocks.toast.mockReset();
});

afterEach(cleanup);

function wrap(node: ReactNode) {
	const cache = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
	render(
		<I18nProvider i18n={i18n}>
			<QueryClientProvider client={cache}>{node}</QueryClientProvider>
		</I18nProvider>,
	);
}

it("shrinks the combined initial setup tile once a resume exists and allows dismissal", () => {
	const { rerender } = render(
		<I18nProvider i18n={i18n}>
			<InitialSetupTile resumeCount={0} hasMailConnected={false} hasSavedJob={false} hasPreferences={false} />
		</I18nProvider>,
	);
	expect(screen.getByTestId("initial-setup-expanded")).toBeTruthy();
	expect(screen.getByRole("heading", { name: "Start with your resume" })).toBeTruthy();
	expect(screen.getByRole("region", { name: "When you're ready" })).toBeTruthy();

	rerender(
		<I18nProvider i18n={i18n}>
			<InitialSetupTile resumeCount={1} hasMailConnected={true} hasSavedJob={false} hasPreferences={false} />
		</I18nProvider>,
	);
	expect(screen.queryByTestId("initial-setup-expanded")).toBeNull();
	expect(screen.getByTestId("initial-setup-compact")).toBeTruthy();
	expect(screen.queryByText("Connect your email")).toBeNull();
	expect(screen.getByText("Set your preferences")).toBeTruthy();

	fireEvent.click(screen.getByRole("button", { name: "Dismiss setup" }));
	expect(screen.queryByTestId("initial-setup-compact")).toBeNull();
});

it("renders Opportunity Cards on Today with View posting link to Roles and Calm bookmark action", async () => {
	wrap(<OpportunitiesSection />);
	expect(await screen.findByRole("heading", { name: "Senior Platform Engineer" })).toBeTruthy();
	expect(screen.getByRole("link", { name: "View posting" })).toHaveAttribute("href", "/dashboard/roles?job=job-1");

	fireEvent.click(screen.getByRole("button", { name: "Save Senior Platform Engineer" }));
	await waitFor(() => expect(mocks.tailor).toHaveBeenCalledWith({ id: "job-1" }, expect.anything()));
	expect(mocks.navigate).not.toHaveBeenCalled();
	expect(mocks.toast).toHaveBeenCalled();
});

it("unifies Career role preferences on Roles and auto-expands a focused posting", async () => {
	wrap(<RolesPage job="job-1" />);
	expect(await screen.findByText("Platform Engineer")).toBeTruthy();
	expect(screen.getByRole("link", { name: "Edit preferences" })).toHaveAttribute(
		"href",
		"/dashboard/career/knowledge/preferences",
	);

	const jobToggle = await screen.findByRole("button", { name: "Senior Platform Engineer" });
	expect(jobToggle).toHaveAttribute("aria-expanded", "true");
	expect(screen.getByText("Build resilient edge infrastructure.")).toBeTruthy();
	expect(mocks.markSeen).toHaveBeenCalledWith({ ids: ["job-1"] });
});

it("hides OpportunitiesSection when hideWhenEmpty is enabled and feed is empty, and suppresses uniform Strong match badges", async () => {
	mocks.jobs.mockResolvedValueOnce([]);
	wrap(<OpportunitiesSection hideWhenEmpty />);
	await waitFor(() => expect(mocks.jobs).toHaveBeenCalled());
	expect(screen.queryByRole("heading", { name: "Opportunities for you" })).toBeNull();

	cleanup();
	mocks.jobs.mockResolvedValueOnce([
		{
			id: "job-1",
			company: "Stripe",
			title: "Staff Product Engineer",
			location: "Remote",
			isRemote: true,
			source: "greenhouse",
			currency: "USD",
			salaryMin: 200_000,
			salaryMax: 240_000,
			matches: ["Staff Product Engineer", "Remote"],
			keywordOverlap: ["React"],
			description: "Build checkout.",
			applyUrl: "https://example.test/jobs/job-1",
		},
		{
			id: "job-2",
			company: "Figma",
			title: "Senior Frontend Engineer",
			location: "Remote",
			isRemote: true,
			source: "lever",
			currency: "USD",
			salaryMin: 190_000,
			salaryMax: 230_000,
			matches: ["Senior Frontend Engineer", "Remote"],
			keywordOverlap: ["TypeScript"],
			description: "Build editor.",
			applyUrl: "https://example.test/jobs/job-2",
		},
	]);
	wrap(<OpportunitiesSection />);
	expect(await screen.findByRole("heading", { name: "Staff Product Engineer" })).toBeTruthy();
	expect(screen.queryByText("Strong match")).toBeNull();
});
