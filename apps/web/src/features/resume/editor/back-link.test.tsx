// @vitest-environment happy-dom
import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import {
	clearEditorReturnLocations,
	rememberApplicationWorkspaceReturn,
	rememberDashboardPathname,
} from "./return-location";

const context = vi.hoisted(() => ({
	params: {} as { resumeId?: string; coverLetterId?: string },
	search: {} as { applicationId?: string },
	letter: null as { id: string; sourceApplicationId: string | null } | null,
	resume: null as { id: string; applicationId?: string | null } | null,
	applications: [
		{ id: "job-a", company: "Lumen", resumeId: "shared", coverLetterId: "letter-a" },
		{ id: "job-b", company: "Orbit", resumeId: "shared", coverLetterId: "letter-b" },
	],
}));
vi.mock("@tanstack/react-router", () => ({
	useParams: () => context.params,
	useSearch: () => context.search,
	Link: ({
		to,
		params = {},
		search = {},
		children,
		...props
	}: {
		to: string;
		params?: { applicationId?: string; tab?: string };
		search?: Record<string, string | boolean | undefined>;
		children?: ReactNode;
	}) => {
		let path = to;
		if (to === "/dashboard/applications/$applicationId/{-$tab}" && params.applicationId) {
			path = `/dashboard/applications/${params.applicationId}${params.tab ? `/${params.tab}` : ""}`;
		}
		const query = new URLSearchParams();
		for (const [key, value] of Object.entries(search)) {
			if (value !== undefined) query.set(key, String(value));
		}
		const qs = query.toString();
		return (
			<a {...props} href={qs ? `${path}?${qs}` : path}>
				{children}
			</a>
		);
	},
}));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: context.applications }) }));
vi.mock("@/features/applications/queries", () => ({ applicationsListQueryOptions: () => ({}) }));
vi.mock("@/features/letters/store", () => ({
	useLetterEditorStore: (select: (state: { letter: typeof context.letter }) => unknown) =>
		select({ letter: context.letter }),
}));
vi.mock("@/features/resume/builder/draft", () => ({
	useResumeStore: (select: (state: { resume: typeof context.resume }) => unknown) => select({ resume: context.resume }),
}));
const { BackLink } = await import("./chrome");

beforeEach(() => {
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	clearEditorReturnLocations();
});

afterEach(() => {
	cleanup();
	clearEditorReturnLocations();
});

it.each([
	{
		params: { resumeId: "shared" },
		search: { applicationId: "job-b" },
		company: "Orbit",
		href: "/dashboard/applications/job-b",
	},
	{
		params: { coverLetterId: "letter-a" },
		search: {},
		company: "Lumen",
		href: "/dashboard/applications/job-a",
	},
	{ params: { resumeId: "shared" }, search: {}, company: null, href: "/dashboard/documents" },
	{ params: { resumeId: "unlinked" }, search: {}, company: null, href: "/dashboard/documents" },
])(
	"returns document to its selected application workspace or Documents without forcing details=true: $href",
	({ params, search, company, href }) => {
		context.params = params;
		context.search = search;
		// Stale draft stores from another editor must not steal navigation.
		context.letter = { id: "stale-letter", sourceApplicationId: "job-a" };
		context.resume = { id: "stale-resume", applicationId: "job-a" };
		render(<BackLink />);
		expect(screen.getByRole("link", { name: company ? `Back to ${company}` : "Back to documents" })).toHaveAttribute(
			"href",
			href,
		);
	},
);

it("returns to the last application workspace tab the user was on (e.g. Apply or Fit)", () => {
	rememberDashboardPathname("/dashboard/applications/job-b/apply");
	rememberApplicationWorkspaceReturn("job-b", { tab: "apply" });
	context.params = { coverLetterId: "letter-b" };
	context.search = { applicationId: "job-b" };
	render(<BackLink />);
	expect(screen.getByRole("link", { name: "Back to Orbit" })).toHaveAttribute(
		"href",
		"/dashboard/applications/job-b/apply",
	);
	cleanup();

	rememberDashboardPathname("/dashboard/applications/job-a/fit");
	rememberApplicationWorkspaceReturn("job-a", { tab: "fit", details: true });
	context.params = { resumeId: "shared" };
	context.search = {};
	render(<BackLink />);
	expect(screen.getByRole("link", { name: "Back to Lumen" })).toHaveAttribute(
		"href",
		"/dashboard/applications/job-a/fit?details=true",
	);
});

it("returns to Documents when a tailored letter was opened from Documents rather than an application", () => {
	rememberDashboardPathname("/dashboard/documents");
	rememberApplicationWorkspaceReturn("job-a", { tab: "apply" });
	context.params = { coverLetterId: "letter-a" };
	context.search = {};
	context.letter = { id: "letter-a", sourceApplicationId: "job-a" };
	render(<BackLink />);
	expect(screen.getByRole("link", { name: "Back to documents" })).toHaveAttribute("href", "/dashboard/documents");
});
