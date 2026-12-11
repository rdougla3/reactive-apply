import type { Kind, Lead, Schedule } from "./schedule-sheet";
import type { ApplicationSummary } from "@/features/applications/types";
import type { RouterOutput } from "@/libs/orpc/client";
import type { NextStep } from "@reactive-resume/schema/applications/next-step";
import type { IconName } from "@reactive-resume/ui/components/icon";
import type { ReactElement, ReactNode } from "react";
import { i18n } from "@lingui/core";
import { ph, plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useRouteContext, useRouter } from "@tanstack/react-router";
import { AnimatePresence } from "motion/react";
import { useState } from "react";
import { latestOfferHints } from "@reactive-resume/schema/applications/next-step";
import { applicationSentAt } from "@reactive-resume/schema/applications/outcomes";
import { upcomingApplicationEvents } from "@reactive-resume/schema/applications/upcoming";
import { Button } from "@reactive-resume/ui/components/button";
import { EmptyState } from "@reactive-resume/ui/components/empty-state";
import { Icon } from "@reactive-resume/ui/components/icon";
import { IconButton } from "@reactive-resume/ui/components/icon-button";
import { Skeleton } from "@reactive-resume/ui/components/skeleton";
import { Switch } from "@reactive-resume/ui/components/switch";
import { toast } from "@reactive-resume/ui/components/toast";
import { useBreakpoint } from "@reactive-resume/ui/hooks/use-breakpoint";
import { isolate } from "@reactive-resume/utils/string";
import { cn } from "@reactive-resume/utils/style";
import { CareerLoadError } from "./load-state";
import { useApplicationsNeedingAttention, useMailNeedsYou } from "./needs-you";
import { rollForward, ScheduleSheet, scheduleKind } from "./schedule-sheet";
import { CollapseRow, useCareerTime, useNow, withQueryUndo } from "./shared";
import { DocumentThumb } from "@/components/calm/document-thumb";
import { HeroCard } from "@/components/calm/hero-card";
import { DateColumn, IconTile, List, ListRow, rowLinkClassName } from "@/components/calm/list-row";
import { Columns } from "@/components/calm/page";
import { SectionHeading } from "@/components/calm/section-heading";
import { StageDot } from "@/components/calm/stage-dot";
import { interviewCalendarAction } from "@/features/applications/calendar";
import { interviewStepTitle } from "@/features/applications/next-step";
import { applicationsListQueryOptions, savedOffersQueryOptions } from "@/features/applications/queries";
import { useApplicationActions } from "@/features/applications/use-application-actions";
import { DocumentStatusBadge } from "@/features/documents/document-status";
import { DropToImport } from "@/features/documents/documents-page";
import { formatEdited } from "@/features/documents/filter";
import { useStartDocument } from "@/features/documents/use-start-document";
import { RecommendedFeed } from "@/features/job-feed/recommended-feed";
import { useShortcutsPage } from "@/features/keyboard-shortcuts/store";
import { useSaveTimezone } from "@/features/settings/use-save-timezone";
import { getAccountGeneration } from "@/libs/auth/account-scope";
import { toastError } from "@/libs/error-message";
import { client, orpc, prepareRpc } from "@/libs/orpc/client";

type Notification = RouterOutput["career"]["notifications"][number];

type TodayPageProps = { schedule: string | undefined; onScheduleChange: (schedule: string | undefined) => void };

/** Calendar days from `now` to `value` in the account's timezone: 0 today, 1 tomorrow, -1 yesterday. */
function useDayDistance() {
	const { timeZone } = useCareerTime();
	// en-CA writes the calendar date as YYYY-MM-DD, which parses as that day's UTC midnight.
	const ymd = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
	return (value: Date | string, now: Date) => {
		const key = (date: Date | string) => Date.parse(ymd.format(new Date(date)));
		return Math.round((key(value) - key(now)) / 86_400_000);
	};
}

/** "today, 07:00", "yesterday, 18:02", else "Wed 4 Nov": when a schedule's result arrived. */
function useStamp() {
	const { time, day, locale } = useCareerTime();
	const distance = useDayDistance();
	return (value: Date | string, now: Date) => {
		const days = distance(value, now);
		if (days !== 0 && days !== -1) return day(value);
		return `${new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(days, "day")}, ${time(value)}`;
	};
}

/**
 * Today, the home page. Resting (T1): the next interview leads as the hero; Needs you, New roles and the last documents
 * on the left, Coming up on the right. When schedules have produced something unread (C11), those results lead
 * instead, with Needs you and the schedules beside them. A new account (E1) gets the first-run hero.
 */
