// @vitest-environment happy-dom
import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	createMemoryHistory,
	createRootRouteWithContext,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
} from "@tanstack/react-router";
import { applicationProfileDataSchema } from "@reactive-resume/schema/application-profile";
import { LinkHubSettings } from "./link-hub";
import { ProfileSettings } from "./profile";
import { loadLocale } from "@/libs/locale";

const api = vi.hoisted(() => ({
	hub: null as {
		userId: string;
		handle: string;
		displayName: string;
		headline: string | null;
		linkLabel: string | null;
		headerMode: "alongside" | "consolidate";
		enabled: boolean;
		publicUrl: string;
		items: Array<{ id: string; label: string; url: string; skillTags: string[]; icon: string | null }>;
	} | null,
	provider: {
		enabled: false,
		mintEndpoint: "",
		hasApiKey: false,
		apiKeyPreview: null as string | null,
		linkLabel: "",
		headerMode: "alongside" as "alongside" | "consolidate",
		lastTestedAt: null as string | null,
		lastTestStatus: null as "success" | "failure" | null,
		callbackUrl: "https://applicant.example.com/api/openapi/link-hub/events",
		encryptionConfigured: true,
	},
	appProfile: null as {
		data: ReturnType<typeof applicationProfileDataSchema.parse>;
		revision: string;
		reviewedAt: string;
	} | null,
	upsertHub: vi.fn(),
	upsertProvider: vi.fn(),
	testProvider: vi.fn(),
	deleteProvider: vi.fn(),
}));

vi.mock("@/libs/orpc/client", () => {
	const emptyQuery = <T,>(key: string, get: () => T) => ({
		key: () => [key],
		queryKey: () => [key],
		queryOptions: () => ({ queryKey: [key], queryFn: async () => get() }),
	});
	return {
		client: {},
		orpc: {
			applicationProfile: {
				get: emptyQuery("appProfile", () => api.appProfile),
			},
			linkHub: {
				key: () => ["linkHub"],
				getMine: emptyQuery("linkHub", () => api.hub),
				getCustomProvider: emptyQuery("linkHubProvider", () => api.provider),
				upsert: { mutationOptions: () => ({ mutationFn: api.upsertHub }) },
				upsertCustomProvider: { mutationOptions: () => ({ mutationFn: api.upsertProvider }) },
				testCustomProvider: { mutationOptions: () => ({ mutationFn: api.testProvider }) },
				deleteCustomProvider: { mutationOptions: () => ({ mutationFn: api.deleteProvider }) },
			},
		},
	};
});

beforeEach(async () => {
	await loadLocale("en-US");
	api.hub = null;
	api.provider = {
		enabled: false,
		mintEndpoint: "",
		hasApiKey: false,
		apiKeyPreview: null,
		linkLabel: "",
		headerMode: "alongside",
		lastTestedAt: null,
		lastTestStatus: null,
		callbackUrl: "https://applicant.example.com/api/openapi/link-hub/events",
		encryptionConfigured: true,
	};
	api.upsertHub.mockReset();
	api.upsertProvider.mockReset();
	api.testProvider.mockReset();
	api.deleteProvider.mockReset();
	api.appProfile = {
		revision: "rev-1",
		reviewedAt: "2026-12-12T10:00:00Z",
		data: applicationProfileDataSchema.parse({
			givenName: "Alex",
			familyName: "Morgan",
			links: [
				{ label: "Portfolio", url: "https://alex.example.com" },
				{ label: "GitHub", url: "https://github.com/alexmorgan" },
			],
		}),
	};
});

afterEach(() => {
	cleanup();
});

async function renderWithSession(node: ReactNode) {
	const root = createRootRouteWithContext<{
		session: { user: { id: string; name: string; username: string; timezone: string } };
	}>()({ component: () => <Outlet /> });
	const dashboard = createRoute({
		getParentRoute: () => root,
		path: "dashboard",
		component: () => <>{node}</>,
	});
	const router = createRouter({
		routeTree: root.addChildren([dashboard]),
		history: createMemoryHistory({ initialEntries: ["/dashboard"] }),
		context: {
			session: {
				user: { id: "user-1", name: "Alex Morgan", username: "alexmorgan", timezone: "UTC" },
			},
		},
	});
	await router.load();
	const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	return render(
		<QueryClientProvider client={queryClient}>
			<I18nProvider i18n={i18n}>
				<RouterProvider router={router} />
			</I18nProvider>
		</QueryClientProvider>,
	);
}

