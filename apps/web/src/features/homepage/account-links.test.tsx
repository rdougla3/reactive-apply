// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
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
});

it("introduces email tracking before job discovery and credits the original project", async () => {
	render(await fixture(false));
	expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Your inbox.Your next opportunity.");
	expect(screen.getByRole("heading", { name: "Connect your email" })).toBeVisible();
	expect(screen.getByText("Unmatched application receipts wait for your confirmation.")).toBeVisible();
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
