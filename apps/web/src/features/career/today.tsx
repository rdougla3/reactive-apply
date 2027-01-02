import type { ApplicationSummary } from "@/features/applications/types";
import type { RouterOutput } from "@/libs/orpc/client";
import type { NextStep } from "@reactive-resume/schema/applications/next-step";
import type { IconName } from "@reactive-resume/ui/components/icon";
import type { ReactElement, ReactNode } from "react";
import { i18n } from "@lingui/core";
import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useRouteContext, useRouter } from "@tanstack/react-router";
import { AnimatePresence } from "motion/react";
import { useState } from "react";
import { latestOfferHints } from "@reactive-resume/schema/applications/next-step";
import { applicationSentAt } from "@reactive-resume/schema/applications/outcomes";
import {
	selectRecentSavedApplications,
	summarizeApplicationPipeline,
	type TodayActiveStage,
} from "@reactive-resume/schema/applications/today";
import { upcomingApplicationEvents } from "@reactive-resume/schema/applications/upcoming";
import { Button } from "@reactive-resume/ui/components/button";
import { EmptyState } from "@reactive-resume/ui/components/empty-state";
import { Icon } from "@reactive-resume/ui/components/icon";
import { IconButton } from "@reactive-resume/ui/components/icon-button";
import { Skeleton } from "@reactive-resume/ui/components/skeleton";
import { useBreakpoint } from "@reactive-resume/ui/hooks/use-breakpoint";
import { getInitials, isolate } from "@reactive-resume/utils/string";
import { cn } from "@reactive-resume/utils/style";
import { CareerLoadError } from "./load-state";
import { MailEventContextMenu } from "./mail-classification-flag";
import { useApplicationsNeedingAttention, useMailNeedsYou } from "./needs-you";
import { ScheduleSheet } from "./schedule-sheet";
import { CollapseRow, useCareerTime, useNow, withQueryUndo } from "./shared";
import { HeroCard } from "@/components/calm/hero-card";
import { DateColumn, IconTile, List, ListRow, rowLinkClassName } from "@/components/calm/list-row";
import { SectionHeading } from "@/components/calm/section-heading";
import { StageDot } from "@/components/calm/stage-dot";
import { interviewCalendarAction } from "@/features/applications/calendar";
import { interviewStepTitle } from "@/features/applications/next-step";
import { applicationsListQueryOptions, savedOffersQueryOptions } from "@/features/applications/queries";
import { useApplicationActions } from "@/features/applications/use-application-actions";
import { DropToImport } from "@/features/documents/documents-page";
import { formatEdited } from "@/features/documents/filter";
import { useStartDocument } from "@/features/documents/use-start-document";
import { OpportunitiesSection } from "@/features/job-feed/opportunities-section";
import { useShortcutsPage } from "@/features/keyboard-shortcuts/store";
import { useSaveTimezone } from "@/features/settings/use-save-timezone";
import { getAccountGeneration } from "@/libs/auth/account-scope";
import { toastError } from "@/libs/error-message";
import { client, orpc, prepareRpc } from "@/libs/orpc/client";

type Notification = RouterOutput["career"]["notifications"][number];

type TodayPageProps = { schedule: string | undefined; onScheduleChange: (schedule: string | undefined) => void };

const SETUP_DISMISSED_KEY = "rx:today-setup-dismissed";

function readSetupDismissed(): boolean {
	try {
		return globalThis.localStorage?.getItem(SETUP_DISMISSED_KEY) === "1";
	} catch {
		return false;
	}
}