export function TodayPage({ schedule, onScheduleChange }: TodayPageProps) {
	useShortcutsPage(t`Today`);
	const { session } = useRouteContext({ strict: false });
	const now = useNow();
	const queryClient = useQueryClient();
	const notifications = useQuery(orpc.career.notifications.queryOptions({ input: {} }));
	const documents = useQuery(orpc.documents.list.queryOptions({ input: { sort: "edited", limit: 2 } }));
	const applications = useQuery(applicationsListQueryOptions());
	const mail = useMailNeedsYou();
	const upcomingMail = useQuery(
		orpc.mailSync?.upcomingEvents?.queryOptions({ input: {} }) ?? {
			queryKey: ["mailSync", "upcomingEvents"],
			queryFn: (): Promise<RouterOutput["mailSync"]["upcomingEvents"]> => Promise.resolve([]),
			enabled: false,
		},
	);
	const [showRead, setShowRead] = useState(false);
	const [pending, setPending] = useState<string[]>([]);
	// Deleted schedules stay hidden locally until the Undo toast closes; any mutation refetches every query.
	const [deleted, setDeleted] = useState<string[]>([]);

	const deleteSchedule = (id: string) => {
		withQueryUndo({
			queryClient,
			queryKey: orpc.career.schedules.key(),
			description: t`Schedule deleted`,
			errorMessage: t`Couldn't delete this schedule. Try again.`,
			prepare: () => prepareRpc(client.career.deleteSchedule, { id }),
			hide: () => setDeleted((current) => [...current, id]),
			restore: () => setDeleted((current) => current.filter((item) => item !== id)),
		});
	};

	const sheet = (
		<ScheduleSheet
			key={session?.user.id}
			schedule={schedule}
			onScheduleChange={onScheduleChange}
			onDelete={deleteSchedule}
		/>
	);

	if (notifications.isError || documents.isError || applications.isError)
		return (
			<div className="pt-5">
				<CareerLoadError
					onRetry={() => {
						void notifications.refetch();
						void documents.refetch();
						void applications.refetch();
					}}
				/>
				{sheet}
			</div>
		);
	if (!notifications.data || !documents.data || !applications.data)
		return (
			<div className="flex flex-col gap-4 pt-5">
				<Skeleton className="h-50 rounded-xl" />
				<Skeleton className="h-64 rounded-xl xl:me-[408px]" />
				{sheet}
			</div>
		);

	const isUnread = (row: Notification) => !row.readAt && !pending.includes(row.id);
	const unread = notifications.data.filter(isUnread);
	const results = showRead ? notifications.data.filter((row) => !pending.includes(row.id)) : unread;
	const readCount = notifications.data.length - unread.length;

	if (
		documents.data.length === 0 &&
		applications.data.length === 0 &&
		notifications.data.length === 0 &&
		mail.count === 0 &&
		(upcomingMail.data?.length ?? 0) === 0
	)
		return (
			<>
				<FirstRun />
				<RecommendedFeed />
				{sheet}
			</>
		);

	const resultsLead = results.length > 0;

	return (
		<>
			{!resultsLead && <InterviewHero now={now} />}
			{resultsLead ? (
				<Columns
					className="mt-1"
					aside={
						<>
							<NeedsYou now={now} compact first />
							<SchedulesPanel deleted={deleted} onOpenSchedule={onScheduleChange} />
						</>
					}
				>
					<ScheduleResults
						rows={results}
						unread={unread.length}
						readCount={readCount}
						showRead={showRead}
						onShowRead={setShowRead}
						isUnread={isUnread}
						now={now}
						onHide={(id) => setPending((current) => [...current, id])}
						onRestore={(id) => setPending((current) => current.filter((item) => item !== id))}
					/>
					<RecommendedFeed />
				</Columns>
			) : (
				<div className="grid items-start gap-x-12 xl:grid-cols-[minmax(0,1fr)_360px]">
					<div className="min-w-0">
						<NeedsYou now={now} readCount={readCount} onShowRead={() => setShowRead(true)} />
					</div>
					<aside className="min-w-0 xl:col-start-2 xl:row-span-2 xl:row-start-1">
						<ComingUp now={now} />
					</aside>
					<div className="min-w-0 xl:col-start-1">
						<RecommendedFeed />
						<PickUp documents={documents.data} />
					</div>
				</div>
			)}
			{sheet}
		</>
	);
}

/** "times in Lisbon · this device is on Berlin time · Use Berlin time": said once, under the date, when they differ. */
export function TodayTimezoneNote() {
	const { timeZone, deviceTimeZone } = useCareerTime();
	const save = useSaveTimezone();
	const [saving, setSaving] = useState(false);
	if (!deviceTimeZone) return null;
	const city = (zone: string) => zone.split("/").at(-1)?.replaceAll("_", " ") ?? zone;
	const account = city(timeZone);
	const device = city(deviceTimeZone);
	return (
		<>
			{" · "}
			<Trans>
				times in {account} · this device is on {device} time
			</Trans>{" "}
			<button
				type="button"
				disabled={saving}
				className="touch-target relative font-medium text-accent-text hover:underline disabled:opacity-50"
				onClick={() => {
					setSaving(true);
					void save(deviceTimeZone).finally(() => setSaving(false));
				}}
			>
				<Trans>Use {device} time</Trans>
			</button>
		</>
	);
}

// ---- Hero: the next interview ----

// calm: request to lead — Button size="lg" sets no line height; the boards draw its label on a 20px line.
const LG = "leading-5";

