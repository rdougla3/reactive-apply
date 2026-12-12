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
import { careerProfileDataSchema } from "@reactive-resume/schema/career";
import { ApplicantIntegrations } from "./applicant-integrations";
import { ProfileSettings } from "./profile";
import { loadLocale } from "@/libs/locale";

const api = vi.hoisted(() => ({
	hub: null as {
		userId: string;
		handle: string;
		displayName: string;
		headline: string | null;
		headerMode: "alongside" | "consolidate";
		enabled: boolean;
		publicUrl: string;
		items: Array<{ id: string; label: string; url: string; skillTags: string[]; icon: string | null }>;
	} | null,
	appProfile: null as {
		data: ReturnType<typeof applicationProfileDataSchema.parse>;
		revision: string;
		reviewedAt: string;
	} | null,
	upsertHub: vi.fn(),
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
			career: {
				profile: emptyQuery("careerProfile", () => careerProfileDataSchema.parse({})),
				updateProfile: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
			},
			linkHub: {
				key: () => ["linkHub"],
				getMine: emptyQuery("linkHub", () => api.hub),
				upsert: { mutationOptions: () => ({ mutationFn: api.upsertHub }) },
			},
			mailSync: {
				key: () => ["mailSync"],
				listConnections: emptyQuery("mailConnections", () => []),
				integrationStatus: emptyQuery("mailStatus", () => ({
					encryptionConfigured: true,
					googleOAuthConfigured: false,
					gmailConnectAllowed: false,
					webPushConfigured: false,
					vapidPublicKey: null,
				})),
				connectImap: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
				createGmailConnectUrl: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
				disconnect: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
				requestBackfill: { mutationOptions: () => ({ mutationFn: vi.fn() }) },
			},
		},
	};
});

beforeEach(async () => {
	await loadLocale("en-US");
	api.hub = null;
	api.upsertHub.mockReset();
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

it("links Application profile directly to Hosted Link Hub setup", async () => {
	await renderWithSession(<ProfileSettings />);
	const setup = await screen.findByRole("link", { name: "Set up Link Hub" });
	expect(setup.getAttribute("href")).toBe("/dashboard/settings/preferences#link-hub");
	expect(
		screen.getByText("Use your saved links in a per-application Link Hub to see when recruiters visit"),
	).toBeVisible();
});

it("prefills handle, display name, and links from Application profile on first Link Hub setup", async () => {
	await renderWithSession(<ApplicantIntegrations />);
	expect(await screen.findByLabelText("Handle")).toHaveValue("alexmorgan");
	expect(screen.getByLabelText("Display name")).toHaveValue("Alex Morgan");
	const urls = screen.getAllByLabelText("Link URL") as HTMLInputElement[];
	expect(urls.map((input) => input.value)).toEqual(["https://alex.example.com", "https://github.com/alexmorgan"]);
});

it("offers one-click import for new Application profile links when Link Hub already exists", async () => {
	const user = userEvent.setup();
	api.hub = {
		userId: "user-1",
		handle: "alex",
		displayName: "Alex Morgan",
		headline: null,
		headerMode: "alongside",
		enabled: true,
		publicUrl: "https://example.com/u/alex",
		items: [{ id: "1", label: "Portfolio", url: "https://alex.example.com", skillTags: [], icon: null }],
	};

	await renderWithSession(<ApplicantIntegrations />);
	const importBtn = await screen.findByRole("button", { name: "Import links from Application profile" });
	await user.click(importBtn);
	const urls = screen.getAllByLabelText("Link URL") as HTMLInputElement[];
	expect(urls.map((input) => input.value)).toEqual(["https://alex.example.com", "https://github.com/alexmorgan"]);
});