/** Calendar days from `now` to `value` in the account's timezone: 0 today, 1 tomorrow, -1 yesterday. */
function useDayDistance() {
	const { timeZone } = useCareerTime();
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
 * Today, the dashboard home:
 * 1. Combined date + active Applications pipeline row under Today, followed by progressive setup, imminent interview hero,
 *    and Needs you & Coming up tiles (or compact caught-up bar).
 * 2. Pick up where you left off: Tiled rows for your most recent saved applications.
 * 3. Opportunities for you: Curated editorial role cards linking to Roles.
 */
export function TodayPage({ schedule, onScheduleChange }: TodayPageProps) {
	useShortcutsPage(t`Today`);
	const { session } = useRouteContext({ strict: false });
	const { timeZone } = useCareerTime();
	const distance = useDayDistance();
	const now = useNow();
	const queryClient = useQueryClient();
	const notifications = useQuery(orpc.career.notifications.queryOptions({ input: {} }));
	const documentCounts = useQuery(
		orpc.documents?.counts?.queryOptions?.() ?? {
			queryKey: ["documents", "counts"],
			queryFn: () => Promise.resolve({ resume: 0, letter: 0, trash: 0, archive: 0 }),
		},
	);
	const profile = useQuery(
		orpc.career?.profile?.queryOptions?.() ?? {
			queryKey: ["career", "profile"],
			queryFn: () => Promise.resolve(null),
			enabled: false,
		},
	);
	const applications = useQuery(applicationsListQueryOptions());
	const offers = useQuery(savedOffersQueryOptions());
	const briefings = useQuery(orpc.career.savedItems.queryOptions({ input: { kind: "briefing" } }));
	const upcomingMail = useQuery(
		orpc.mailSync?.upcomingEvents?.queryOptions({ input: {} }) ?? {
			queryKey: ["mailSync", "upcomingEvents"],
			queryFn: (): Promise<RouterOutput["mailSync"]["upcomingEvents"]> => Promise.resolve([]),
			enabled: false,
		},
	);
	const schedules = useQuery(
		orpc.career?.schedules?.queryOptions?.({ input: {} }) ?? {
			queryKey: ["career", "schedules"],
			queryFn: () => Promise.resolve([]),
			enabled: false,
		},
	);
	const { attention: owed } = useApplicationsNeedingAttention(now);
	const mail = useMailNeedsYou();
	const [showRead, setShowRead] = useState(false);
	const [pending, setPending] = useState<string[]>([]);
	const [deletedSchedules, setDeletedSchedules] = useState<string[]>([]);
	const [setupDismissed, setSetupDismissed] = useState(readSetupDismissed);

	const deleteSchedule = (id: string) => {
		withQueryUndo({
			queryClient,
			queryKey: orpc.career.schedules.key(),
			description: t`Schedule deleted`,
			errorMessage: t`Couldn't delete this schedule. Try again.`,
			prepare: () => prepareRpc(client.career.deleteSchedule, { id }),
			hide: () => setDeletedSchedules((current) => [...current, id]),
			restore: () => setDeletedSchedules((current) => current.filter((item) => item !== id)),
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

	const dateSubline = (
		<p className="min-w-0 text-sm text-ink-3">
			{i18n.date(now, { weekday: "long", day: "numeric", month: "long", timeZone })}
			<TodayTimezoneNote />
		</p>
	);

	if (notifications.isError || documentCounts.isError || applications.isError)
		return (
			<>
				<div className="pt-0.5">{dateSubline}</div>
				<div className="pt-5">
					<CareerLoadError
						onRetry={() => {
							void notifications.refetch();
							void documentCounts.refetch();
							void applications.refetch();
						}}
					/>
					{sheet}
				</div>
			</>
		);
	if (!notifications.data || !documentCounts.data || !applications.data)
		return (
			<>
				<div className="pt-0.5">{dateSubline}</div>
				<div className="flex flex-col gap-5 pt-5">
					<Skeleton className="h-44 rounded-xl" />
					<div className="grid gap-5 xl:grid-cols-12">
						<Skeleton className="h-56 rounded-xl xl:col-span-7" />
						<Skeleton className="h-56 rounded-xl xl:col-span-5" />
					</div>
					{sheet}
				</div>
			</>
		);

	const isUnread = (row: Notification) => !row.readAt && !pending.includes(row.id);
	const unread = notifications.data.filter(isUnread);
	const visibleNotices = showRead ? notifications.data.filter((row) => !pending.includes(row.id)) : unread;
	const readCount = notifications.data.length - unread.length;

	const resumeCount = documentCounts.data.resume;
	const hasMailConnected = (mail.connections.data?.length ?? 0) > 0;
	const hasSavedJob = applications.data.length > 0;
	const hasPreferences = Boolean(
		profile.data &&
		(profile.data.targetRoles.length > 0 ||
			profile.data.locations.length > 0 ||
			profile.data.maxOfficeDays !== null ||
			profile.data.minBase.amount !== null),
	);
	const showPickUp = resumeCount > 0 || applications.data.length > 0;
	const setupShowsMailLink = resumeCount === 0 || (!setupDismissed && !hasMailConnected);

	// Select the next imminent interview (<= 7 days) once so InterviewHero and ComingUp never duplicate it.
	const upcomingEvents = upcomingApplicationEvents(
		applications.data,
		offers.data ? latestOfferHints(offers.data) : undefined,
		now,
		timeZone,
	);
	const imminentInterviews = upcomingEvents.flatMap((event) =>
		event.kind === "interview" && distance(event.at, now) <= 7 ? [event] : [],
	);
	const hasBriefingFor = (id: string) => briefings.data?.some((item) => item.interviewId === id) ?? false;
	const heroInterview = imminentInterviews.find((event) => hasBriefingFor(event.interview.id)) ?? imminentInterviews[0];
	const heroInterviewId = heroInterview?.interview.id;

	const inquiryAppIds = new Set(
		(mail.inquiries.data ?? []).flatMap((event) => (event.applicationId ? [event.applicationId] : [])),
	);
	const deduplicatedOwedCount = owed.filter(
		({ application, step }) => !(step.kind === "no-reply" && inquiryAppIds.has(application.id)),
	).length;
	const hasNeedsYouItems = mail.count + deduplicatedOwedCount + unread.length > 0;
	const remainingUpcomingAppCount = upcomingEvents.filter(
		(event) => event.kind !== "follow-up" && !(event.kind === "interview" && event.interview.id === heroInterviewId),
	).length;
	const hasComingUpItems = remainingUpcomingAppCount + (upcomingMail.data?.length ?? 0) > 0;

	const isFirstRunQuiet = resumeCount === 0 && !hasSavedJob && !hasNeedsYouItems && !hasComingUpItems && !showRead;
	const isCaughtUpQuiet = resumeCount > 0 && !hasNeedsYouItems && !hasComingUpItems && !showRead;

	const activeSchedules = (schedules.data ?? []).filter((item) => !deletedSchedules.includes(item.id) && item.enabled);
	const failedSchedules = (schedules.data ?? []).filter(
		(item) => !deletedSchedules.includes(item.id) && item.lastRun?.status === "failed",
	);

	return (
		<>
			<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pt-1">
				{dateSubline}
				{!isFirstRunQuiet && <ApplicationsPipelineRow applications={applications.data} />}
			</div>

			<InitialSetupTile
				resumeCount={resumeCount}
				hasMailConnected={hasMailConnected}
				hasSavedJob={hasSavedJob}
				hasPreferences={hasPreferences}
				onDismiss={() => setSetupDismissed(true)}
			/>

			<InterviewHero now={now} />

			{isFirstRunQuiet ? null : isCaughtUpQuiet ? (
				<CaughtUpStrip
					mailConnectedCount={mail.connections.data?.length ?? 0}
					mailReauthCount={mail.reauth.length}
					activeScheduleCount={activeSchedules.length}
					failedScheduleCount={failedSchedules.length}
					readCount={readCount}
					hideConnectEmail={setupShowsMailLink}
					onShowRead={() => setShowRead(true)}
				/>
			) : (
				<div data-testid="today-primary-tiles" className="mt-5 grid items-stretch gap-5 xl:grid-cols-12">
					<div className="flex min-w-0 flex-col xl:col-span-7">
						<NeedsYou
							now={now}
							tile
							hideConnectEmail={setupShowsMailLink}
							deletedSchedules={deletedSchedules}
							notifications={visibleNotices}
							unreadNotifications={unread.length}
							readCount={readCount}
							showRead={showRead}
							onShowRead={setShowRead}
							isUnread={isUnread}
							onHideNotification={(id) => setPending((current) => [...current, id])}
							onRestoreNotification={(id) => setPending((current) => current.filter((item) => item !== id))}
						/>
					</div>
					<aside className="flex min-w-0 flex-col xl:col-span-5">
						<ComingUp
							now={now}
							tile
							excludeInterviewId={heroInterviewId}
							hasApplications={applications.data.length > 0}
						/>
					</aside>
				</div>
			)}

			{showPickUp && <PickUpSection applications={applications.data} now={now} />}

			<OpportunitiesSection hideWhenEmpty={resumeCount === 0} />

			{sheet}
		</>
	);
}

type CaughtUpStripProps = {
	mailConnectedCount: number;
	mailReauthCount: number;
	activeScheduleCount: number;
	failedScheduleCount: number;
	readCount: number;
	hideConnectEmail: boolean;
	onShowRead: () => void;
};

/** Compact single-row status bar shown when both Needs you and Coming up are empty in steady state. */
function CaughtUpStrip({
	mailConnectedCount,
	mailReauthCount,
	activeScheduleCount,
	failedScheduleCount,
	readCount,
	hideConnectEmail,
	onShowRead,
}: CaughtUpStripProps) {
	const mailSummary =
		mailReauthCount > 0 ? t`Mail sync paused` : mailConnectedCount > 0 ? t`Mail sync active` : t`Email not connected`;
	const scheduleSummary =
		failedScheduleCount > 0
			? t`Schedule needs attention`
			: activeScheduleCount > 0
				? plural(activeScheduleCount, { one: "# schedule active", other: "# schedules active" })
				: t`No active schedules`;

	return (
		<section
			aria-label={t`Today status`}
			data-testid="today-caught-up"
			className="mt-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl border border-line bg-surface px-4 py-3 text-sm"
		>
			<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-ink-2">
				<span
					aria-hidden="true"
					className={cn(
						"size-2 shrink-0 rounded-full",
						mailReauthCount > 0 || failedScheduleCount > 0
							? "bg-warn"
							: mailConnectedCount > 0 || activeScheduleCount > 0
								? "bg-accent"
								: "bg-line-2",
					)}
				/>
				<span className="font-medium text-ink">
					<Trans>You're up to date</Trans>
				</span>
				<span aria-hidden="true" className="text-ink-3">
					·
				</span>
				<span className="text-xs text-ink-3">{mailSummary}</span>
				<span aria-hidden="true" className="text-ink-3">
					·
				</span>
				<span className="text-xs text-ink-3">{scheduleSummary}</span>
			</div>
			<div className="flex flex-wrap items-center gap-3 text-xs font-medium text-accent-text">
				{readCount > 0 && (
					<button type="button" className="touch-target relative hover:underline" onClick={onShowRead}>
						<Trans>Show {i18n.number(readCount)} read</Trans>
					</button>
				)}
				{mailReauthCount > 0 ? (
					<Link to="/dashboard/settings/preferences" hash="mail-sync" className="touch-target relative hover:underline">
						<Trans>Reconnect email</Trans>
					</Link>
				) : mailConnectedCount === 0 && !hideConnectEmail ? (
					<Link to="/dashboard/settings/preferences" hash="mail-sync" className="touch-target relative hover:underline">
						<Trans>Connect email</Trans>
					</Link>
				) : null}
				<Link to="/dashboard/career/schedules" className="touch-target relative hover:underline">
					<Trans>Schedules</Trans>
				</Link>
			</div>
		</section>
	);
}

/** "times in Lisbon · this device is on Berlin time · Use Berlin time": said once, under the date, when they differ. */
function TodayTimezoneNote() {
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

// ---- Progressive Combined Initial Setup Tile ----

const LG = "leading-5";

export type InitialSetupTileProps = {
	resumeCount: number;
	hasMailConnected: boolean;
	hasSavedJob: boolean;
	hasPreferences: boolean;
	onDismiss?: () => void;
};

export function InitialSetupTile({
	resumeCount,
	hasMailConnected,
	hasSavedJob,
	hasPreferences,
	onDismiss,
}: InitialSetupTileProps) {
	const { startBlank, trySample, creating } = useStartDocument();
	const [dismissed, setDismissed] = useState(readSetupDismissed);

	const setupItems: {
		key: string;
		icon: IconName;
		done: boolean;
		title: ReactNode;
		shortTitle: ReactNode;
		subtitle: ReactNode;
		link: ReactElement;
		compactLink: ReactElement;
	}[] = [
		{
			key: "mail",
			icon: "envelope-simple",
			done: hasMailConnected,
			title: <Trans>Connect your email</Trans>,
			shortTitle: <Trans>Connect email</Trans>,
			subtitle: <Trans>Track application updates and requests from employers in one place.</Trans>,
			link: <Link to="/dashboard/settings/preferences" hash="mail-sync" />,
			compactLink: (
				<Link
					key="mail"
					to="/dashboard/settings/preferences"
					hash="mail-sync"
					className="inline-flex items-center gap-1.5 rounded-sm border border-line bg-bg px-2.5 py-1 text-xs font-medium text-ink-2 transition-colors duration-quick hover:border-line-2 hover:text-ink"
				>
					<Icon name="envelope-simple" size={14} />
					<Trans>Connect your email</Trans>
				</Link>
			),
		},
		{
			key: "job",
			icon: "briefcase",
			done: hasSavedJob,
			title: <Trans>Save a job</Trans>,
			shortTitle: <Trans>Save a job</Trans>,
			subtitle: (
				<Trans>Paste a job link. The posting is kept, so Check, the assistant and your letter can use it.</Trans>
			),
			link: <Link to="/dashboard/applications" search={{ create: true }} />,
			compactLink: (
				<Link
					key="job"
					to="/dashboard/applications"
					search={{ create: true }}
					className="inline-flex items-center gap-1.5 rounded-sm border border-line bg-bg px-2.5 py-1 text-xs font-medium text-ink-2 transition-colors duration-quick hover:border-line-2 hover:text-ink"
				>
					<Icon name="briefcase" size={14} />
					<Trans>Save a job</Trans>
				</Link>
			),
		},
		{
			key: "preferences",
			icon: "target",
			done: hasPreferences,
			title: <Trans>Set your preferences</Trans>,
			shortTitle: <Trans>Set preferences</Trans>,
			subtitle: <Trans>Roles, places and what matters to you. New roles are matched against them.</Trans>,
			link: <Link to="/dashboard/career/knowledge/preferences" />,
			compactLink: (
				<Link
					key="preferences"
					to="/dashboard/career/knowledge/preferences"
					className="inline-flex items-center gap-1.5 rounded-sm border border-line bg-bg px-2.5 py-1 text-xs font-medium text-ink-2 transition-colors duration-quick hover:border-line-2 hover:text-ink"
				>
					<Icon name="target" size={14} />
					<Trans>Set your preferences</Trans>
				</Link>
			),
		},
		{
			key: "facts",
			icon: "books",
			done: false,
			title: <Trans>Add facts about your work</Trans>,
			shortTitle: <Trans>Add facts</Trans>,
			subtitle: <Trans>What you've done, with numbers when you have them. The coach draws on them.</Trans>,
			link: <Link to="/dashboard/career/knowledge/facts" />,
			compactLink: (
				<Link
					key="facts"
					to="/dashboard/career/knowledge/facts"
					className="inline-flex items-center gap-1.5 rounded-sm border border-line bg-bg px-2.5 py-1 text-xs font-medium text-ink-2 transition-colors duration-quick hover:border-line-2 hover:text-ink"
				>
					<Icon name="books" size={14} />
					<Trans>Add facts</Trans>
				</Link>
			),
		},
		{
			key: "coach",
			icon: "compass",
			done: false,
			title: <Trans>Ask the coach</Trans>,
			shortTitle: <Trans>Ask the coach</Trans>,
			subtitle: <Trans>Bring a question about your search. Needs an AI connection.</Trans>,
			link: <Link to="/dashboard/career/coach/{-$conversationId}" params={{ conversationId: undefined }} />,
			compactLink: (
				<Link
					key="coach"
					to="/dashboard/career/coach/{-$conversationId}"
					params={{ conversationId: undefined }}
					className="inline-flex items-center gap-1.5 rounded-sm border border-line bg-bg px-2.5 py-1 text-xs font-medium text-ink-2 transition-colors duration-quick hover:border-line-2 hover:text-ink"
				>
					<Icon name="compass" size={14} />
					<Trans>Ask the coach</Trans>
				</Link>
			),
		},
	];

	if (resumeCount === 0) {
		return (
			<>
				<DropToImport />
				<div
					data-testid="initial-setup-expanded"
					className="mt-5 rounded-xl border border-line bg-surface p-5 shadow-e1 sm:p-6"
				>
					<div className="grid gap-6 xl:grid-cols-12">
						<div className="flex flex-col justify-start gap-5 xl:col-span-6">
							<div>
								<h2 className="t-section-title text-ink">
									<Trans>Start with your resume</Trans>
								</h2>
								<p className="mt-2 text-[15px]/[24px] text-ink-2">
									<span className="block pointer-coarse:hidden">
										<Trans>
											Import the one you have and every section is laid out for you to refine, or start from a blank
											page. You can also drop a PDF, Word or JSON file anywhere in this window.
										</Trans>
									</span>
									<span className="hidden pointer-coarse:block">
										<Trans>
											Import the one you have and every section is laid out for you to refine, or start from a blank
											page.
										</Trans>
									</span>
								</p>
							</div>
							<div className="flex flex-wrap items-center gap-2.5">
								<Button
									size="lg"
									className={cn(LG, "max-sm:flex-1")}
									nativeButton={false}
									render={<Link to="/dashboard/documents/import" />}
								>
									<Icon name="file-arrow-up" />
									<Trans>Choose a file</Trans>
								</Button>
								<Button
									size="lg"
									variant="secondary"
									className={cn(LG, "max-sm:flex-1")}
									disabled={creating}
									onClick={() => void startBlank()}
								>
									<Trans>Start blank</Trans>
								</Button>
								<Button
									size="lg"
									variant="ghost"
									className={cn(LG, "max-sm:w-full")}
									disabled={creating}
									onClick={() => void trySample()}
								>
									<Trans>Try a sample</Trans>
								</Button>
							</div>
						</div>

						<section
							aria-labelledby="when-ready"
							className="border-t border-line pt-5 xl:col-span-6 xl:border-s xl:border-t-0 xl:ps-6 xl:pt-0"
						>
							<h3 id="when-ready" className="pb-1 t-section-heading text-ink">
								<Trans>When you're ready</Trans>
							</h3>
							<List>
								{setupItems.map((item) => (
									<ListRow
										key={item.key}
										leading={
											<IconTile>
												<Icon
													name={item.done ? "check-circle" : item.icon}
													size={20}
													className={item.done ? "text-accent-text" : undefined}
												/>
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
					</div>
				</div>
			</>
		);
	}

	const remainingCore = setupItems.filter(
		(item) => (item.key === "mail" || item.key === "preferences" || item.key === "job") && !item.done,
	);
	if (dismissed || remainingCore.length === 0) return null;

	const dismiss = () => {
		setDismissed(true);
		onDismiss?.();
		try {
			globalThis.localStorage?.setItem(SETUP_DISMISSED_KEY, "1");
		} catch {
			// Ignore storage errors in restricted browsing modes.
		}
	};

	return (
		<section
			aria-label={t`Finish setup`}
			data-testid="initial-setup-compact"
			className="mt-5 flex items-start justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3 sm:items-center"
		>
			<div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
				<span className="inline-flex items-center gap-1.5 text-sm font-medium text-ink">
					<Icon name="check-circle" size={18} className="text-accent-text" />
					<Trans>Resume ready</Trans>
				</span>
				<span className="text-xs text-ink-3">
					<Trans>· When you're ready:</Trans>
				</span>
				<div className="flex flex-wrap items-center gap-1.5">{remainingCore.map((item) => item.compactLink)}</div>
			</div>
			<IconButton
				icon="x"
				size="icon-sm"
				variant="ghost"
				className="shrink-0"
				label={t`Dismiss setup`}
				onClick={dismiss}
			/>
		</section>
	);
}

// ---- Hero: the next interview ----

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
	const heroMailEvent = nextMailEventId ? (mailEvents.data?.find((item) => item.id === nextMailEventId) ?? null) : null;
	const heroMailUrl = heroMailEvent?.inboxUrl ?? null;
	const hasBriefing = ready(interview.id);
	const days = distance(at, now);
	const when = `${format(at, { weekday: "long", day: "numeric", month: "short" })}, ${plainTime(at)}`;
	const inDays = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(days, "day");
	const calendar = interviewCalendarAction(application, interview, "PUBLISH", getAccountGeneration());
	const company = isolate(application.company);
	const kind = interviewStepTitle(interview.kind);

	return (
		<MailEventContextMenu event={heroMailEvent ? { ...heroMailEvent, canDismiss: false } : null}>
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
		</MailEventContextMenu>
	);
}

// ---- Needs you Tile (with integrated schedule notices & automation heartbeat footer) ----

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

const COLLAPSE_ROW = "-mx-3 px-3 [&:last-child>*]:border-b-0 [&:not(:last-child)>*:last-child]:border-b";

const resultKind = (kind: Notification["notice"]["type"]): { icon: IconName; source: string; action: string } => {
	if (kind === "opportunities") return { icon: "compass", source: t`Role discovery`, action: t`Review` };
	if (kind === "followup") return { icon: "envelope-simple", source: t`Follow-up reminder`, action: t`Review draft` };
	if (kind === "briefing")
		return { icon: "clipboard-text", source: t`Interview preparation`, action: t`Open briefing` };
	return { icon: "warning-circle", source: t`Schedules`, action: t`Open` };
};

type NeedsYouProps = {
	now: Date;
	compact?: boolean;
	first?: boolean;
	tile?: boolean;
	hideConnectEmail?: boolean;
	deletedSchedules?: string[];
	notifications?: Notification[];
	unreadNotifications?: number;
	readCount?: number;
	showRead?: boolean;
	onShowRead?: (show: boolean) => void;
	isUnread?: (row: Notification) => boolean;
	onHideNotification?: (id: string) => void;
	onRestoreNotification?: (id: string) => void;
};

const WARNING_NOTICE_TYPES = new Set<Notification["notice"]["type"]>([
	"schedule-failed",
	"email-failed",
	"briefing-paused",
]);

function formatMailboxLabel(email: string): string {
	if (email === "unreadable-mailbox" || email === "encrypted-mailbox") return t`your email account`;
	return isolate(email);
}

/** Fixed 40px leading wrapper for StageDot so dot rows align on the same vertical axis as IconTile rows. */
function AlignedStageDot({ status }: { status: ApplicationStatus }) {
	return (
		<span className="flex size-10 shrink-0 items-center justify-center">
			<StageDot status={status}>{null}</StageDot>
		</span>
	);
}

/** The steps you owe on your applications and inbox events, plus schedule results and a quiet automation footer. */
export function NeedsYou({
	now,
	compact = false,
	first = false,
	tile = false,
	hideConnectEmail = false,
	deletedSchedules = [],
	notifications = [],
	unreadNotifications,
	readCount = 0,
	showRead = false,
	onShowRead,
	isUnread = (row) => !row.readAt,
	onHideNotification,
	onRestoreNotification,
}: NeedsYouProps) {
	const queryClient = useQueryClient();
	const router = useRouter();
	const stamp = useStamp();
	const { when } = useCareerTime();
	const { attention: owed } = useApplicationsNeedingAttention(now);
	const allApps = useQuery(applicationsListQueryOptions());
	const mail = useMailNeedsYou();
	const schedules = useQuery(
		orpc.career?.schedules?.queryOptions?.({ input: {} }) ?? {
			queryKey: ["career", "schedules"],
			queryFn: () => Promise.resolve([]),
			enabled: false,
		},
	);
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

	const markNotificationRead = (row: Notification) => {
		const notificationsKey = orpc.career?.notifications?.queryKey?.({ input: {} });
		withQueryUndo({
			queryClient,
			queryKey: orpc.career?.notifications?.key?.() ?? ["career", "notifications"],
			description: t`Marked as read`,
			errorMessage: t`Couldn't mark this as read. Try again.`,
			prepare: () => prepareRpc(client.career.markNotificationRead, { id: row.id }),
			hide: () => {
				onHideNotification?.(row.id);
				if (notificationsKey) {
					queryClient.setQueryData(notificationsKey, (current) =>
						current?.map((item) => (item.id === row.id ? { ...item, readAt: new Date() } : item)),
					);
				}
			},
			restore: () => onRestoreNotification?.(row.id),
		});
	};

	const noticeTitle = (row: Notification) => {
		const notice = row.notice;
		if (notice.type === "opportunities")
			return plural(notice.count, { one: "# new role found", other: "# new roles found" });
		if (notice.type === "briefing") return t`Briefing ready for ${isolate(notice.company)}`;
		if (notice.type === "followup") return t`Time to follow up with ${isolate(notice.company)}`;
		return row.title;
	};
	const noticeDetail = (row: Notification) => {
		const notice = row.notice;
		if (notice.type === "opportunities") return t`for “${notice.query}”`;
		if (notice.type === "followup") return notice.note ? `“${notice.note}”` : null;
		if (notice.type === "briefing") return notice.role;
		return row.body || null;
	};
	const openNotice = (row: Notification) => {
		if (row.notice.type === "opportunities") {
			void router.navigate?.({ to: "/dashboard/roles" });
			return;
		}
		if (row.url) router.history?.push(row.url);
	};

	const visiblePending = (mail.pending.data ?? []).filter((event) => !hiddenMailIds.includes(event.id));
	const visibleInquiries = (mail.inquiries.data ?? []).filter((event) => !hiddenMailIds.includes(event.id));
	const inquiryAppIds = new Set(
		visibleInquiries.flatMap((event) => (event.applicationId ? [event.applicationId] : [])),
	);
	const appsById = new Map((allApps.data ?? []).map((app) => [app.id, app]));

	const attention = owed
		.filter(({ application, step }) => !(step.kind === "no-reply" && inquiryAppIds.has(application.id)))
		.toSorted((a, b) => Number(b.step.kind === "offer") - Number(a.step.kind === "offer"));

	const owedCount = mail.reauth.length + visiblePending.length + visibleInquiries.length + attention.length;
	const unreadCount = unreadNotifications ?? notifications.filter(isUnread).length;
	const actionableCount = owedCount + unreadCount;
	const totalVisibleRows = owedCount + notifications.length;
	const actions = useApplicationActions();
	const line = useNeedLine();
	const phone = useBreakpoint() === "mobile";

	const activeSchedules = (schedules.data ?? []).filter((item) => !deletedSchedules.includes(item.id) && item.enabled);
	const failedSchedules = (schedules.data ?? []).filter(
		(item) => !deletedSchedules.includes(item.id) && item.lastRun?.status === "failed",
	);
	const mailConnectedCount = mail.connections.data?.length ?? 0;

	const mailSummary =
		mail.reauth.length > 0
			? t`Mail sync paused`
			: mailConnectedCount > 0
				? t`Mail sync active`
				: t`Email not connected`;

	const scheduleSummary =
		failedSchedules.length > 0
			? t`Schedule needs attention`
			: activeSchedules.length > 0
				? plural(activeSchedules.length, { one: "# schedule active", other: "# schedules active" })
				: t`No active schedules`;

	return (
		<section
			aria-labelledby="needs-you"
			className={cn(tile && "flex h-full flex-1 flex-col justify-between rounded-xl border border-line bg-surface p-5")}
		>
			<div className="min-w-0">
				<SectionHeading
					id="needs-you"
					first={tile}
					className={cn(tile && "pt-0", !tile && first && "pt-5")}
					note={actionableCount ? i18n.number(actionableCount) : undefined}
					action={
						readCount > 0 &&
						onShowRead && (
							<button
								type="button"
								className="touch-target relative hover:underline"
								onClick={() => onShowRead(!showRead)}
							>
								{showRead ? (
									<Trans>Hide {i18n.number(readCount)} read</Trans>
								) : (
									<Trans>Show {i18n.number(readCount)} read</Trans>
								)}
							</button>
						)
					}
				>
					<Trans>Needs you</Trans>
				</SectionHeading>

				{totalVisibleRows === 0 ? (
					<EmptyState
						variant="compact"
						title={<Trans>You're up to date</Trans>}
						description={
							compact ? undefined : <Trans>Employer replies, follow-ups, and schedule results appear here.</Trans>
						}
					/>
				) : (
					<div
						data-testid="needs-you-scroll"
						className={cn(
							"-mx-3 scroll-py-3 overflow-x-hidden overflow-y-auto px-3",
							tile ? "calm-surface-scroll max-h-[min(18rem,34svh)]" : "calm-scroll max-h-[18rem]",
						)}
					>
						<List>
							{mail.reauth.map((conn) => (
								<ListRow
									key={`reauth:${conn.id}`}
									leading={
										<IconTile className="bg-warn-soft text-warn-text">
											<Icon name="warning-circle" size={20} />
										</IconTile>
									}
									title={t`Reconnect ${formatMailboxLabel(conn.email)}`}
									subtitle={t`Mail sync paused · sign in again to resume updates`}
									wrap
									caret
									render={<Link to="/dashboard/settings/preferences" hash="mail-sync" />}
								/>
							))}
							{visiblePending.map((event) => {
								const company = isolate(event.detectedCompany ?? t`Unknown employer`);
								const role = event.detectedRole ? isolate(event.detectedRole) : t`Application receipt`;
								return (
									<MailEventContextMenu
										key={`receipt:${event.id}`}
										event={event}
										onFlagged={({ dismissed }) => {
											if (dismissed) setHiddenMailIds((current) => [...current, event.id]);
										}}
									>
										<ListRow leading={<AlignedStageDot status="applied" />} className="items-start sm:items-center">
											<div className="flex min-w-0 flex-1 flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
												<span className="flex min-w-0 flex-1 flex-col gap-px">
													<span className="t-row-title [overflow-wrap:anywhere] text-ink">
														{t`Confirm application to ${company}`}
													</span>
													<span className="truncate text-[13px]/[18px] text-ink-3">{`${role} · ${when(event.emailReceivedAt)}`}</span>
												</span>
												<div className="relative z-10 flex shrink-0 flex-wrap items-center gap-2">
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
											</div>
										</ListRow>
									</MailEventContextMenu>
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
									<MailEventContextMenu
										key={`inquiry:${event.id}`}
										event={event}
										onFlagged={({ dismissed }) => {
											if (dismissed) setHiddenMailIds((current) => [...current, event.id]);
										}}
									>
										<ListRow
											interactive={Boolean(event.applicationId)}
											leading={<AlignedStageDot status={status} />}
											className="items-start sm:items-center"
										>
											<div className="flex min-w-0 flex-1 flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
												<span className="flex min-w-0 flex-1 flex-col gap-px">
													{event.applicationId ? (
														<Link
															to="/dashboard/applications/$applicationId/{-$tab}"
															params={{
																applicationId: event.applicationId,
																tab: event.classification === "interview_invite" ? undefined : "messages",
															}}
															search={event.classification === "interview_invite" ? { edit: "interview" } : undefined}
															className={cn("t-row-title [overflow-wrap:anywhere] text-ink", rowLinkClassName)}
														>
															{title}
														</Link>
													) : (
														<span className="t-row-title [overflow-wrap:anywhere] text-ink">{title}</span>
													)}
													<span className="truncate text-[13px]/[18px] text-ink-3">{subtitle}</span>
												</span>
												<div className="relative z-10 flex shrink-0 flex-wrap items-center gap-2">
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
														onClick={() => dismissWithUndo(event.id, t`Marked handled`)}
													>
														<Trans>Done</Trans>
													</Button>
												</div>
											</div>
										</ListRow>
									</MailEventContextMenu>
								);
							})}
							{attention.map(({ application, step }) => {
								const { title, subtitle } = line(application, step, compact);
								const leading = <AlignedStageDot status={application.status} />;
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
									<ListRow
										key={application.id}
										interactive
										leading={leading}
										caret
										actions={
											<span className="flex items-center gap-2">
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
											</span>
										}
									>
										<span className="flex min-w-0 flex-1 flex-col gap-px">
											<Link
												to="/dashboard/applications/$applicationId/{-$tab}"
												params={{ applicationId: application.id, tab: "messages" }}
												className={cn("truncate t-row-title text-ink", rowLinkClassName)}
											>
												{title}
											</Link>
											<span className="truncate text-[13px]/[18px] text-ink-3">{subtitle}</span>
										</span>
									</ListRow>
								);
							})}
							<AnimatePresence initial={false}>
								{notifications.map((row) => {
									const kind = resultKind(row.notice.type);
									const unreadRow = isUnread(row);
									const isWarning = WARNING_NOTICE_TYPES.has(row.notice.type);
									const actionable = row.notice.type === "opportunities" || /^\/(?!\/)/.test(row.url ?? "");
									const subtitleText = [kind.source, stamp(row.createdAt, now), noticeDetail(row)]
										.filter(Boolean)
										.join(" · ");
									return (
										<CollapseRow key={`notice:${row.id}`} className={COLLAPSE_ROW}>
											<ListRow
												leading={
													<IconTile className={isWarning ? "bg-warn-soft text-warn-text" : "bg-hover"}>
														<Icon name={kind.icon} size={20} />
													</IconTile>
												}
												className="items-start sm:items-center"
											>
												<div className="flex min-w-0 flex-1 flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
													<span className="flex min-w-0 flex-1 flex-col gap-px">
														<span
															className={cn(
																"text-[15px]/[22px] font-medium [overflow-wrap:anywhere]",
																unreadRow ? "text-ink" : "text-ink-3",
															)}
														>
															{noticeTitle(row)}
														</span>
														<span
															title={subtitleText}
															className={cn(
																"text-[13px]/[18px] text-ink-3",
																isWarning ? "[overflow-wrap:anywhere]" : "truncate",
															)}
														>
															{subtitleText}
														</span>
													</span>
													<span className="relative z-10 flex shrink-0 items-center gap-2">
														{actionable && (
															<Button
																size="sm"
																variant={unreadRow ? "secondary" : "ghost"}
																onClick={() => openNotice(row)}
															>
																{kind.action}
															</Button>
														)}
														{unreadRow && (
															<IconButton
																icon="check"
																label={t`Mark as read`}
																size="icon-sm"
																variant="ghost"
																className="text-ink-2"
																onClick={() => markNotificationRead(row)}
															/>
														)}
													</span>
												</div>
											</ListRow>
										</CollapseRow>
									);
								})}
							</AnimatePresence>
						</List>
					</div>
				)}
			</div>

			{tile && (
				<footer className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border-t border-line pt-3 text-xs text-ink-3">
					<span className="flex flex-wrap items-center gap-1.5">
						<span
							aria-hidden="true"
							className={cn(
								"size-1.5 rounded-full",
								mail.reauth.length > 0 || failedSchedules.length > 0
									? "bg-warn"
									: mailConnectedCount > 0 || activeSchedules.length > 0
										? "bg-accent"
										: "bg-line-2",
							)}
						/>
						<span>{mailSummary}</span>
						<span aria-hidden="true">·</span>
						<span>{scheduleSummary}</span>
					</span>
					<span className="flex items-center gap-3">
						{mail.reauth.length > 0 ? (
							<Link
								to="/dashboard/settings/preferences"
								hash="mail-sync"
								className="touch-target relative font-medium text-accent-text hover:underline"
							>
								<Trans>Reconnect email</Trans>
							</Link>
						) : mailConnectedCount === 0 && !hideConnectEmail ? (
							<Link
								to="/dashboard/settings/preferences"
								hash="mail-sync"
								className="touch-target relative font-medium text-accent-text hover:underline"
							>
								<Trans>Connect email</Trans>
							</Link>
						) : null}
						<Link
							to="/dashboard/career/schedules"
							className="touch-target relative font-medium text-accent-text hover:underline"
						>
							<Trans>Schedules</Trans>
						</Link>
					</span>
				</footer>
			)}
		</section>
	);
}

// ---- Coming up Tile ----

export function ComingUp({
	now,
	tile = false,
	excludeInterviewId,
	hasApplications,
}: {
	now: Date;
	tile?: boolean;
	excludeInterviewId?: string | undefined;
	hasApplications?: boolean | undefined;
}) {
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
	const hasAnyApplications = hasApplications ?? (applications.data?.length ?? 0) > 0;
	const appEvents = upcomingApplicationEvents(
		applications.data ?? [],
		offers.data ? latestOfferHints(offers.data) : undefined,
		now,
		timeZone,
	)
		.filter((event) => event.kind !== "follow-up")
		.filter((event) => !(event.kind === "interview" && event.interview.id === excludeInterviewId));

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
		<section
			aria-labelledby="coming-up"
			className={cn(tile && "flex h-full flex-1 flex-col rounded-xl border border-line bg-surface p-5")}
		>
			<SectionHeading
				id="coming-up"
				first={tile}
				className={cn(tile && "pt-0")}
				action={
					combined.length > 0 && (
						<Link
							to="/dashboard/applications"
							search={{ view: "calendar" }}
							className="touch-target relative inline-block hover:underline"
						>
							<Trans>Calendar</Trans>
						</Link>
					)
				}
			>
				<Trans>Coming up</Trans>
			</SectionHeading>
			{combined.length === 0 ? (
				<EmptyState
					variant="compact"
					title={<Trans>Nothing scheduled</Trans>}
					description={
						hasAnyApplications ? (
							<Trans>No interviews or offer deadlines on your calendar.</Trans>
						) : (
							<Trans>Interviews and offer deadlines appear here once you save a job.</Trans>
						)
					}
				/>
			) : (
				<div
					data-testid="coming-up-scroll"
					className={cn(
						"-mx-3 scroll-py-3 overflow-x-hidden overflow-y-auto px-3",
						tile ? "calm-surface-scroll max-h-[min(21rem,40svh)]" : "calm-scroll max-h-[21rem]",
					)}
				>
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
									<MailEventContextMenu key={item.key} event={mail}>
										<ListRow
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
									</MailEventContextMenu>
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
				</div>
			)}
		</section>
	);
}

// ---- Applications Pipeline Full Row (Today / Needs you section) & Pick up where you left off (Recent Saved Applications) ----

type ApplicationStatus = ApplicationSummary["status"];

const ACTIVE_STAGES: { status: TodayActiveStage; label: () => string }[] = [
	{ status: "saved", label: () => t`Saved` },
	{ status: "applied", label: () => t`Applied` },
	{ status: "screening", label: () => t`Screening` },
	{ status: "interview", label: () => t`Interview` },
	{ status: "offer", label: () => t`Offer` },
];

type ApplicationsPipelineRowProps = {
	applications: ApplicationSummary[];
};

export function ApplicationsPipelineRow({ applications }: ApplicationsPipelineRowProps) {
	const { activeTotal, counts } = summarizeApplicationPipeline(applications);

	return (
		<div
			role="group"
			aria-label={t`Applications`}
			data-testid="today-applications-row"
			className="flex min-w-0 flex-wrap items-center gap-1.5"
		>
			<span className="me-1 text-xs text-ink-3">
				<span className="font-mono font-medium text-ink-2">{i18n.number(activeTotal)}</span>{" "}
				<Trans>active in pipeline</Trans>
			</span>
			{ACTIVE_STAGES.map(({ status, label }) => {
				const stageCount = counts[status];
				return (
					<Link
						key={status}
						to="/dashboard/applications"
						search={{ stage: status }}
						className={cn(
							"touch-target relative inline-flex items-center gap-1.5 rounded-sm border border-line bg-surface px-2 py-0.5 text-xs text-ink-2 transition-colors duration-quick hover:border-line-2 hover:text-ink",
							stageCount === 0 && "opacity-60",
						)}
					>
						<StageDot status={status}>{null}</StageDot>
						<span>{label()}</span>
						<span className="font-mono text-ink-3">{i18n.number(stageCount)}</span>
					</Link>
				);
			})}
		</div>
	);
}

type PickUpSectionProps = {
	applications: ApplicationSummary[];
	now: Date;
};

export function PickUpSection({ applications, now }: PickUpSectionProps) {
	const { items: recentSaved, totalSaved } = selectRecentSavedApplications(applications, 3);

	return (
		<section aria-labelledby="pick-up">
			<SectionHeading
				id="pick-up"
				note={totalSaved > 0 ? i18n.number(totalSaved) : undefined}
				action={
					<Link
						to="/dashboard/applications"
						search={totalSaved > 0 ? { drafts: true } : undefined}
						className="inline-flex items-center gap-1 hover:underline"
					>
						<Trans>All applications</Trans>
						<Icon name="arrow-right" size={15} />
					</Link>
				}
			>
				<Trans>Pick up where you left off</Trans>
			</SectionHeading>
			<p className="-mt-1 pb-4 text-sm text-ink-3">
				<Trans>Your most recent saved applications, ready to tailor and submit.</Trans>
			</p>

			{recentSaved.length === 0 ? (
				<div className="rounded-xl border border-line bg-surface px-5 py-2">
					<EmptyState
						variant="compact"
						title={<Trans>No saved applications</Trans>}
						description={<Trans>Jobs you save or start tailoring appear here until you apply.</Trans>}
						action={
							<Button
								size="sm"
								variant="secondary"
								nativeButton={false}
								render={<Link to="/dashboard/applications" search={{ create: true }} />}
							>
								<Trans>Save a job</Trans>
							</Button>
						}
					/>
				</div>
			) : (
				<div
					data-testid="pickup-scroll"
					className="calm-scroll flex max-h-[min(15.5rem,30svh)] flex-col gap-2.5 overflow-x-hidden overflow-y-auto"
				>
					{recentSaved.map((application) => {
						const edited = formatEdited(application.updatedAt, i18n.locale, now.getTime());
						const subtitle = [
							isolate(application.role),
							application.location ? isolate(application.location) : null,
							t`Saved ${edited}`,
						]
							.filter(Boolean)
							.join(" · ");

						return (
							<Link
								key={application.id}
								to="/dashboard/applications/$applicationId/{-$tab}"
								params={{ applicationId: application.id, tab: "apply" }}
								className="group flex min-w-0 items-center gap-3.5 rounded-xl border border-line bg-surface px-4 py-3 transition-colors duration-quick hover:border-line-2"
							>
								<IconTile aria-hidden="true">{getInitials(application.company)}</IconTile>
								<span className="flex min-w-0 flex-1 flex-col gap-px">
									<span className="truncate t-row-title text-ink">{isolate(application.company)}</span>
									<span title={subtitle} className="truncate text-[13px]/[18px] text-ink-3">
										{subtitle}
									</span>
								</span>
								<span className="flex shrink-0 items-center gap-2.5">
									<StageDot status="saved" className="text-[13px]/[18px] text-ink-3">
										<Trans>Saved</Trans>
									</StageDot>
									<Icon name="caret-right" size={18} className="text-ink-3" />
								</span>
							</Link>
						);
					})}
				</div>
			)}
		</section>
	);
}