function InterviewHero({ now }: { now: Date }) {
	const { format, plainTime, locale, timeZone } = useCareerTime();
	const distance = useDayDistance();
	const applications = useQuery(applicationsListQueryOptions());
	const offers = useQuery(savedOffersQueryOptions());
	const briefings = useQuery(orpc.career.savedItems.queryOptions({ input: { kind: "briefing" } }));
	const interviews = upcomingApplicationEvents(
		applications.data ?? [],
		offers.data ? latestOfferHints(offers.data) : undefined,
		now,
		timeZone,
	).flatMap((event) => (event.kind === "interview" && distance(event.at, now) <= 7 ? [event] : []));
	const ready = (id: string) => briefings.data?.some((item) => item.interviewId === id) ?? false;
	// The interview you're ready for leads; otherwise the soonest one.
	const next = interviews.find((event) => ready(event.interview.id)) ?? interviews[0];
	const nextApplicationId = next?.application.id ?? "";
	const nextMailEventId = next?.interview.mailEventId;
	const mailEvents = useQuery({
		...(orpc.mailSync?.applicationEvents?.queryOptions({ input: { applicationId: nextApplicationId } }) ?? {
			queryKey: ["mailSync", "applicationEvents", nextApplicationId],
			queryFn: (): Promise<RouterOutput["mailSync"]["applicationEvents"]> => Promise.resolve([]),
		}),
		enabled: Boolean(nextApplicationId && nextMailEventId && orpc.mailSync?.applicationEvents),
	});
	if (!next) return null;

	const { application, interview, at } = next;
	const heroMailUrl = nextMailEventId
		? (mailEvents.data?.find((item) => item.id === nextMailEventId)?.inboxUrl ?? null)
		: null;
	const hasBriefing = ready(interview.id);
	const days = distance(at, now);
	const when = `${format(at, { weekday: "long", day: "numeric", month: "short" })}, ${plainTime(at)}`;
	const inDays = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(days, "day");
	const calendar = interviewCalendarAction(application, interview, "PUBLISH", getAccountGeneration());
	// Isolated, so a name keeps its own direction and punctuation inside a translated sentence (Arabic: "Parcel & Co.").
	const company = isolate(application.company);
	const kind = interviewStepTitle(interview.kind);

	return (
		<HeroCard
			className="mt-5"
			kicker={
				<StageDot status={application.status} className="flex w-full gap-2">
					{t`Interview · ${when} · ${inDays}`}
				</StageDot>
			}
			title={t`${kind} at ${company}`}
			actions={
				<>
					<Button
						size="lg"
						// The actions share a line while they fit and wrap when they don't (German, M4).
						className={LG}
						nativeButton={false}
						render={
							<Link
								to="/dashboard/applications/$applicationId/{-$tab}"
								params={{ applicationId: application.id, tab: "prepare" }}
								search={{ round: interview.id }}
							/>
						}
					>
						{hasBriefing ? <Trans>Open briefing</Trans> : <Trans>Prepare</Trans>}
					</Button>
					<Button size="lg" variant="ghost" className={LG} onClick={calendar.onClick}>
						<Icon name="calendar-plus" />
						<Trans>Add to calendar</Trans>
					</Button>
					{heroMailUrl && (
						<Button
							size="lg"
							variant="ghost"
							className={LG}
							nativeButton={false}
							render={<a href={heroMailUrl} target="_blank" rel="noopener noreferrer" />}
						>
							<Icon name="envelope-simple" />
							<Trans>Open email</Trans>
						</Button>
					)}
				</>
			}
		>
			{hasBriefing ? (
				<Trans>Your briefing is ready: likely questions, who you'll meet and three stories to tell.</Trans>
			) : (
				<Trans>Get ready in the workspace: likely questions, who you'll meet and stories to tell.</Trans>
			)}
		</HeroCard>
	);
}

// ---- Needs you ----

/** What the next step asks of you, in Today's words: "Reply to Parcel & Co." / "Offer · by Friday 13 Nov". */
function useNeedLine() {
	const { format } = useCareerTime();
	return (application: ApplicationSummary, step: NextStep, compact: boolean) => {
		const company = isolate(application.company);
		const sentAt = applicationSentAt(application);
		const sent = sentAt ? format(sentAt, { day: "numeric", month: "short" }) : null;
		const long = (value: Date) => format(value, { weekday: "long", day: "numeric", month: "short" });
		if (step.kind === "offer") {
			const by = step.respondBy ? long(step.respondBy) : null;
			return {
				title: t`Reply to ${company}`,
				subtitle: !by ? t`Offer` : step.overdue ? t`Offer · was due ${by}` : t`Offer · by ${by}`,
			};
		}
		if (step.kind === "follow-up" || step.kind === "no-reply") {
			const overdue = step.kind === "no-reply" || step.overdue;
			const due = step.kind === "follow-up" ? long(step.at) : "";
			return {
				title: compact ? t`Follow up with ${company}` : t`Send a follow-up to ${company}`,
				subtitle: !overdue
					? due
					: !sent
						? t`Overdue`
						: compact
							? t`Overdue · applied ${sent}`
							: t`Overdue · applied ${sent}, no reply yet`,
			};
		}
		return { title: company, subtitle: isolate(application.role) };
	};
}

type NeedsYouProps = {
	now: Date;
	compact?: boolean;
	first?: boolean;
	/** Resting Today with nothing owed and nothing new: the caught-up block offers the read results back. */
	readCount?: number;
	onShowRead?: () => void;
};

