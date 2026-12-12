import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { openBrowserAsync } from "expo-web-browser";
import { View } from "react-native";
import { TodayMailNeedsRows, TodayMailUpcomingRow, useTodayMail } from "./mail";
import { client } from "@/api/client";
import { showToast } from "@/ui";

const mockPush = jest.fn();
const caches: QueryClient[] = [];

afterEach(() => {
	for (const cache of caches.splice(0)) cache.clear();
});

jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: jest.fn(async () => undefined) }));
jest.mock("@/auth/session", () => ({ getAccountScope: () => "synthetic-account" }));
jest.mock("@/api/client", () => ({
	client: {
		mailSync: {
			pendingConfirmations: jest.fn(async () => [
				{
					id: "receipt-1",
					classification: "unmatched_receipt",
					detectedCompany: "Sample Labs",
					detectedRole: "Engineer",
					summary: null,
					inboxUrl: "https://mail.google.com/mail/?authuser=me%40gmail.com#all/thread-1",
					messageId: "m1@gmail.com",
					provider: "gmail",
					emailReceivedAt: "2026-12-10T10:00:00Z",
				},
			]),
			recentInquiries: jest.fn(async () => [
				{
					id: "inquiry-1",
					applicationId: "app-1",
					classification: "coding_challenge",
					detectedCompany: "Other Labs",
					detectedRole: "Systems Engineer",
					summary: "Complete challenge",
					inboxUrl: "https://mail.google.com/mail/?authuser=me%40gmail.com#all/thread-2",
					messageId: "m2@gmail.com",
					provider: "gmail",
					scheduledAt: null,
					durationMinutes: null,
					handledAt: null,
					emailReceivedAt: "2026-12-10T11:00:00Z",
				},
			]),
			listConnections: jest.fn(async () => []),
			upcomingEvents: jest.fn(async () => [
				{
					id: "cal-1",
					applicationId: null,
					classification: "interview_invite",
					detectedCompany: "Oxide",
					detectedRole: "Kernel Engineer",
					summary: "Technical interview",
					inboxUrl: "https://app.fastmail.com/mail/search:msgid%3Acal-1%40oxide.computer",
					messageId: "cal-1@oxide.computer",
					provider: "imap",
					scheduledAt: "2026-12-15T14:30:00Z",
					durationMinutes: 45,
					emailReceivedAt: "2026-12-10T09:00:00Z",
				},
			]),
			resolveConfirmation: jest.fn(async () => ({ applicationId: "app-created", action: "tracked" })),
			setEventHandled: jest.fn(async () => ({ id: "inquiry-1", handledAt: "2026-12-10T12:00:00Z" })),
			reportMisclassification: jest.fn(async () => ({ id: "rep-1", diagnosticCaptured: false, dismissed: true })),
		},
	},
}));
jest.mock("@/ui", () => {
	const { View: RNView, Text, Pressable } = require("react-native");
	return {
		layout: { screenMargin: 24 },
		showToast: jest.fn(),
		Icon: () => <RNView />,
		StageDot: () => <RNView />,
		RowDate: ({ day, date }: { day: string; date: string }) => <Text>{`${day} ${date}`}</Text>,
		ListRow: ({
			title,
			secondary,
			trailing,
			onPress,
			onLongPress,
		}: {
			title: string;
			secondary?: string;
			trailing?: React.ReactNode;
			onPress?: () => void;
			onLongPress?: () => void;
		}) => (
			<RNView>
				<Pressable onPress={onPress} onLongPress={onLongPress}>
					<Text>{title}</Text>
					{secondary ? <Text>{secondary}</Text> : null}
				</Pressable>
				{typeof trailing === "string" ? null : trailing}
			</RNView>
		),
		SwipeRow: ({ children, start }: { children: React.ReactNode; start?: { label: string; onCommit: () => void } }) => (
			<RNView>
				{children}
				{start ? (
					<Pressable accessibilityRole="button" accessibilityLabel={start.label} onPress={start.onCommit}>
						<Text>{start.label}</Text>
					</Pressable>
				) : null}
			</RNView>
		),
		Button: ({ label, onPress }: { label: string; onPress: () => void }) => (
			<Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}>
				<Text>{label}</Text>
			</Pressable>
		),
		TextLink: ({ label, onPress }: { label: string; onPress?: () => void }) => (
			<Pressable accessibilityRole="link" accessibilityLabel={label} onPress={onPress}>
				<Text>{label}</Text>
			</Pressable>
		),
	};
});

