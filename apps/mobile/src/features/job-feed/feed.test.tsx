import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DiscoveryFeed } from "./feed";
import { client } from "@/api/client";

const mockPush = jest.fn();
const caches: QueryClient[] = [];
afterEach(() => {
	for (const cache of caches.splice(0)) cache.clear();
});
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("@/auth/session", () => ({ getAccountScope: () => "synthetic-account" }));
jest.mock("@/api/client", () => ({
	client: {
		career: { profile: jest.fn(async () => ({ maxOfficeDays: 0 })) },
		jobFeed: {
			status: jest.fn(async () => ({ managed: true, retrieval: "ready" })),
			markSeen: jest.fn(async () => undefined),
			recommended: jest.fn(async () => [
				{
					id: "job",
					company: "Sample Labs",
					title: "Engineer",
					matches: [],
					location: "Chicago",
					source: "lever",
					currency: null,
					applyUrl: "https://example.test/job",
				},
			]),
			tailor: jest.fn(async () => ({ applicationId: "application" })),
			dismiss: jest.fn(),
			undismiss: jest.fn(),
		},
		mailSync: {
			pendingConfirmations: jest.fn(async () => [
				{
					id: "receipt",
					detectedCompany: "Sample Labs",
					detectedRole: "Engineer",
					emailReceivedAt: "2026-12-01T00:00:00Z",
				},
			]),
			recentInquiries: jest.fn(async () => []),
			resolveConfirmation: jest.fn(async () => ({ applicationId: "application", action: "tracked" })),
		},
	},
}));
jest.mock("@/ui", () => {
	const { View, Text, Pressable, TextInput } = require("react-native");
	return {
		Text,
		ListRow: ({ title }: { title: string }) => <Text>{title}</Text>,
		SectionHeading: ({ title }: { title: string }) => <Text>{title}</Text>,
		Switch: () => <View />,
		Chip: ({ label, onPress }: { label: string; onPress: () => void }) => (
			<Pressable accessibilityRole="checkbox" accessibilityLabel={label} onPress={onPress}>
				<Text>{label}</Text>
			</Pressable>
		),
		showToast: jest.fn(),
		Button: ({ label, onPress }: { label: string; onPress: () => void }) => (
			<Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}>
				<Text>{label}</Text>
			</Pressable>
		),
		TextField: ({ label, ...props }: { label: string }) => <TextInput accessibilityLabel={label} {...props} />,
	};
});
beforeEach(() => {
	jest.clearAllMocks();
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
});
function wrap(child: React.ReactNode) {
	const cache = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
	caches.push(cache);
	return (
		<I18nProvider i18n={i18n}>
			<QueryClientProvider client={cache}>{child}</QueryClientProvider>
		</I18nProvider>
	);
}
test("native feed creates a Draft in the initiating account and opens Apply without blocking on feed refetch", async () => {
	const recommended = client.jobFeed.recommended as jest.Mock;
	const original = recommended.getMockImplementation();
	const view = await render(wrap(<DiscoveryFeed />));
	const button = await view.findByLabelText("Tailor & draft");
	expect(recommended).toHaveBeenCalledTimes(1);
	recommended.mockImplementation(() => new Promise(() => {}));
	try {
		await fireEvent.press(button);
		await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/applications/application/apply"));
		expect(client.jobFeed.tailor).toHaveBeenCalledWith({ id: "job" }, { context: { scope: "synthetic-account" } });
		expect(recommended).toHaveBeenCalledTimes(1);
	} finally {
		recommended.mockImplementation(original);
	}
});

it("bulk saves selected jobs while keeping the review screen open", async () => {
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
	const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	caches.push(cache);
	mockPush.mockClear();
	const view = await render(
		<I18nProvider i18n={i18n}>
			<QueryClientProvider client={cache}>
				<DiscoveryFeed />
			</QueryClientProvider>
		</I18nProvider>,
	);
	await fireEvent.press(await view.findByLabelText("Select Engineer"));
	await fireEvent.press(view.getByLabelText("Tailor & draft selected"));
	await waitFor(() => expect(client.jobFeed.tailor).toHaveBeenCalledWith({ id: "job" }, expect.anything()));
	expect(mockPush).not.toHaveBeenCalled();
});

it("auto-expands a focused posting and marks it seen when arriving from Today", async () => {
	const view = await render(wrap(<DiscoveryFeed focusedJobId="job" />));
	await view.findByText("Engineer");
	await waitFor(() =>
		expect(client.jobFeed.markSeen).toHaveBeenCalledWith({ ids: ["job"] }, { context: { scope: "synthetic-account" } }),
	);
});