it("links Application profile directly to the dedicated Link Hub settings tab", async () => {
	await renderWithSession(<ProfileSettings />);
	const setup = await screen.findByRole("link", { name: "Set up Link Hub" });
	expect(setup.getAttribute("href")).toBe("/dashboard/settings/link-hub");
	expect(
		screen.getByText("Use your saved links in a per-application Link Hub to see when recruiters visit"),
	).toBeVisible();
});

it("prefills handle, display name, and links from Application profile on first Link Hub setup", async () => {
	await renderWithSession(<LinkHubSettings />);
	expect(await screen.findByLabelText("Handle")).toHaveValue("alexmorgan");
	expect(screen.getByLabelText("Display name")).toHaveValue("Alex Morgan");
	const urls = screen.getAllByLabelText("Link URL") as HTMLInputElement[];
	expect(urls.map((input) => input.value)).toEqual(["https://alex.example.com", "https://github.com/alexmorgan"]);
});

it("saves and tests a custom pass minter and displays the OpenAPI callback endpoint", async () => {
	const user = userEvent.setup();
	api.upsertProvider.mockResolvedValue({ ...api.provider, enabled: true, hasApiKey: true });
	api.testProvider.mockResolvedValue({
		ok: true,
		sampleUrl: "https://portfolio.example.com/p/testcheck",
		testedAt: "2026-12-13T10:00:00Z",
	});

	await renderWithSession(<LinkHubSettings />);
	const endpointInput = await screen.findByLabelText("Minting API endpoint");
	const keyInput = screen.getByLabelText("API key");
	const [, customLabelInput] = screen.getAllByLabelText("Header link label");
	if (!customLabelInput) throw new Error("Missing Custom pass minter Header link label field");

	await user.type(endpointInput, "https://portfolio.example.com/api/passes/mint");
	await user.type(keyInput, "secret-mint-token-12345678");
	await user.type(customLabelInput, "Portfolio");
	await user.click(screen.getByRole("switch", { name: "Enable custom pass minter" }));
	await user.click(screen.getByRole("button", { name: "Test connection" }));

	expect(api.testProvider).toHaveBeenCalledWith(
		{
			mintEndpoint: "https://portfolio.example.com/api/passes/mint",
			apiKey: "secret-mint-token-12345678",
		},
		expect.anything(),
	);

	await user.click(screen.getByRole("button", { name: "Save pass minter" }));
	expect(api.upsertProvider).toHaveBeenCalledWith(
		{
			enabled: true,
			mintEndpoint: "https://portfolio.example.com/api/passes/mint",
			apiKey: "secret-mint-token-12345678",
			linkLabel: "Portfolio",
			headerMode: "alongside",
		},
		expect.anything(),
	);
	expect(screen.getAllByText("The label prints in place of the address. Empty prints the address.")).toHaveLength(2);

	expect(screen.getByText("POST https://applicant.example.com/api/openapi/link-hub/events")).toBeVisible();
	expect(screen.getByRole("link", { name: "OpenAPI spec (/openapi.json)" }).getAttribute("href")).toBe(
		"https://applicant.example.com/openapi.json",
	);
});

it("offers one-click import for new Application profile links when Link Hub already exists", async () => {
	const user = userEvent.setup();
	api.hub = {
		userId: "user-1",
		handle: "alex",
		displayName: "Alex Morgan",
		headline: null,
		linkLabel: null,
		headerMode: "alongside",
		enabled: true,
		publicUrl: "https://example.com/u/alex",
		items: [{ id: "1", label: "Portfolio", url: "https://alex.example.com", skillTags: [], icon: null }],
	};

	await renderWithSession(<LinkHubSettings />);
	const importBtn = await screen.findByRole("button", { name: "Import links from Application profile" });
	await user.click(importBtn);
	const urls = screen.getAllByLabelText("Link URL") as HTMLInputElement[];
	expect(urls.map((input) => input.value)).toEqual(["https://alex.example.com", "https://github.com/alexmorgan"]);
});
