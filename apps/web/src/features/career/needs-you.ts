import { useQuery } from "@tanstack/react-query";
import { useCareerTime, useNow } from "./shared";
import { compareNextStepSortKeys, getNextStep, needsYou, nextStepSortKey } from "@/features/applications/next-step";
import { applicationsListQueryOptions, offerHintFor, useOfferHints } from "@/features/applications/queries";
import { orpc } from "@/libs/orpc/client";

/**
 * Applications whose next step you owe now, most urgent first: due follow-ups, late replies, offers to answer. The
 * same rule as Applications' "Needs you"; interviews this week are on Today's Coming up instead.
 */
export function useApplicationsNeedingAttention(now: Date) {
	const { timeZone } = useCareerTime();
	const query = useQuery(applicationsListQueryOptions());
	const hints = useOfferHints();
	const attention = (query.data ?? [])
		.flatMap((application) => {
			const hint = offerHintFor(hints, application.id);
			const step = getNextStep(application, now, timeZone, hint);
			return needsYou(step, now) ? [{ application, step, key: nextStepSortKey(application, now, timeZone, hint) }] : [];
		})
		.sort((a, b) => compareNextStepSortKeys(a.key, b.key, a.application.id, b.application.id));
	return { query, attention };
}

const emptyMailQuery = <T>(key: string) => ({
	queryKey: ["mailSync", key] as const,
	queryFn: (): Promise<T[]> => Promise.resolve([]),
	enabled: false,
});

export function useMailNeedsYou() {
	const pending = useQuery(
		orpc.mailSync?.pendingConfirmations?.queryOptions({ input: {} }) ??
			emptyMailQuery<
				Awaited<ReturnType<typeof import("@/libs/orpc/client").client.mailSync.pendingConfirmations>>[number]
			>("pending"),
	);
	const inquiries = useQuery(
		orpc.mailSync?.recentInquiries?.queryOptions({ input: {} }) ??
			emptyMailQuery<Awaited<ReturnType<typeof import("@/libs/orpc/client").client.mailSync.recentInquiries>>[number]>(
				"inquiries",
			),
	);
	const connections = useQuery(
		orpc.mailSync?.listConnections?.queryOptions({ input: {} }) ??
			emptyMailQuery<Awaited<ReturnType<typeof import("@/libs/orpc/client").client.mailSync.listConnections>>[number]>(
				"connections",
			),
	);
	const reauth = (connections.data ?? []).filter((conn) => conn.status === "reauth_required");
	return {
		pending,
		inquiries,
		connections,
		reauth,
		count: (pending.data?.length ?? 0) + (inquiries.data?.length ?? 0) + reauth.length,
	};
}

/**
 * The "Needs you" count on Today and on its place in the navigation; undefined until the list has loaded. Includes
 * unread schedule results because Today renders them inline inside the Needs you list.
 */
export function useNeedsYouCount() {
	const now = useNow();
	const { query, attention } = useApplicationsNeedingAttention(now);
	const mail = useMailNeedsYou();
	const notifications = useQuery(
		orpc.career?.notifications?.queryOptions({ input: {} }) ?? {
			queryKey: ["career", "notifications"],
			queryFn: () => Promise.resolve([]),
			enabled: false,
		},
	);
	if (!query.data) return undefined;
	const inquiryAppIds = new Set(
		(mail.inquiries.data ?? []).flatMap((event) => (event.applicationId ? [event.applicationId] : [])),
	);
	const deduplicatedAppCount = attention.filter(
		({ application, step }) => !(step.kind === "no-reply" && inquiryAppIds.has(application.id)),
	).length;
	const unreadNotificationsCount = (notifications.data ?? []).filter((row) => !row.readAt).length;
	return deduplicatedAppCount + mail.count + unreadNotificationsCount;
}