/** The steps you owe on your applications and inbox events: offers, follow-ups, receipts to confirm and employer requests. */
export function NeedsYou({ now, compact = false, first = false, readCount = 0, onShowRead }: NeedsYouProps) {
	const queryClient = useQueryClient();
	const { when } = useCareerTime();
	const { attention: owed } = useApplicationsNeedingAttention(now);
	const allApps = useQuery(applicationsListQueryOptions());
	const mail = useMailNeedsYou();
	const [hiddenMailIds, setHiddenMailIds] = useState<string[]>([]);

	const resolveReceipt = useMutation({
		...(orpc.mailSync?.resolveConfirmation?.mutationOptions() ?? {
			mutationFn: (input: { eventId: string; action: "track" | "dismiss" }) =>
				client.mailSync.resolveConfirmation(input),
		}),
		onSuccess: async () => {
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: orpc.mailSync?.key?.() ?? ["mailSync"] }),
				queryClient.invalidateQueries({ queryKey: orpc.applications.key() }),
			]);
		},
		onError: (error) => toastError(error, t`Couldn't update this receipt. Refresh and try again.`),
	});

	const dismissWithUndo = (eventId: string, description: string) => {
		withQueryUndo({
			queryClient,
			queryKey: orpc.mailSync.key(),
			description,
			errorMessage: t`Couldn't update this email item. Try again.`,
			prepare: () => prepareRpc(client.mailSync.setEventHandled, { eventId, handled: true }),
			hide: () => setHiddenMailIds((current) => [...current, eventId]),
			restore: () => setHiddenMailIds((current) => current.filter((id) => id !== eventId)),
		});
	};

	const visiblePending = (mail.pending.data ?? []).filter((event) => !hiddenMailIds.includes(event.id));
	const visibleInquiries = (mail.inquiries.data ?? []).filter((event) => !hiddenMailIds.includes(event.id));
	const inquiryAppIds = new Set(
		visibleInquiries.flatMap((event) => (event.applicationId ? [event.applicationId] : [])),
	);
	const appsById = new Map((allApps.data ?? []).map((app) => [app.id, app]));

	// Offers lead: they carry a deadline the other side set. Generic no-reply nudges yield when an active email inquiry exists for that job.
	const attention = owed
		.filter(({ application, step }) => !(step.kind === "no-reply" && inquiryAppIds.has(application.id)))
		.toSorted((a, b) => Number(b.step.kind === "offer") - Number(a.step.kind === "offer"));

	const totalCount = mail.reauth.length + visiblePending.length + visibleInquiries.length + attention.length;
	const actions = useApplicationActions();
	const line = useNeedLine();
	// Phones keep the whole title and its line, one caret: the row opens Messages to draft a note, and Done stays on the application's row in Applications.
	const phone = useBreakpoint() === "mobile";

	return (
		<section aria-labelledby="needs-you">
			<SectionHeading
				id="needs-you"
				className={first ? "pt-5" : undefined}
				note={totalCount ? i18n.number(totalCount) : undefined}
			>
				<Trans>Needs you</Trans>
			</SectionHeading>
			{totalCount === 0 ? (
				compact || !onShowRead ? (
					<EmptyState variant="compact" title={<Trans>You're up to date</Trans>} />
				) : (
					<EmptyState
						title={<Trans>You're up to date</Trans>}
						description={<Trans>New roles, reminders and finished briefings appear here.</Trans>}
						action={
							readCount > 0 && (
								<Button variant="ghost" onClick={onShowRead}>
									<Trans>Show {i18n.number(readCount)} read</Trans>
								</Button>
							)
						}
					/>
				)
			) : (
				<List>
					{mail.reauth.map((conn) => (
						<ListRow
							key={`reauth:${conn.id}`}
							leading={
								<IconTile>
									<Icon name="warning-circle" size={20} />
								</IconTile>
							}
							title={t`Reconnect ${isolate(conn.email)}`}
							subtitle={t`Mail sync paused · sign in again to resume updates`}
							caret
							render={<Link to="/dashboard/settings/preferences" />}
						/>
					))}
					{visiblePending.map((event) => {
						const company = isolate(event.detectedCompany ?? t`Unknown employer`);
						const role = event.detectedRole ? isolate(event.detectedRole) : t`Application receipt`;
						return (
							<ListRow
								key={`receipt:${event.id}`}
								leading={<StageDot status="applied">{null}</StageDot>}
								title={t`Confirm application to ${company}`}
								subtitle={`${role} · ${when(event.emailReceivedAt)}`}
								trailing={
									<div className="flex flex-wrap items-center gap-2">
										{event.inboxUrl && (
											<Button
												size="sm"
												variant="ghost"
												nativeButton={false}
												render={<a href={event.inboxUrl} target="_blank" rel="noopener noreferrer" />}
											>
												<Trans>Open email</Trans>
											</Button>
										)}
										<Button
											size="sm"
											variant="ghost"
											disabled={resolveReceipt.isPending}
											onClick={() => dismissWithUndo(event.id, t`Receipt dismissed`)}
										>
											<Trans>Dismiss</Trans>
										</Button>
										<Button
											size="sm"
											variant="secondary"
											disabled={resolveReceipt.isPending}
											onClick={() => resolveReceipt.mutate({ eventId: event.id, action: "track" })}
										>
											<Trans>Add as applied</Trans>
										</Button>
									</div>
								}
							/>
						);
					})}
					{visibleInquiries.map((event) => {
						const linkedApp = event.applicationId ? appsById.get(event.applicationId) : undefined;
						const company = isolate(event.detectedCompany ?? linkedApp?.company ?? t`Employer`);
						const status =
							linkedApp?.status ?? (event.classification === "interview_invite" ? "interview" : "screening");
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
						const roleText = event.detectedRole ?? linkedApp?.role;
						const subtitle = [kindLabel, roleText ? isolate(roleText) : null, when(event.emailReceivedAt)]
							.filter(Boolean)
							.join(" · ");

						return (
							<ListRow
								key={`inquiry:${event.id}`}
								interactive={Boolean(event.applicationId)}
								leading={<StageDot status={status}>{null}</StageDot>}
							>
								<span className="flex min-w-0 flex-1 flex-col gap-px">
									{event.applicationId ? (
										<Link
											to="/dashboard/applications/$applicationId/{-$tab}"
											params={{
												applicationId: event.applicationId,
												tab: event.classification === "interview_invite" ? undefined : "messages",
											}}
											search={event.classification === "interview_invite" ? { edit: "interview" } : undefined}
											className={cn("truncate t-row-title", rowLinkClassName)}
										>
											{title}
										</Link>
									) : (
										<span className="truncate t-row-title">{title}</span>
									)}
									<span className="truncate text-[13px]/[18px] text-ink-3">{subtitle}</span>
								</span>
								<div className="relative z-10 flex shrink-0 items-center gap-2">
									{event.inboxUrl && (
										<Button
											size="sm"
											variant="ghost"
											nativeButton={false}
											render={<a href={event.inboxUrl} target="_blank" rel="noopener noreferrer" />}
										>
											<Trans>Open email</Trans>
										</Button>
									)}
									<Button size="sm" variant="ghost" onClick={() => dismissWithUndo(event.id, t`Marked handled`)}>
										<Trans>Done</Trans>
									</Button>
								</div>
							</ListRow>
						);
					})}
					{attention.map(({ application, step }) => {
						const { title, subtitle } = line(application, step, compact);
						const leading = <StageDot status={application.status}>{null}</StageDot>;
						if (step.kind === "offer" || compact || phone)
							return (
								<ListRow
									key={application.id}
									leading={leading}
									title={title}
									subtitle={subtitle}
									caret
									render={
										step.kind === "offer" ? (
											<Link to="/dashboard/career/offers" />
										) : (
											<Link
												to="/dashboard/applications/$applicationId/{-$tab}"
												params={{ applicationId: application.id, tab: "messages" }}
											/>
										)
									}
								/>
							);
						return (
							<ListRow key={application.id} interactive leading={leading}>
								<span className="flex min-w-0 flex-1 flex-col gap-px">
									<Link
										to="/dashboard/applications/$applicationId/{-$tab}"
										params={{ applicationId: application.id, tab: "messages" }}
										className={cn("truncate t-row-title", rowLinkClassName)}
									>
										{title}
									</Link>
									<span className="truncate text-[13px]/[18px] text-ink-3">{subtitle}</span>
								</span>
								<HoverActions>
									<Button
										size="sm"
										variant="ghost"
										disabled={actions.logFollowUp.isPending}
										onClick={() => actions.logFollowUp.mutate({ id: application.id })}
									>
										<Trans>Done</Trans>
									</Button>
									<Button
										size="sm"
										variant="secondary"
										nativeButton={false}
										render={
											<Link
												to="/dashboard/applications/$applicationId/{-$tab}"
												params={{ applicationId: application.id, tab: "messages" }}
											/>
										}
									>
										<Trans>Draft a note</Trans>
									</Button>
								</HoverActions>
								<RowCaret />
							</ListRow>
						);
					})}
				</List>
			)}
		</section>
	);
}

/** Row controls that take the caret's place on hover and keyboard focus; touch screens always show them. */
function HoverActions({ children }: { children: ReactNode }) {
	return (
		<span className="pointer-events-none relative z-10 flex shrink-0 items-center gap-3.5 opacity-0 group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100 group-hover/row:pointer-events-auto group-hover/row:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100">
			{children}
		</span>
	);
}

function RowCaret() {
	return (
		<Icon
			name="caret-right"
			size={18}
			className="pointer-events-none absolute end-0 text-ink-3 group-focus-within/row:opacity-0 group-hover/row:opacity-0 pointer-coarse:hidden"
		/>
	);
}

/**
 * A list row in its own animated wrapper is that wrapper's last child, so the row's own `last:` rule would drop every
 * hairline: the wrapper puts it back between rows and keeps it off the list's last row.
 */
const COLLAPSE_ROW = "-mx-3 px-3 [&:last-child>*]:border-b-0 [&:not(:last-child)>*:last-child]:border-b";

// ---- From your schedules ----

const resultKind = (kind: Notification["notice"]["type"]): { icon: IconName; source: string; action: string } => {
	if (kind === "opportunities") return { icon: "globe-simple", source: t`Role discovery`, action: t`Review` };
	if (kind === "followup") return { icon: "envelope-simple", source: t`Follow-up reminder`, action: t`Review draft` };
	if (kind === "briefing")
		return { icon: "clipboard-text", source: t`Interview preparation`, action: t`Open briefing` };
	return { icon: "warning-circle", source: t`Schedules`, action: t`Open` };
};

type ScheduleResultsProps = {
	rows: Notification[];
	unread: number;
	readCount: number;
	showRead: boolean;
	onShowRead: (show: boolean) => void;
	isUnread: (row: Notification) => boolean;
	now: Date;
	onHide: (id: string) => void;
	onRestore: (id: string) => void;
};

/** Each finished run is one row: what it made, which schedule and when, and one way in. The tick marks it read. */
function ScheduleResults({
	rows,
	unread,
	readCount,
	showRead,
	onShowRead,
	isUnread,
	now,
	onHide,
	onRestore,
}: ScheduleResultsProps) {
	const queryClient = useQueryClient();
	const router = useRouter();
	const stamp = useStamp();
	const queryKey = orpc.career.notifications.queryKey({ input: {} });

	// Hidden at once; the server hears about it when the toast closes.
	const markRead = (row: Notification) => {
		withQueryUndo({
			queryClient,
			queryKey: orpc.career.notifications.key(),
			description: t`Marked as read`,
			errorMessage: t`Couldn't mark this as read. Try again.`,
			prepare: () => prepareRpc(client.career.markNotificationRead, { id: row.id }),
			hide: () => {
				onHide(row.id);
				queryClient.setQueryData(queryKey, (current) =>
					current?.map((item) => (item.id === row.id ? { ...item, readAt: new Date() } : item)),
				);
			},
			restore: () => onRestore(row.id),
		});
	};

	// Written here, not taken from the server's English title and body, so they follow the interface language.
	const title = (row: Notification) => {
		const notice = row.notice;
		if (notice.type === "opportunities")
			return plural(notice.count, { one: "# new role found", other: "# new roles found" });
		if (notice.type === "briefing") return t`Briefing ready for ${isolate(notice.company)}`;
		if (notice.type === "followup") return t`Time to follow up with ${isolate(notice.company)}`;
		return row.title;
	};
	const detail = (row: Notification) => {
		const notice = row.notice;
		if (notice.type === "opportunities") return t`for “${notice.query}”`;
		if (notice.type === "followup") return notice.note ? `“${notice.note}”` : null;
		if (notice.type === "briefing") return notice.role;
		return row.body || null;
	};
	const open = (row: Notification) => {
		if (row.notice.type === "opportunities")
			return document.getElementById("new-roles")?.scrollIntoView({ block: "start", behavior: "smooth" });
		if (row.url) router.history.push(row.url);
	};

	return (
		<section aria-labelledby="from-schedules">
			<SectionHeading
				id="from-schedules"
				className="pt-5"
				note={unread ? t`${i18n.number(unread)} new` : undefined}
				action={
					readCount > 0 && (
						<button type="button" className="hover:underline" onClick={() => onShowRead(!showRead)}>
							{showRead ? <Trans>Hide read</Trans> : <Trans>Show {i18n.number(readCount)} read</Trans>}
						</button>
					)
				}
			>
				<Trans>From your schedules</Trans>
			</SectionHeading>
			<List>
				<AnimatePresence initial={false}>
					{rows.map((row) => {
						const kind = resultKind(row.notice.type);
						// Only in-app paths: notifications link into the app, never elsewhere.
						const actionable = row.notice.type === "opportunities" || /^\/(?!\/)/.test(row.url ?? "");
						return (
							<CollapseRow key={row.id} className={COLLAPSE_ROW}>
								<ListRow
									leading={
										<IconTile className="bg-hover">
											<Icon name={kind.icon} size={20} />
										</IconTile>
									}
									title={title(row)}
									subtitle={[kind.source, stamp(row.createdAt, now), detail(row)].filter(Boolean).join(" · ")}
									variant={isUnread(row) ? "default" : "dim"}
									trailing={
										<span className="flex items-center gap-3.5">
											{actionable && (
												<Button size="sm" variant="secondary" onClick={() => open(row)}>
													{kind.action}
												</Button>
											)}
											{isUnread(row) && (
												<IconButton
													icon="check"
													label={t`Mark as read`}
													size="icon-sm"
													variant="ghost"
													className="text-ink-2"
													onClick={() => markRead(row)}
												/>
											)}
										</span>
									}
								/>
							</CollapseRow>
						);
					})}
				</AnimatePresence>
			</List>
		</section>
	);
}

// ---- Pick up where you left off ----

type DocumentSummary = RouterOutput["documents"]["list"][number];

function PickUp({ documents }: { documents: DocumentSummary[] }) {
	if (documents.length === 0) return null;
	return (
		<section aria-labelledby="pick-up">
			<SectionHeading id="pick-up">
				<Trans>Pick up where you left off</Trans>
			</SectionHeading>
			<List>
				{documents.map((document) => {
					const edited = formatEdited(document.editedAt, i18n.locale);
					return (
						<ListRow
							key={`${document.type}:${document.id}`}
							leading={<DocumentThumb kind={document.type} />}
							title={isolate(document.name)}
							subtitle={document.type === "resume" ? t`Resume · edited ${edited}` : t`Cover letter · edited ${edited}`}
							value={<DocumentStatusBadge document={document} />}
							caret
							render={
								document.type === "resume" ? (
									<Link to="/builder/$resumeId" params={{ resumeId: document.id }} />
								) : (
									<Link to="/builder/letter/$coverLetterId" params={{ coverLetterId: document.id }} />
								)
							}
						/>
					);
				})}
			</List>
		</section>
	);
}

// ---- Coming up ----

export function ComingUp({ now }: { now: Date }) {
	const { format, plainTime, timeZone } = useCareerTime();
	const applications = useQuery(applicationsListQueryOptions());
	const offers = useQuery(savedOffersQueryOptions());
	const upcomingMail = useQuery(
		orpc.mailSync?.upcomingEvents?.queryOptions({ input: {} }) ?? {
			queryKey: ["mailSync", "upcomingEvents"],
			queryFn: (): Promise<RouterOutput["mailSync"]["upcomingEvents"]> => Promise.resolve([]),
			enabled: false,
		},
	);
	const appEvents = upcomingApplicationEvents(
		applications.data ?? [],
		offers.data ? latestOfferHints(offers.data) : undefined,
		now,
		timeZone,
	)
		// Follow-ups that are due already sit in Needs you; the agenda holds calls, interviews and offer deadlines.
		.filter((event) => event.kind !== "follow-up");

	type AgendaItem =
		| { source: "app"; key: string; at: Date; event: (typeof appEvents)[number] }
		| {
				source: "mail";
				key: string;
				at: Date;
				mail: NonNullable<typeof upcomingMail.data>[number];
		  };

	const combined: AgendaItem[] = [
		...appEvents.map((event) => ({ source: "app" as const, key: event.key, at: event.at, event })),
		...(upcomingMail.data ?? []).map((mail) => ({
			source: "mail" as const,
			key: `mail:${mail.id}`,
			at: new Date(mail.scheduledAt),
			mail,
		})),
	]
		.sort((a, b) => a.at.getTime() - b.at.getTime() || a.key.localeCompare(b.key))
		.slice(0, 4);

	return (
		<section aria-labelledby="coming-up">
			<SectionHeading
				id="coming-up"
				action={
					combined.length > 0 && (
						<Link to="/dashboard/applications" search={{ view: "calendar" }} className="inline-block hover:underline">
							<Trans>Calendar</Trans>
						</Link>
					)
				}
			>
				<Trans>Coming up</Trans>
			</SectionHeading>
			{combined.length === 0 ? (
				<p className="max-w-[36ch] pt-1 text-[13px]/[18px] text-ink-3">
					<Trans>Interviews, follow-ups and offer deadlines appear here once you save a job.</Trans>
				</p>
			) : (
				<List>
					{combined.map((item) => {
						const clock = plainTime(item.at);
						const leading = (
							<DateColumn day={format(item.at, { day: "numeric" })} label={format(item.at, { weekday: "short" })} />
						);
						if (item.source === "mail") {
							const { mail } = item;
							const kindLabel =
								mail.classification === "coding_challenge"
									? t`Assessment`
									: mail.classification === "pre_screen"
										? t`Screening call`
										: t`Interview`;
							const company = isolate(mail.detectedCompany ?? t`Employer`);
							return (
								<ListRow
									key={item.key}
									interactive={Boolean(mail.applicationId)}
									leading={leading}
									trailing={
										mail.inboxUrl ? (
											<Button
												size="sm"
												variant="ghost"
												nativeButton={false}
												render={<a href={mail.inboxUrl} target="_blank" rel="noopener noreferrer" />}
											>
												<Trans>Open email</Trans>
											</Button>
										) : undefined
									}
								>
									<span className="flex min-w-0 flex-1 flex-col gap-px">
										{mail.applicationId ? (
											<Link
												to="/dashboard/applications/$applicationId/{-$tab}"
												params={{ applicationId: mail.applicationId, tab: undefined }}
												className={cn("truncate t-row-title", rowLinkClassName)}
											>
												{company}
											</Link>
										) : (
											<span className="truncate t-row-title">{company}</span>
										)}
										<span className="truncate text-[13px]/[18px] text-ink-3">{`${kindLabel} · ${clock}`}</span>
									</span>
								</ListRow>
							);
						}
						const { event } = item;
						const subtitle =
							event.kind === "interview"
								? `${interviewStepTitle(event.interview.kind)} · ${clock}`
								: clock === "23:59"
									? t`Offer deadline · end of day`
									: t`Offer deadline · ${clock}`;
						return (
							<ListRow
								key={event.key}
								// calm: request to lead — DateColumn draws the day over the label; the boards put the weekday on top.
								leading={leading}
								title={isolate(event.application.company)}
								subtitle={subtitle}
								render={
									event.kind === "offer" ? (
										<Link to="/dashboard/career/offers" />
									) : (
										<Link
											to="/dashboard/applications/$applicationId/{-$tab}"
											params={{ applicationId: event.application.id, tab: "prepare" }}
											search={{ round: event.interview.id }}
										/>
									)
								}
							/>
						);
					})}
				</List>
			)}
		</section>
	);
}

// ---- Schedules, beside the results ----

type SchedulesPanelProps = { deleted: string[]; onOpenSchedule: (schedule: string) => void };

const KIND_ORDER = ["discovery", "prepare", "follow-up"];

function SchedulesPanel({ deleted, onOpenSchedule }: SchedulesPanelProps) {
	const queryClient = useQueryClient();
	const { day, time, when } = useCareerTime();
	const queryKey = orpc.career.schedules.queryKey({ input: {} });
	const { data: schedules, isError, refetch } = useQuery(orpc.career.schedules.queryOptions({ input: {} }));
	const { data: webAccess } = useQuery(orpc.webAccess.status.queryOptions());
	const save = useMutation({
		...orpc.career.saveSchedule.mutationOptions(),
		onMutate: (input) => {
			const previous = queryClient.getQueryData(queryKey)?.find((item) => item.id === input.id);
			queryClient.setQueryData(queryKey, (current) =>
				current?.map((item) =>
					item.id === input.id
						? {
								...item,
								enabled: input.enabled ?? item.enabled,
								nextRunAt: input.nextRunAt instanceof Date ? input.nextRunAt : item.nextRunAt,
							}
						: item,
				),
			);
			return { previous };
		},
		onSuccess: (saved, input) => {
			const { title } = scheduleKind(input.kind);
			toast.add({
				description: input.enabled ? t`${title} is on · next ${when(saved.nextRunAt)}` : t`${title} paused`,
			});
		},
		onError: (error, _input, context) => {
			const previous = context?.previous;
			if (previous)
				queryClient.setQueryData(queryKey, (current) =>
					current?.map((item) => (item.id === previous.id ? previous : item)),
				);
			toastError(error, t`Couldn't change this schedule. Try again.`, { allowServerMessage: true });
		},
	});
	// A stable order (kind, then newest): an update must not reshuffle rows that share a creation time.
	const rows = schedules
		?.filter((row) => !deleted.includes(row.id))
		.sort(
			(a, b) =>
				KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
				new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() ||
				a.id.localeCompare(b.id),
		);

	const status = (row: Schedule) => {
		// A one-off's queued run goes by its outcome: still running or retrying, failed after its last try, or done.
		if (!row.intervalDays && row.lastQueuedAt) {
			const run = row.lastRun?.status;
			if (run === "failed") return t`Failed · ${day(row.nextRunAt)} · open to check it`;
			if (run === "queued" || run === "running") return t`Running · ${day(row.nextRunAt)}`;
			if (row.kind === "prepare") return t`Ran ${day(row.nextRunAt)} · done for this interview`;
			return t`Done · ${day(row.nextRunAt)}`;
		}
		if (row.lastRun?.status === "failed") return t`Last run failed · open to check it`;
		let line = when(row.nextRunAt);
		if (row.kind === "discovery") {
			const clock = time(row.nextRunAt);
			const next = day(row.nextRunAt);
			const days = row.intervalDays ?? 1;
			line =
				days === 1
					? t`Daily at ${clock} · next ${next}`
					: days === 7
						? t`Weekly at ${clock} · next ${next}`
						: t`Every ${ph({ days: i18n.number(days) })} days at ${clock} · next ${next}`;
		} else if (row.kind === "prepare") {
			const lead = row.lead === "2h" ? t`2 hours before` : row.lead === "morning" ? t`Morning of` : t`24 hours before`;
			line = `${lead} · ${line}`;
		}
		return row.enabled ? line : t`Paused · ${line}`;
	};

	const toggle = (row: Schedule, enabled: boolean) => {
		if (enabled && row.kind === "discovery" && webAccess?.discoveryManaged && row.discoveryPolicy !== "searxng-exa-v1")
			return onOpenSchedule(row.id);
		// Turning a repeating schedule back on starts from its next future run, at the same time of day.
		const nextRunAt =
			enabled && row.intervalDays
				? rollForward(new Date(row.nextRunAt), row.intervalDays, row.timezone)
				: new Date(row.nextRunAt);
		save.mutate({
			id: row.id,
			kind: row.kind as Kind,
			...(row.discoveryPolicy === "searxng-exa-v1" ? { discoveryPolicy: "searxng-exa-v1" as const } : {}),
			applicationId: row.applicationId,
			query: row.query,
			interviewId: row.interviewId,
			lead: row.lead as Lead | null,
			enabled,
			email: row.email,
			nextRunAt,
			timezone: row.timezone,
			intervalDays: row.intervalDays,
			aiProviderId: row.aiProviderId,
		});
	};

	return (
		<section aria-labelledby="schedules">
			<SectionHeading
				id="schedules"
				action={
					<Link to="/dashboard/career/schedules" className="inline-block hover:underline">
						<Trans>Manage</Trans>
					</Link>
				}
			>
				<Trans>Schedules</Trans>
			</SectionHeading>
			{isError ? (
				<CareerLoadError onRetry={() => void refetch()} />
			) : !rows ? (
				<Skeleton className="h-24" />
			) : rows.length === 0 ? (
				<EmptyState variant="compact" title={<Trans>Nothing scheduled yet.</Trans>} />
			) : (
				<List>
					{rows.map((row) => {
						const { title } = scheduleKind(row.kind);
						// A finished one-off has nothing left to run: it opens to pick a new time.
						const finished = !row.intervalDays && Boolean(row.lastQueuedAt);
						return (
							<ListRow
								key={row.id}
								interactive
								trailing={
									!finished && (
										<Switch
											aria-label={row.enabled ? t`${title} is on` : t`${title} is off`}
											checked={row.enabled}
											onCheckedChange={(enabled) => toggle(row, enabled)}
										/>
									)
								}
							>
								<button
									type="button"
									onClick={() => onOpenSchedule(row.id)}
									className={cn("flex min-w-0 flex-1 flex-col gap-px text-start", rowLinkClassName)}
								>
									<span className="truncate text-sm/[22px] font-medium">{title}</span>
									<span
										className={cn(
											"truncate text-[13px]/[18px]",
											row.lastRun?.status === "failed" ? "text-danger-text" : "text-ink-3",
										)}
									>
										{status(row)}
									</span>
								</button>
							</ListRow>
						);
					})}
				</List>
			)}
		</section>
	);
}

// ---- First run ----

/** A new account: import leads, Start blank is its peer, the sample a quiet third; then where to go next. */
function FirstRun() {
	const { startBlank, trySample, creating } = useStartDocument();
	const next: { icon: IconName; title: ReactNode; subtitle: ReactNode; link: ReactElement }[] = [
		{
			icon: "envelope-simple",
			title: <Trans>Connect your email</Trans>,
			subtitle: <Trans>Track application updates and requests from employers in one place.</Trans>,
			link: <Link to="/dashboard/settings/preferences" hash="mail-sync" />,
		},
		{
			icon: "briefcase",
			title: <Trans>Save a job</Trans>,
			subtitle: (
				<Trans>Paste a job link. The posting is kept, so Check, the assistant and your letter can use it.</Trans>
			),
			link: <Link to="/dashboard/applications" search={{ create: true }} />,
		},
		{
			icon: "target",
			title: <Trans>Set your preferences</Trans>,
			subtitle: <Trans>Roles, places and what matters to you. New roles are matched against them.</Trans>,
			link: <Link to="/dashboard/career/knowledge/preferences" />,
		},
		{
			icon: "books",
			title: <Trans>Add facts about your work</Trans>,
			subtitle: <Trans>What you've done, with numbers when you have them. The coach draws on them.</Trans>,
			link: <Link to="/dashboard/career/knowledge/facts" />,
		},
		{
			icon: "compass",
			title: <Trans>Ask the coach</Trans>,
			subtitle: <Trans>Bring a question about your search. Needs an AI connection.</Trans>,
			link: <Link to="/dashboard/career/coach/{-$conversationId}" params={{ conversationId: undefined }} />,
		},
	];

	return (
		<>
			<DropToImport />
			<HeroCard
				className="mt-5"
				title={<Trans>Start with your resume</Trans>}
				actions={
					<>
						<Button size="lg" className={LG} nativeButton={false} render={<Link to="/dashboard/documents/import" />}>
							<Icon name="file-arrow-up" />
							<Trans>Choose a file</Trans>
						</Button>
						<Button size="lg" variant="secondary" className={LG} disabled={creating} onClick={() => void startBlank()}>
							<Trans>Start blank</Trans>
						</Button>
						<Button size="lg" variant="ghost" className={LG} disabled={creating} onClick={() => void trySample()}>
							<Trans>Try a sample</Trans>
						</Button>
					</>
				}
			>
				<span className="block pointer-coarse:hidden">
					<Trans>
						Import the one you have and every section is laid out for you to refine, or start from a blank page. You can
						also drop a PDF, Word or JSON file anywhere in this window.
					</Trans>
				</span>
				<span className="hidden pointer-coarse:block">
					<Trans>
						Import the one you have and every section is laid out for you to refine, or start from a blank page.
					</Trans>
				</span>
			</HeroCard>
			<Columns
				aside={
					<section aria-labelledby="coming-up">
						<SectionHeading id="coming-up">
							<Trans>Coming up</Trans>
						</SectionHeading>
						<p className="max-w-[36ch] pt-1 text-[13px]/[18px] text-ink-3">
							<Trans>Interviews, follow-ups and offer deadlines appear here once you save a job.</Trans>
						</p>
					</section>
				}
			>
				<section aria-labelledby="when-ready">
					<SectionHeading id="when-ready">
						<Trans>When you're ready</Trans>
					</SectionHeading>
					<List>
						{next.map((item) => (
							<ListRow
								key={item.icon}
								leading={
									<IconTile>
										<Icon name={item.icon} size={20} />
									</IconTile>
								}
								title={item.title}
								subtitle={item.subtitle}
								caret
								render={item.link}
							/>
						))}
					</List>
				</section>
			</Columns>
		</>
	);
}
