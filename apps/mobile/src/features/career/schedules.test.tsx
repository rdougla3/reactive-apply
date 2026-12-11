import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ScheduleScreen } from "./schedules";

const mockSave = jest.fn(async (_input: unknown, _options: unknown) => ({ id: "created-schedule" }));
const mockBack = jest.fn();
const mockParams = { id: "new" };
const mockStatus = jest.fn(async () => ({ discoveryManaged: true, search: true }));
const mockSchedules: unknown[] = [];
jest.mock("expo-router", () => ({
	useLocalSearchParams: () => mockParams,
	useRouter: () => ({ back: mockBack }),
}));
jest.mock("@/auth/session", () => ({ getAccountScope: () => "synthetic-account" }));
jest.mock("@/api/client", () => ({
	client: {
		webAccess: { status: () => mockStatus() },
		career: { saveSchedule: (input: unknown, options: unknown) => mockSave(input, options) },
	},
}));
jest.mock("@/data", () => ({
	useCareerSchedules: () => ({ data: mockSchedules }),
	useAIProviders: () => ({ data: [] }),
	useSettings: () => ({ data: { notificationCategories: {} }, save: async () => undefined }),
	useDataBackend: () => ({ backend: { kind: "real" } }),
}));
jest.mock("@/data/clock", () => ({ timeZone: () => "UTC", zonedParts: () => ({ date: "2026-12-11", time: "08:00" }) }));
jest.mock("./shared", () => ({ ResourceState: ({ children }: { children: React.ReactNode }) => children }));
jest.mock("@/ui", () => {
	const { Text, View, Pressable, TextInput } = require("react-native");
	return {
		Text,
		SheetScreen: ({ children, footer }: { children: React.ReactNode; footer: React.ReactNode }) => (
			<View>
				{children}
				{footer}
			</View>
		),
		FooterBar: View,
		ListRow: ({ title, trailing }: { title: string; trailing: React.ReactNode }) => (
			<View>
				<Text>{title}</Text>
				{typeof trailing === "object" ? trailing : null}
			</View>
		),
		TextField: ({ label, ...props }: { label: string }) => <TextInput accessibilityLabel={label} {...props} />,
		Button: ({ label, onPress, disabled }: { label: string; onPress: () => void; disabled: boolean }) => (
			<Pressable accessibilityLabel={label} disabled={disabled} onPress={onPress}>
				<Text>{label}</Text>
			</Pressable>
		),
		Switch: () => null,
		Segmented: () => null,
		haptic: jest.fn(),
	};
});

test("creates an approved managed discovery schedule without an AI connection", async () => {
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	const cache = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
	try {
		const view = await render(
			<I18nProvider i18n={i18n}>
				<QueryClientProvider client={cache}>
					<ScheduleScreen />
				</QueryClientProvider>
			</I18nProvider>,
		);
		await fireEvent.changeText(await view.findByLabelText("Look for"), "Platform engineer");
		await waitFor(() => expect(view.getByLabelText("Save")).toBeEnabled());
		await fireEvent.press(view.getByLabelText("Save"));
		await waitFor(() =>
			expect(mockSave).toHaveBeenCalledWith(
				expect.objectContaining({
					id: undefined,
					kind: "discovery",
					query: "Platform engineer",
					discoveryPolicy: "searxng-exa-v1",
					aiProviderId: null,
					enabled: true,
				}),
				{ context: { scope: "synthetic-account" } },
			),
		);
		await waitFor(() => expect(mockBack).toHaveBeenCalled());
	} finally {
		cache.clear();
	}
});

test("saves non-managed discovery schedules when server or personal web search is available", async () => {
	mockSave.mockClear();
	mockParams.id = "new";
	mockStatus.mockResolvedValueOnce({ discoveryManaged: false, search: true });
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	const cache = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
	try {
		const view = await render(
			<I18nProvider i18n={i18n}>
				<QueryClientProvider client={cache}>
					<ScheduleScreen />
				</QueryClientProvider>
			</I18nProvider>,
		);
		await fireEvent.changeText(await view.findByLabelText("Look for"), "Systems engineer");
		await waitFor(() => expect(view.getByLabelText("Save")).toBeEnabled());
		await fireEvent.press(view.getByLabelText("Save"));
		await waitFor(() =>
			expect(mockSave).toHaveBeenCalledWith(
				expect.not.objectContaining({ discoveryPolicy: "searxng-exa-v1" }),
				expect.anything(),
			),
		);
	} finally {
		cache.clear();
	}
});

test("offers review and resume for an existing schedule paused pending SearXNG and Exa approval", async () => {
	mockSave.mockClear();
	mockParams.id = "legacy-discovery";
	mockStatus.mockResolvedValueOnce({ discoveryManaged: true, search: true });
	mockSchedules.splice(0, mockSchedules.length, {
		id: "legacy-discovery",
		userId: "synthetic-account",
		applicationId: null,
		interviewId: null,
		kind: "discovery",
		query: "Backend engineer",
		lead: null,
		locale: "en-US",
		timezone: "UTC",
		enabled: false,
		email: true,
		nextRunAt: new Date("2026-12-11T08:00:00Z"),
		lastQueuedAt: null,
		intervalDays: 1,
		aiProviderId: null,
		discoveryPolicy: null,
		createdAt: new Date("2026-11-01T00:00:00Z"),
		updatedAt: new Date("2026-12-10T00:00:00Z"),
	});
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	const cache = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
	try {
		const view = await render(
			<I18nProvider i18n={i18n}>
				<QueryClientProvider client={cache}>
					<ScheduleScreen />
				</QueryClientProvider>
			</I18nProvider>,
		);
		const button = await view.findByLabelText("Review and resume");
		await waitFor(() => expect(button).toBeEnabled());
		await fireEvent.press(button);
		await waitFor(() =>
			expect(mockSave).toHaveBeenCalledWith(
				expect.objectContaining({
					id: "legacy-discovery",
					discoveryPolicy: "searxng-exa-v1",
					enabled: true,
					email: true,
				}),
				{ context: { scope: "synthetic-account" } },
			),
		);
	} finally {
		mockParams.id = "new";
		mockSchedules.length = 0;
		cache.clear();
	}
});
