// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	createMemoryHistory,
	createRootRouteWithContext,
	createRouter,
	RouterContextProvider,
} from "@tanstack/react-router";
import { renderToString } from "react-dom/server";
import { Homepage } from "./page";
import { loadLocale } from "@/libs/locale";

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

async function fixture(signedIn: boolean, load = true) {
	vi.stubGlobal("__APP_VERSION__", "test");
	await loadLocale("en-US");
	const root = createRootRouteWithContext<{ session: { user: { id: string } } | null }>()();
	const router = createRouter({
		routeTree: root,
		history: createMemoryHistory({ initialEntries: ["/"] }),
		context: { session: signedIn ? { user: { id: "fictional-account" } } : null },
	});
	if (load) await router.load();
	return (
		<RouterContextProvider router={router}>
			<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
				<I18nProvider i18n={i18n}>
					<Homepage />
				</I18nProvider>
			</QueryClientProvider>
		</RouterContextProvider>
	);
}

it("offers returning visitors direct sign-in beside the registration action", async () => {
	render(await fixture(false));
	for (const link of screen.getAllByRole("link", { name: "Sign in" })) {
		expect(link.getAttribute("href")).toBe("/auth/login");
	}
	expect(screen.getAllByRole("link", { name: "Sign in" })).toHaveLength(1);
	expect(screen.getAllByRole("link", { name: "Start your job search" })).toHaveLength(3);
});

it("takes signed-in visitors from every main CTA directly to their dashboard", async () => {
	render(await fixture(true));
	const links = screen.getAllByRole("link", { name: "Go to dashboard" });
	expect(links).toHaveLength(3);
	for (const link of links) expect(link.getAttribute("href")).toBe("/dashboard");
	expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
	expect(screen.queryByRole("link", { name: "Start your job search" })).toBeNull();
});

it("keeps build-time prerender anonymous before any route is matched", async () => {
	const html = renderToString(await fixture(true, false));
	expect(html).toContain('href="/auth/register"');
	expect(html).toContain('href="/auth/login"');
	expect(html).not.toContain('href="/dashboard"');
	expect(html).not.toContain("fictional-account");
	expect(html).toContain('id="tutorial-panel-discover"');
	expect(html).toContain("Pull structured postings from employer ATS boards or clip any role in one click");
});

it("introduces the fork's features and preserves links to the original project and author", async () => {
	render(await fixture(false));
	expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
		"Find roles, tailor one-page application packets, and track replies automatically",
	);
	expect(screen.getByRole("heading", { name: "What Reactive Apply adds on top of Reactive Resume" })).toBeVisible();
	expect(screen.getByRole("heading", { name: "Every core Reactive Resume capability stays intact" })).toBeVisible();

	expect(screen.getByRole("link", { name: "Reactive Apply source" })).toHaveAttribute(
		"href",
		"https://github.com/rdougla3/reactive-apply",
	);
	expect(screen.getByRole("link", { name: "Original project" })).toHaveAttribute(
		"href",
		"https://github.com/reactive-resume/reactive-resume",
	);
	expect(screen.getByRole("link", { name: "Amruth Pillai" })).toHaveAttribute(
		"href",
		"https://github.com/AmruthPillai",
	);
});

it("switches all five tutorial panels and keeps Previous and Next within the workflow", async () => {
	const user = userEvent.setup();
	render(await fixture(false));
	const tutorial = screen.getByRole("tablist", { name: "Application workflow tutorial steps" });
	const previous = screen.getByRole("button", { name: "Previous step" });
	const next = screen.getByRole("button", { name: "Next step" });
	expect(within(tutorial).getByRole("tab", { selected: true })).toHaveAccessibleName(/Discover & clip roles/);
	expect(previous).toBeDisabled();

	for (const step of [
		{ tab: /Discover & clip roles/, heading: /Pull structured postings/, example: "Senior Backend Engineer" },
		{
			tab: /Fit a 1-page resume/,
			heading: /Keep one master resume/,
			example: "Optional Excerpt — PostgreSQL Query Planner Tuning",
		},
		{
			tab: /Export 2-page packet & Link Hub/,
			heading: /Generate an editable cover letter/,
			example: "submission-packet.pdf",
		},
		{
			tab: /Automate inbox updates/,
			heading: /Connect read-only Gmail or IMAP/,
			example: "Matched Receipt · Cedar Labs",
		},
		{
			tab: /Focus & prep interviews/,
			heading: /Keep your board focused on active applications/,
			example: "Interview round scheduled · 2 Link Hub opens · Briefing ready",
		},
	]) {
		const tab = within(tutorial).getByRole("tab", { name: step.tab });
		await user.click(tab);
		expect(within(tutorial).getAllByRole("tab", { selected: true })).toEqual([tab]);
		const panel = screen.getByRole("tabpanel");
		expect(tab).toHaveAttribute("aria-controls", panel.id);
		expect(panel).toHaveAttribute("aria-labelledby", tab.id);
		expect(within(panel).getByRole("heading", { name: step.heading })).toBeVisible();
		expect(within(panel).getByText(step.example)).toBeVisible();
	}

	expect(next).toBeDisabled();
	await user.click(previous);
	expect(screen.getByRole("tabpanel")).toHaveAccessibleName(/Automate inbox updates/);
	await user.click(next);
	expect(screen.getByRole("tabpanel")).toHaveAccessibleName(/Focus & prep interviews/);

	await user.click(within(tutorial).getByRole("tab", { name: /Discover & clip roles/ }));
	expect(previous).toBeDisabled();
	await user.click(next);
	expect(screen.getByRole("tabpanel")).toHaveAccessibleName(/Fit a 1-page resume/);
});

it("connects the updated navigation to the tutorial, enhancements, and base platform sections", async () => {
	render(await fixture(false));
	const site = screen.getByRole("navigation", { name: "Site" });
	for (const name of ["Workflow tutorial", "Reactive Apply features", "Base platform"]) {
		const href = within(site).getByRole("link", { name }).getAttribute("href");
		expect(href).toMatch(/^#/);
		if (!href) throw new Error(`Missing navigation target for ${name}`);
		expect(document.querySelector(href)).not.toBeNull();
	}
});