function Harness({ onFlagMailEvent }: { onFlagMailEvent?: (event: { id: string }) => void }) {
	const mail = useTodayMail(true);
	const format = (date: Date, opts: Intl.DateTimeFormatOptions) =>
		date.toLocaleDateString("en-GB", { ...opts, timeZone: "UTC" });
	const time = (date: Date) =>
		date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });

	return (
		<View>
			<TodayMailNeedsRows mail={mail} hasFollowingRows={false} timeZone="UTC" onFlagMailEvent={onFlagMailEvent} />
			{mail.upcoming.map((event, idx) => (
				<TodayMailUpcomingRow
					key={event.id}
					event={event}
					format={format}
					time={time}
					last={idx === mail.upcoming.length - 1}
					onFlagMailEvent={onFlagMailEvent}
				/>
			))}
		</View>
	);
}

beforeEach(() => {
	jest.clearAllMocks();
	i18n.loadAndActivate({ locale: "en-US", messages: {} });
});

test("mobile Today integrates unmatched receipts, inquiries with undo, calendar events, and direct inbox links", async () => {
	const cache = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
	caches.push(cache);

	const view = await render(
		<I18nProvider i18n={i18n}>
			<QueryClientProvider client={cache}>
				<Harness />
			</QueryClientProvider>
		</I18nProvider>,
	);

	expect(await view.findByText("Confirm application to Sample Labs")).toBeTruthy();
	expect(view.getByText("Complete assessment for Other Labs")).toBeTruthy();
	expect(view.getByText("Oxide")).toBeTruthy();
	expect(view.queryByText("Mail to review")).toBeNull();

	await fireEvent.press(view.getByLabelText("Add as applied"));
	await waitFor(() =>
		expect(client.mailSync.resolveConfirmation).toHaveBeenCalledWith(
			{ eventId: "receipt-1", action: "track" },
			{ context: { scope: "synthetic-account" } },
		),
	);

	const emailLinks = view.getAllByLabelText("Open email");
	expect(emailLinks).toHaveLength(3);
	const firstLink = emailLinks[0];
	if (!firstLink) throw new Error("Expected Open email link");
	await fireEvent.press(firstLink);
	await waitFor(() =>
		expect(openBrowserAsync).toHaveBeenCalledWith("https://mail.google.com/mail/?authuser=me%40gmail.com#all/thread-1"),
	);

	await fireEvent.press(view.getByLabelText("Done"));
	await waitFor(() =>
		expect(client.mailSync.setEventHandled).toHaveBeenCalledWith(
			{ eventId: "inquiry-1", handled: true },
			{ context: { scope: "synthetic-account" } },
		),
	);
	expect(showToast).toHaveBeenCalledWith(
		expect.objectContaining({
			message: "Marked handled",
			action: expect.objectContaining({ label: "Undo" }),
		}),
	);
});

test("long-pressing mail rows invokes admin flag callback when provided", async () => {
	const cache = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
	caches.push(cache);
	const onFlag = jest.fn();

	const view = await render(
		<I18nProvider i18n={i18n}>
			<QueryClientProvider client={cache}>
				<Harness onFlagMailEvent={onFlag} />
			</QueryClientProvider>
		</I18nProvider>,
	);

	await fireEvent(await view.findByText("Confirm application to Sample Labs"), "longPress");
	expect(onFlag).toHaveBeenCalledWith(expect.objectContaining({ id: "receipt-1" }));

	await fireEvent(view.getByText("Oxide"), "longPress");
	expect(onFlag).toHaveBeenCalledWith(expect.objectContaining({ id: "cal-1" }));
});
