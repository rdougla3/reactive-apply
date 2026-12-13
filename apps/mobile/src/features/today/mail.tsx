import type { MobileFlaggableMailEvent } from "./FlagMailEventSheet";
import { t } from "@lingui/core/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { openBrowserAsync } from "expo-web-browser";
import { Linking, View } from "react-native";
import { client } from "@/api/client";
import { getAccountScope } from "@/auth/session";
import { Button, Icon, ListRow, RowDate, StageDot, SwipeRow, TextLink, layout, showToast } from "@/ui";

export async function openInboxUrl(url: string): Promise<void> {
	try {
		if (/^https?:\/\//i.test(url)) {
			await openBrowserAsync(url);
			return;
		}
		await Linking.openURL(url);
	} catch {
		showToast({ message: t`Couldn't open the email link on this device.` });
	}
}

export function useTodayMail(enabled: boolean) {
	const scope = getAccountScope();
	const cache = useQueryClient();
	const active = enabled && Boolean(scope);

	const pending = useQuery({
		queryKey: ["mail-pending", scope],
		queryFn: () => client.mailSync.pendingConfirmations({}, { context: { scope: scope ?? undefined } }),
		enabled: active,
	});
	const inquiries = useQuery({
		queryKey: ["mail-inquiries", scope],
		queryFn: () => client.mailSync.recentInquiries({}, { context: { scope: scope ?? undefined } }),
		enabled: active,
	});
	const connections = useQuery({
		queryKey: ["mail-connections", scope],
		queryFn: () => client.mailSync.listConnections({}, { context: { scope: scope ?? undefined } }),
		enabled: active,
	});
	const upcoming = useQuery({
		queryKey: ["mail-upcoming", scope],
		queryFn: () => client.mailSync.upcomingEvents({}, { context: { scope: scope ?? undefined } }),
		enabled: active,
	});

	const resolveReceipt = useMutation({
		mutationFn: (input: { eventId: string; action: "track" | "dismiss" }) =>
			client.mailSync.resolveConfirmation(input, { context: { scope: scope ?? undefined } }),
		onSuccess: async () => {
			await cache.invalidateQueries();
		},
		onError: () => showToast({ message: t`Couldn't update this receipt. Refresh and try again.` }),
	});

	const setHandled = useMutation({
		mutationFn: (input: { eventId: string; handled: boolean }) =>
			client.mailSync.setEventHandled(input, { context: { scope: scope ?? undefined } }),
		onSuccess: async () => {
			await cache.invalidateQueries();
		},
		onError: () => showToast({ message: t`Couldn't update this email item. Try again.` }),
	});

	const handleWithUndo = (eventId: string, message: string) => {
		setHandled.mutate(
			{ eventId, handled: true },
			{
				onSuccess: () => {
					showToast({
						message,
						action: {
							label: t`Undo`,
							onPress: () => setHandled.mutate({ eventId, handled: false }),
						},
					});
				},
			},
		);
	};

	const reauth = (connections.data ?? []).filter((conn) => conn.status === "reauth_required");
	const pendingRows = pending.data ?? [];
	const inquiryRows = inquiries.data ?? [];
	const upcomingRows = upcoming.data ?? [];
	const hasNeedsYou = reauth.length > 0 || pendingRows.length > 0 || inquiryRows.length > 0;

	return {
		connectedCount: connections.data?.length ?? 0,
		reauth,
		pending: pendingRows,
		inquiries: inquiryRows,
		upcoming: upcomingRows,
		hasNeedsYou,
		hasItems: hasNeedsYou || upcomingRows.length > 0,
		isPending: resolveReceipt.isPending || setHandled.isPending,
		trackReceipt: (eventId: string) => resolveReceipt.mutate({ eventId, action: "track" }),
		dismissReceipt: (eventId: string) => handleWithUndo(eventId, t`Receipt dismissed`),
		markInquiryHandled: (eventId: string) => handleWithUndo(eventId, t`Marked handled`),
		refetch: () => {
			if (!active) return;
			void pending.refetch();
			void inquiries.refetch();
			void connections.refetch();
			void upcoming.refetch();
		},
	};
}

type TodayMailNeedsRowsProps = {
	mail: ReturnType<typeof useTodayMail>;
	hasFollowingRows: boolean;
	timeZone: string;
	onFlagMailEvent?: ((event: MobileFlaggableMailEvent) => void) | undefined;
};

