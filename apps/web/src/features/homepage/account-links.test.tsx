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
import Cookies from "js-cookie";
import { renderToString } from "react-dom/server";
import { Homepage } from "./page";
import { ThemeProvider } from "@/features/theme/provider";
import { loadLocale } from "@/libs/locale";

afterEach(() => {
	cleanup();
	Cookies.remove("theme");
	document.documentElement.classList.remove("dark");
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
					<ThemeProvider theme="system">
						<Homepage />
					</ThemeProvider>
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
	expect(html).toContain('id="tutorial-panel-resume"');
	expect(html).toContain("Start from your existing resume and record key facts once");
});

it("presents one unified product story while preserving attribution links to Reactive Resume", async () => {
	render(await fixture(false));
	expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
		"Find roles, tailor one-page application packets, and track replies automatically",
	);
	expect(screen.getByRole("heading", { name: "Your first five minutes after signing in" })).toBeVisible();
	expect(screen.getByRole("heading", { name: "Standalone tools and privacy defaults" })).toBeVisible();
	expect(screen.queryByText(/adds on top of Reactive Resume/i)).toBeNull();

	expect(screen.getByRole("link", { name: "Chrome extension" })).toHaveAttribute(
		"href",
		"https://chromewebstore.google.com/detail/reactive-apply/mneaeejhamebhaimkjigkkdmjefghmda",
	);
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

it("switches all five tutorial panels via click, keyboard arrows, and Previous / Next controls", async () => {
	const user = userEvent.setup();
	render(await fixture(false));
	const tutorial = screen.getByRole("tablist", { name: "Application workflow tutorial steps" });
	expect(within(tutorial).getByRole("tab", { selected: true })).toHaveAccessibleName(/Build your resume & facts/);
	expect(screen.getByRole("button", { name: "Previous step" })).toBeDisabled();

	for (const step of [
		{
			tab: /Build your resume & facts/,
			heading: /Start from your existing resume/,
			example: "Lead Systems Engineer · Northwind Labs",
		},
		{
			tab: /Find or save roles/,
			heading: /Review matched openings/,
			example: "Senior Backend Engineer",
		},
		{
			tab: /Tailor & export packet/,
			heading: /Fit a one-page resume/,
			example: "application-packet.pdf",
		},
		{
			tab: /Track visits & replies/,
			heading: /See when recruiters visit your links/,
			example: "Recruiter visit · Northwind Labs",
		},
		{
			tab: /Prepare & compare offers/,
			heading: /Stay focused on active applications/,
			example: "Interview scheduled · 2 Link Hub opens · Briefing ready",
		},
	]) {
		const tab = within(tutorial).getByRole("tab", { name: step.tab });
		await user.click(tab);
		expect(within(tutorial).getAllByRole("tab", { selected: true })).toEqual([tab]);
		const panel = screen.getByRole("tabpanel");
		expect(panel).toHaveAttribute("aria-labelledby", tab.id);
		expect(within(panel).getByRole("heading", { name: step.heading })).toBeVisible();
		expect(within(panel).getByText(step.example)).toBeVisible();
	}

	expect(screen.getByRole("button", { name: "Next step" })).toBeDisabled();
	await user.click(screen.getByRole("button", { name: "Previous step" }));
	expect(screen.getByRole("tabpanel")).toHaveAccessibleName(/Track visits & replies/);
	await user.click(screen.getByRole("button", { name: "Next step" }));
	expect(screen.getByRole("tabpanel")).toHaveAccessibleName(/Prepare & compare offers/);

	// Verify keyboard arrow navigation across tabs.
	const firstTab = within(tutorial).getByRole("tab", { name: /Build your resume & facts/ });
	await user.click(firstTab);
	firstTab.focus();
	await user.keyboard("{ArrowRight}");
	expect(screen.getByRole("tabpanel")).toHaveAccessibleName(/Find or save roles/);
});

it("connects header navigation anchors and toggles theme overriding back to system", async () => {
	const user = userEvent.setup();
	render(await fixture(false));
	const site = screen.getByRole("navigation", { name: "Site" });
	for (const name of ["How it works", "Getting started"]) {
		const href = within(site).getByRole("link", { name }).getAttribute("href");
		expect(href).toMatch(/^#/);
		if (!href) throw new Error(`Missing navigation target for ${name}`);
		expect(document.querySelector(href)).not.toBeNull();
	}

	const toggle = screen.getByRole("button", { name: /Switch to dark theme/i });
	await user.click(toggle);
	expect(document.documentElement.classList.contains("dark")).toBe(true);
	expect(Cookies.get("theme")).toBe("dark");

	await user.click(toggle);
	expect(document.documentElement.classList.contains("dark")).toBe(false);
	expect(Cookies.get("theme")).toBe("system");
});
