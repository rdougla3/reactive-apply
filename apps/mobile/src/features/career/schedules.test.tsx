import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ScheduleScreen } from "./schedules";

const mockSave = jest.fn(async (_input: unknown, _options: unknown) => ({ id: "created-schedule" }));
const mockBack = jest.fn();
jest.mock("expo-router", () => ({
	useLocalSearchParams: () => ({ id: "new" }),
	useRouter: () => ({ back: mockBack }),
}));
jest.mock("@/auth/session", () => ({ getAccountScope: () => "synthetic-account" }));
jest.mock("@/api/client", () => ({
	client: {
		webAccess: { status: async () => ({ discoveryManaged: true }) },
		career: { saveSchedule: (input: unknown, options: unknown) => mockSave(input, options) },
	},
}));
jest.mock("@/data", () => ({
	useCareerSchedules: () => ({ data: [] }),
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