export function TodayMailNeedsRows({ mail, hasFollowingRows, timeZone, onFlagMailEvent }: TodayMailNeedsRowsProps) {
	const router = useRouter();
	const formatDay = (iso: string) =>
		new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone });

	const totalMailRows = mail.reauth.length + mail.pending.length + mail.inquiries.length;
	const isLastAt = (offset: number) => offset === totalMailRows - 1 && !hasFollowingRows;
	const pendingOffset = mail.reauth.length;
	const inquiryOffset = mail.reauth.length + mail.pending.length;

	return (
		<>
			{mail.reauth.map((conn, index) => {
				const mailboxLabel =
					conn.email === "unreadable-mailbox" || conn.email === "encrypted-mailbox"
						? t`your email account`
						: conn.email;
				return (
					<ListRow
						key={`reauth:${conn.id}`}
						wrapTitle
						wrapSecondary
						title={t`Reconnect ${mailboxLabel}`}
						secondary={t`Mail sync paused · sign in again to resume updates`}
						leading={<Icon name="warning-circle" color="warnText" />}
						trailing="caret"
						last={isLastAt(index)}
						onPress={() => router.push("/settings/applicant")}
					/>
				);
			})}
			{mail.pending.map((event, index) => {
				const company = event.detectedCompany ?? t`Unknown employer`;
				const role = event.detectedRole ?? t`Application receipt`;
				const inboxUrl = event.inboxUrl;
				const last = isLastAt(pendingOffset + index);
				return (
					<View key={`receipt:${event.id}`}>
						<ListRow
							wrapTitle
							wrapSecondary
							title={t`Confirm application to ${company}`}
							secondary={`${role} · ${formatDay(event.emailReceivedAt)}`}
							leading={<StageDot stage="applied" />}
							last={last && !inboxUrl}
							onLongPress={onFlagMailEvent ? () => onFlagMailEvent(event) : undefined}
						/>
						<View
							style={{
								flexDirection: "row",
								flexWrap: "wrap",
								alignItems: "center",
								gap: 8,
								paddingHorizontal: layout.screenMargin,
								paddingBottom: 12,
							}}
						>
							<Button
								label={t`Add as applied`}
								tone="primary"
								disabled={mail.isPending}
								onPress={() => mail.trackReceipt(event.id)}
							/>
							<Button label={t`Dismiss`} disabled={mail.isPending} onPress={() => mail.dismissReceipt(event.id)} />
							{inboxUrl ? <TextLink label={t`Open email`} onPress={() => void openInboxUrl(inboxUrl)} /> : null}
						</View>
					</View>
				);
			})}
			{mail.inquiries.map((event, index) => {
				const company = event.detectedCompany ?? t`Employer`;
				const inboxUrl = event.inboxUrl;
				const title =
					event.classification === "coding_challenge"
						? t`Complete assessment for ${company}`
						: event.classification === "interview_invite"
							? t`Schedule interview with ${company}`
							: t`Reply to ${company}`;
				const kindLabel =
					event.classification === "coding_challenge"
						? t`Coding challenge`
						: event.classification === "pre_screen"
							? t`Pre-screen`
							: t`Interview invite`;
				const secondary = [kindLabel, event.detectedRole, formatDay(event.emailReceivedAt)].filter(Boolean).join(" · ");
				const last = isLastAt(inquiryOffset + index);
				const targetRoute = event.applicationId
					? `/applications/${event.applicationId}/${event.classification === "interview_invite" ? "interview" : "messages"}`
					: null;

				return (
					<SwipeRow
						key={`inquiry:${event.id}`}
						start={{
							key: "done",
							label: t`Done`,
							icon: "check",
							tone: "accent",
							onCommit: () => mail.markInquiryHandled(event.id),
						}}
					>
						<ListRow
							wrapTitle
							wrapSecondary
							title={title}
							secondary={secondary}
							leading={<StageDot stage={event.classification === "interview_invite" ? "interview" : "screening"} />}
							trailing={
								inboxUrl ? (
									<TextLink label={t`Open email`} onPress={() => void openInboxUrl(inboxUrl)} />
								) : targetRoute ? (
									"caret"
								) : undefined
							}
							last={last}
							onPress={
								targetRoute ? () => router.push(targetRoute) : inboxUrl ? () => void openInboxUrl(inboxUrl) : undefined
							}
							onLongPress={onFlagMailEvent ? () => onFlagMailEvent(event) : undefined}
						/>
					</SwipeRow>
				);
			})}
		</>
	);
}

type TodayMailUpcomingRowProps = {
	event: ReturnType<typeof useTodayMail>["upcoming"][number];
	format: (date: Date, options: Intl.DateTimeFormatOptions) => string;
	time: (date: Date) => string;
	last: boolean;
	onFlagMailEvent?: ((event: MobileFlaggableMailEvent) => void) | undefined;
};

export function TodayMailUpcomingRow({ event, format, time, last, onFlagMailEvent }: TodayMailUpcomingRowProps) {
	const router = useRouter();
	const at = new Date(event.scheduledAt);
	const inboxUrl = event.inboxUrl;
	const kindLabel =
		event.classification === "coding_challenge"
			? t`Assessment`
			: event.classification === "pre_screen"
				? t`Screening call`
				: t`Interview`;

	return (
		<ListRow
			wrapTitle
			wrapSecondary
			title={event.detectedCompany ?? t`Employer`}
			secondary={`${kindLabel} · ${time(at)}`}
			leading={<RowDate day={format(at, { weekday: "short" })} date={format(at, { day: "numeric" })} />}
			trailing={
				inboxUrl ? (
					<TextLink label={t`Open email`} onPress={() => void openInboxUrl(inboxUrl)} />
				) : event.applicationId ? (
					"caret"
				) : undefined
			}
			last={last}
			onPress={
				event.applicationId
					? () => router.push(`/applications/${event.applicationId}`)
					: inboxUrl
						? () => void openInboxUrl(inboxUrl)
						: undefined
			}
			onLongPress={onFlagMailEvent ? () => onFlagMailEvent(event) : undefined}
		/>
	);
}
