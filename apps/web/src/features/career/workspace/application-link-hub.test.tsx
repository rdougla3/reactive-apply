// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRouter, RouterContextProvider } from "@tanstack/react-router";
import { ApplicationLinkHubRow } from "./application-link-hub";
import { setAccountScope } from "@/libs/auth/account-scope";
import { loadLocale } from "@/libs/locale";

const api = vi.hoisted(() => ({
	hub: null as { enabled: boolean; handle: string; publicUrl: string } | null,
	provider: null as { enabled: boolean; mintEndpoint: string } | null,
	engagement: null as {
		token: string;
		url: string;
		openCount: number;
		clickCount: number;
		firstOpenedAt: string | null;
		lastOpenedAt: string | null;
		clickedItems: Array<{ itemId: string | null; label: string; clicks: number }>;
	} | null,
	ensureRef: vi.fn(),
}));

vi.mock("@/libs/orpc/client", () => ({
	orpc: {
		linkHub: {
			key: () => ["linkHub"],
			getMine: {
				queryOptions: () => ({
					queryKey: ["linkHub", "getMine"],
					queryFn: async () => api.hub,
				}),
			},
			getCustomProvider: {
				queryOptions: () => ({
					queryKey: ["linkHub", "customProvider"],
					queryFn: async () => api.provider,
				}),
			},
			applicationEngagement: {
				queryOptions: ({ input }: { input: { applicationId: string } }) => ({
					queryKey: ["linkHub", "engagement", input.applicationId],
					queryFn: async () => api.engagement,
				}),
			},
			mintApplicationRef: {
				mutationOptions: () => ({
					mutationFn: api.ensureRef,
				}),
			},
		},
	},
}));

beforeEach(async () => {
	await loadLocale("en-US");
	setAccountScope("user-1");
	api.hub = null;
	api.provider = null;
	api.engagement = null;
	api.ensureRef.mockReset();
});

afterEach(() => {
	cleanup();
});

async function renderRow() {
	const router = createRouter({
		routeTree: createRootRoute(),
		history: createMemoryHistory({ initialEntries: ["/dashboard/applications/app-1/apply"] }),
	});
	await router.load();
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<RouterContextProvider router={router}>
			<QueryClientProvider client={queryClient}>
				<I18nProvider i18n={i18n}>
					<ApplicationLinkHubRow applicationId="app-1" />
				</I18nProvider>
			</QueryClientProvider>
		</RouterContextProvider>,
	);
}

it("prompts to set up Link Hub when disabled or unconfigured", async () => {
	api.hub = null;
	await renderRow();
	const setupLink = await screen.findByRole("link", { name: "Set up Link Hub" });
	expect(setupLink.getAttribute("href")).toBe("/dashboard/settings/link-hub");
	expect(
		screen.getByText("Set up your Link Hub to include a unique portfolio link and see when recruiters visit"),
	).toBeVisible();
});

it("lets the user mint a tracked link when custom pass minter is enabled without a Hosted Link Hub", async () => {
	const user = userEvent.setup();
	api.hub = null;
	api.provider = { enabled: true, mintEndpoint: "https://portfolio.example.com/api/passes/mint" };
	api.engagement = null;
	api.ensureRef.mockImplementation(async () => {
		api.engagement = {
			token: "k7m9x2p4",
			url: "https://portfolio.example.com/p/k7m9x2p4",
			openCount: 0,
			clickCount: 0,
			firstOpenedAt: null,
			lastOpenedAt: null,
			clickedItems: [],
		};
		return { token: "k7m9x2p4", url: "https://portfolio.example.com/p/k7m9x2p4", headerMode: "alongside" };
	});

	await renderRow();
	const createBtn = await screen.findByRole("button", { name: "Create link" });
	await user.click(createBtn);
	expect(api.ensureRef).toHaveBeenCalledWith({ applicationId: "app-1" }, expect.anything());
	await waitFor(() => expect(screen.getByText("portfolio.example.com/p/k7m9x2p4")).toBeVisible());
	expect(screen.getByText(/No recruiter visits yet/)).toBeVisible();
});

it("displays live recruiter open and click counts when visits are recorded", async () => {
	api.hub = { enabled: true, handle: "alex", publicUrl: "https://example.com/u/alex" };
	api.engagement = {
		token: "k7m9x2p4",
		url: "https://example.com/u/alex/k7m9x2p4",
		openCount: 2,
		clickCount: 1,
		firstOpenedAt: "2026-12-10T10:00:00Z",
		lastOpenedAt: "2026-12-11T15:00:00Z",
		clickedItems: [{ itemId: "item-1", label: "Portfolio", clicks: 1 }],
	};

	await renderRow();
	expect(await screen.findByText(/2 human opens · 1 link click/)).toBeVisible();
	expect(screen.getByRole("link", { name: "Manage" }).getAttribute("href")).toBe("/dashboard/settings/link-hub");
	expect(screen.getByRole("button", { name: "Copy link" })).toBeVisible();
});
