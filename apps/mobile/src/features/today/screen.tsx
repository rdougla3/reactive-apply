import { plural, t } from "@lingui/core/macro";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState, type ReactNode } from "react";
import { View } from "react-native";
import Animated from "react-native-reanimated";
import {
	TODAY_ACTIVE_STAGES,
	selectRecentSavedApplications,
	summarizeApplicationPipeline,
	type TodayActiveStage,
} from "@reactive-resume/schema/applications/today";
import { AccountAvatar, CollectionState, DocumentPlaceholders } from "../documents/shared";
import { zoneCity } from "../settings/PreferencesScreen";
import { FlagMailEventSheet, type MobileFlaggableMailEvent, useIsMobileAdmin } from "./FlagMailEventSheet";
import { TodayMailNeedsRows, TodayMailUpcomingRow, useTodayMail } from "./mail";
import { chooseHero, todaySteps } from "./model";
import { useSession } from "@/auth/session";
import {
	completeStep,
	isStepComplete,
	undoStep,
	usePlatformActions,
	useAccount,
	useCareerPreferences,
	useCareerSchedules,
	useDataBackend,
	useDocuments,
	useSetupDismissed,
	useToday,
	useTravelNotice,
} from "@/data";
import { STORYBOARD } from "@/dev/storyboard/harness";
import { OpportunitiesSection } from "@/features/job-feed/OpportunitiesSection";
import {
	Button,
	SwipeRow,
	BottomSheet,
	Checkbox,
	Chip,
	showToast,
	Card,
	HeroCard,
	Icon,
	IconButton,
	ListRow,
	Monogram,
	RowDate,
	SectionHeading,
	StageDot,
	TabScreen,
	Text,
	TextLink,
	motion,
	useFadeUp,
	useTheme,
} from "@/ui";
import { curve } from "@/ui/motion";

/** Two-letter company mark: first letters of the first two words, or the first two letters of one word. */
const monogram = (company: string) => {
	const words = company.split(/\s+/).filter(Boolean);
	return (words.length > 1 ? `${words[0]?.[0] ?? ""}${words[1]?.[0] ?? ""}` : company.slice(0, 2)).toUpperCase();
};

const interviewLabel = (kind: string) => {
	switch (kind) {
		case "screening":
			return t`Screening call`;
		case "technical":
			return t`Technical interview`;
		case "behavioral":
			return t`Behavioral interview`;
		case "onsite":
			return t`Onsite interview`;
		default:
			return t`Interview`;
	}
};

type FirstRunPartProps = { index: number; children: ReactNode };
function FirstRunPart({ index, children }: FirstRunPartProps) {
	const style = useFadeUp({
		px: motion.fadeUpFirstRun,
		ms: motion.d3,
		delay: index * motion.stagger.firstRun,
		easing: curve.easeOutStrong,
	});
	return <Animated.View style={style}>{children}</Animated.View>;
}

export function TodayScreen() {
	const { colors } = useTheme();
	const today = useToday();
	const actions = usePlatformActions();
	const [selectingRoles, setSelectingRoles] = useState(false);
	const [selectedRoles, setSelectedRoles] = useState<string[]>([]);
	const [roleId, setRoleId] = useState<string>();
	const [flaggingMailEvent, setFlaggingMailEvent] = useState<MobileFlaggableMailEvent | null>(null);
	const setupDismissed = useSetupDismissed();
	const selectedRole = today.model.newRoles.find((role) => role.id === roleId);
	const documents = useDocuments();
	const account = useAccount();
	const isAdmin = useIsMobileAdmin();
	const preferences = useCareerPreferences();
	const schedules = useCareerSchedules();
	const session = useSession();
	const { backend } = useDataBackend();
	const router = useRouter();
	const fake = backend.kind === "fake";
	const mail = useTodayMail(!fake && session.status === "signed-in");
	// Storyboard flows reach T1's states: `preset=up-to-date`, `discovery-off`, `discovery-paused` or `offline`.
	const { preset: presetParam } = useLocalSearchParams<{ preset?: string }>();
	const preset = STORYBOARD ? presetParam : undefined;
	const upToDate = preset === "up-to-date";
	// `preset=travel` puts the phone on Lisbon time for the travel notice (S3).
	const travel = useTravelNotice(preset === "travel" ? "Europe/Lisbon" : undefined);
	const moveSchedules = async () => {
		try {
			await actions.run("auth.updateProfile", { timezone: travel.current });
			await travel.move();
		} catch {
			showToast({ message: t`Couldn't save the timezone. Try again.` });
		}
	};
	const applications = (today.applications.data ?? []).map((app) =>
		fake && app.id === "fieldnote" ? { ...app, appliedAt: new Date("2026-10-28T08:00:00Z") } : app,
	);
	const [, setStepRevision] = useState(0);
	const steps = todaySteps(applications, today.offers.data ?? [], today.now, today.timeZone).filter(
		(item) => !isStepComplete({ applicationId: item.application.id, kind: item.step.kind }),
	);
	const completeNextStep = (applicationId: string, kind: string) => {
		try {
			const handle = completeStep({ applicationId, kind });
			setStepRevision((n) => n + 1);
			showToast({
				message: t`Marked done`,
				action: {
					label: t`Undo`,
					onPress: () => {
						try {
							undoStep(handle);
							setStepRevision((n) => n + 1);
						} catch {
							setFailure(true);
						}
					},
				},
			});
		} catch {
			setFailure(true);
		}
	};
	const notifications = today.model.notifications;
	const hasResume = !!documents.data?.some((document) => document.type === "resume");
	const hasPreferences = Boolean(
		preferences.data &&
		(preferences.data.targetRoles.length > 0 ||
			preferences.data.locations.length > 0 ||
			preferences.data.maxOfficeDays !== null ||
			preferences.data.minBase.amount !== null),
	);
	const firstRun =
		!today.applications.isPending &&
		!documents.isPending &&
		!today.applications.isError &&
		!documents.isError &&
		!applications.length &&
		!notifications.length &&
		(fake || today.firstRun.data === true);
	const hero = upToDate
		? undefined
		: fake
			? (steps.find((item) => item.application.id === "lumen") ?? chooseHero(steps, today.now))
			: today.model.hero;
	const heroInterviewId = hero?.step.kind === "interview" ? hero.step.interview.id : undefined;
	const inquiryAppIds = new Set(mail.inquiries.flatMap((event) => (event.applicationId ? [event.applicationId] : [])));
	const needs = (
		upToDate
			? []
			: fake
				? steps.filter((item) => item !== hero && item.step.kind !== "interview")
				: today.model.needsYou
	).filter(({ application, step }) => !(step.kind === "no-reply" && inquiryAppIds.has(application.id)));
	const upcoming = upToDate ? [] : fake ? steps.filter((item) => item.step.kind === "interview") : today.model.comingUp;
	const combinedUpcoming = [
		...upcoming.flatMap((entry) =>
			entry.step.kind === "interview" && entry.step.interview.id !== heroInterviewId
				? [
						{
							kind: "app" as const,
							key: `app:${entry.application.id}:${entry.step.interview.id}`,
							at: entry.step.at,
							entry,
						},
					]
				: [],
		),
		...(upToDate
			? []
			: mail.upcoming.map((event) => ({
					kind: "mail" as const,
					key: `mail:${event.id}`,
					at: new Date(event.scheduledAt),
					event,
				}))),
	].sort((a, b) => a.at.getTime() - b.at.getTime() || a.key.localeCompare(b.key));
	const format = (date: Date, options: Intl.DateTimeFormatOptions) =>
		date.toLocaleDateString("en-GB", { ...options, timeZone: today.timeZone });
	const time = (date: Date) =>
		date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: today.timeZone });
	const refresh = () => {
		void today.applications.refetch();
		void today.notifications.refetch();
		void today.offers.refetch();
		void today.opportunities.refetch();
		void documents.refetch();
		mail.refetch();
	};
	const savedDiscovery = schedules.data?.find((schedule) => schedule.kind === "discovery");
	const discovery =
		preset === "discovery-off"
			? undefined
			: preset === "discovery-paused" && savedDiscovery
				? { ...savedDiscovery, enabled: false }
				: savedDiscovery;
	const roles = preset?.startsWith("discovery-") ? [] : (today.opportunities.data ?? []);
	const guest = session.status === "guest";
	const [failure, setFailure] = useState(false);
	useEffect(() => {
		if (!fake && today.firstRun.data && (hasResume || applications.length)) void today.firstRun.complete();
	}, [fake, hasResume, applications.length, today.firstRun]);
	const undo = (id: string) => {
		void today.completion.undo(id).catch(() => setFailure(true));
	};
	const complete = async (id: string) => {
		try {
			await today.completion.complete(id);
			showToast({ message: t`Marked done`, action: { label: t`Undo`, onPress: () => undo(id) } });
		} catch {
			setFailure(true);
		}
	};

	const activeSchedulesCount = (schedules.data ?? []).filter((item) => item.enabled).length;
	const mailSummary =
		mail.reauth.length > 0
			? t`Mail sync paused`
			: mail.connectedCount > 0
				? t`Mail sync active`
				: t`Email not connected`;
	const scheduleSummary =
		activeSchedulesCount > 0
			? plural(activeSchedulesCount, { one: "# schedule active", other: "# schedules active" })
			: t`No active schedules`;

	const { activeTotal: activePipelineTotal, counts: stageCounts } = summarizeApplicationPipeline(applications);
	const { items: recentSavedApplications, totalSaved: totalSavedApplications } = selectRecentSavedApplications(
		applications,
		3,
	);
	const stageLabel = (stage: TodayActiveStage) => {
		switch (stage) {
			case "saved":
				return t`Saved`;
			case "applied":
				return t`Applied`;
			case "screening":
				return t`Screening`;
			case "interview":
				return t`Interview`;
			case "offer":
				return t`Offer`;
		}
	};

	const remainingSetupSteps = [
		...(mail.connectedCount === 0
			? [{ key: "mail", label: t`Connect your email`, onPress: () => router.push("/settings/applicant") }]
			: []),
		...(!hasPreferences
			? [
					{
						key: "prefs",
						label: t`Set your preferences`,
						onPress: () => router.push("/career/knowledge/preferences"),
					},
				]
			: []),
		...(applications.length === 0
			? [{ key: "job", label: t`Save a job`, onPress: () => router.push("/applications/new") }]
			: []),
	];

	return (
		<>
			<TabScreen
				title={t`Today`}
				subtitle={
					firstRun
						? t`Welcome, ${account.data?.name.split(" ")[0] ?? ""}.`
						: `${format(today.now, { weekday: "long" })}, ${format(today.now, { day: "numeric", month: "long" })}`
				}
				avatar={<AccountAvatar />}
				actions={
					firstRun ? undefined : (
						<IconButton icon="magnifying-glass" label={t`Search`} onPress={() => router.push("/search")} />
					)
				}
				refreshing={today.applications.isRefetching && !today.applications.isPlaceholderData}
				onRefresh={refresh}
			>
				{today.connectivity.offline || preset === "offline" ? (
					<View style={{ padding: 24 }}>
						<Text variant="body">{t`Offline. Edits are saved on this device and sync when you reconnect.`}</Text>
					</View>
				) : null}
				{travel.show && travel.home ? (
					<Card style={{ marginHorizontal: 24, marginTop: 20 }}>
						<Text variant="body">
							{t`Your phone is on ${zoneCity(travel.current)} time. Schedules stay on ${zoneCity(travel.home)} time.`}
						</Text>
						<View style={{ flexDirection: "row", gap: 8 }}>
							<Button label={t`Move them`} tone="primary" onPress={() => void moveSchedules()} />
							<Button label={t`Keep ${zoneCity(travel.home)} time`} onPress={() => void travel.acknowledge()} />
						</View>
					</Card>
				) : null}
				{failure ? (
					<CollectionState
						message={t`Couldn't save your changes. Try again.`}
						action={t`Retry`}
						onPress={() => {
							void today.completion.refetch();
							setFailure(false);
						}}
					/>
				) : null}
				{guest ? (
					<Card style={{ marginHorizontal: 24, marginTop: 20 }}>
						<Text variant="label">{t`You're using a guest account`}</Text>
						<Text variant="body" color="ink2">
							{t`Your work is lost when you sign out or the session ends. Create an account or sign in to keep your resumes, cover letters and applications.`}
						</Text>
						<Button label={t`Create account`} onPress={() => router.push("/register")} />
						<TextLink label={t`Sign in`} onPress={() => router.push("/sign-in")} />
					</Card>
				) : null}
				{today.applications.isError ? (
					<CollectionState message={t`Couldn't load Today. Try again.`} action={t`Retry`} onPress={refresh} />
				) : null}
				{today.applications.isPending || documents.isPending ? (
					<>
						<View style={{ margin: 24 }}>
							<DocumentPlaceholders />
						</View>
						<DocumentPlaceholders count={4} />
					</>
				) : firstRun ? (
					<>
						<FirstRunPart index={1}>
							<Card style={{ marginHorizontal: 24, marginTop: 20 }} gap={14}>
								<View style={{ gap: 8 }}>
									<Text variant="keyLine" color="ink3">
										{t`Start here`}
									</Text>
									<Text variant="heading" accessibilityRole="header">
										{t`Bring in your resume`}
									</Text>
									<Text variant="body" color="ink2">
										{t`Import a PDF or Word file and we'll fill in every section. You can check each one after.`}
									</Text>
									<Button
										label={t`Import a resume`}
										size="lg"
										tone="primary"
										block
										onPress={() => router.push("/import")}
									/>
									<View style={{ flexDirection: "row", justifyContent: "center", paddingTop: 4 }}>
										<TextLink
											label={t`Start from a template instead`}
											onPress={() => router.push("/new?kind=resume")}
										/>
									</View>
								</View>

								<View style={{ borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 12, gap: 4 }}>
									<Text variant="label">{t`When you're ready`}</Text>
									<ListRow
										wrapTitle
										wrapSecondary
										title={t`Connect your email`}
										secondary={t`Track application updates and requests from employers in one place.`}
										leading={
											<Icon
												name={mail.connectedCount > 0 ? "check-circle" : "envelope-simple"}
												color={mail.connectedCount > 0 ? "accentText" : "ink2"}
											/>
										}
										onPress={() => router.push("/settings/applicant")}
									/>
									<ListRow
										wrapTitle
										wrapSecondary
										title={t`Set your preferences`}
										secondary={t`Roles, places and what matters to you. New roles are matched against them.`}
										leading={
											<Icon
												name={hasPreferences ? "check-circle" : "target"}
												color={hasPreferences ? "accentText" : "ink2"}
											/>
										}
										onPress={() => router.push("/career/knowledge/preferences")}
									/>
									<ListRow
										wrapTitle
										wrapSecondary
										title={t`Save a job you want`}
										secondary={t`Paste a link or share it from the browser`}
										leading={<Icon name="briefcase" />}
										onPress={() => router.push("/applications/new")}
										last
									/>
								</View>
							</Card>
						</FirstRunPart>
						{mail.hasNeedsYou ? (
							<>
								<SectionHeading title={t`Needs you`} />
								<TodayMailNeedsRows
									mail={mail}
									hasFollowingRows={false}
									timeZone={today.timeZone}
									onFlagMailEvent={isAdmin ? setFlaggingMailEvent : undefined}
								/>
							</>
						) : null}
						{mail.upcoming.length ? (
							<>
								<SectionHeading title={t`Coming up`} />
								{mail.upcoming.map((event, index) => (
									<TodayMailUpcomingRow
										key={event.id}
										event={event}
										format={format}
										time={time}
										last={index === mail.upcoming.length - 1}
									/>
								))}
							</>
						) : null}
						{!fake && session.status === "signed-in" && <OpportunitiesSection hideWhenEmpty />}
					</>
				) : (
					<>
						{!fake && (hasResume || applications.length > 0) ? (
							<View
								testID="today-applications-row"
								style={{
									marginHorizontal: 24,
									marginTop: 8,
									flexDirection: "row",
									alignItems: "center",
									flexWrap: "wrap",
									gap: 6,
								}}
							>
								<Text variant="caption" color="ink3" style={{ marginRight: 4 }}>
									{`${activePipelineTotal} `}
									{t`active in pipeline`}
								</Text>
								{TODAY_ACTIVE_STAGES.map((stage) => (
									<Chip
										key={stage}
										label={`${stageLabel(stage)} ${stageCounts[stage]}`}
										onPress={() => router.push({ pathname: "/applications", params: { stage } })}
									/>
								))}
							</View>
						) : null}

						{!fake && hasResume && !setupDismissed.dismissed && remainingSetupSteps.length > 0 ? (
							<Card style={{ marginHorizontal: 24, marginTop: 16 }} padding={16} gap={8}>
								<View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
									<View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
										<Icon name="check-circle" size={18} color="accentText" />
										<Text variant="label">{t`Resume ready`}</Text>
										<Text variant="caption" color="ink3">
											{t`· When you're ready`}
										</Text>
									</View>
									<IconButton
										icon="x"
										size={36}
										label={t`Dismiss setup`}
										onPress={() => void setupDismissed.dismiss()}
									/>
								</View>
								<View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
									{remainingSetupSteps.map((step) => (
										<Chip key={step.key} label={step.label} onPress={step.onPress} />
									))}
								</View>
							</Card>
						) : null}

						{hero ? (
							<HeroCard
								keyLine={
									hero.step.kind === "interview"
										? `${format(hero.step.at, { weekday: "long", day: "numeric", month: "short" }).replace(",", "")} · ${time(hero.step.at)}`
										: hero.step.kind === "offer"
											? t`Offer deadline`
											: t`Needs you`
								}
								stage={hero.application.status}
								title={
									hero.step.kind === "interview"
										? t`${interviewLabel(hero.step.interview.kind)} at ${hero.application.company}`
										: hero.step.kind === "offer"
											? t`Reply to ${hero.application.company}`
											: t`Follow up with ${hero.application.company}`
								}
								body={
									fake && hero.application.id === "lumen"
										? t`Your briefing is ready: likely questions, who you'll meet and three stories to tell.`
										: undefined
								}
							>
								<Button
									label={hero.step.kind === "interview" ? t`Open briefing` : t`Open application`}
									size="lg"
									tone="primary"
									block
									onPress={() =>
										router.push(
											`/applications/${hero.application.id}${hero.step.kind === "interview" ? "/prepare" : ""}`,
										)
									}
								/>
							</HeroCard>
						) : (
							<CollectionState
								message={t`You're up to date. Matched roles, reminders and finished briefings appear here.`}
							/>
						)}

						{needs.length || notifications.length || (!upToDate && mail.hasNeedsYou) ? (
							<>
								<SectionHeading title={t`Needs you`} />
								{!upToDate && mail.hasNeedsYou ? (
									<TodayMailNeedsRows
										mail={mail}
										hasFollowingRows={Boolean(needs.length || notifications.length)}
										timeZone={today.timeZone}
										onFlagMailEvent={isAdmin ? setFlaggingMailEvent : undefined}
									/>
								) : null}
								{needs.map(({ application, step }, index) => (
									<SwipeRow
										key={application.id}
										start={{
											key: "done",
											label: t`Done`,
											icon: "check",
											tone: "accent",
											onCommit: () => completeNextStep(application.id, step.kind),
										}}
									>
										<ListRow
											wrapTitle
											wrapSecondary
											key={application.id}
											title={
												step.kind === "offer"
													? t`Reply to ${application.company}`
													: t`Follow up with ${application.company}`
											}
											secondary={
												step.kind === "offer"
													? step.respondBy
														? t`Offer · by ${format(step.respondBy, { weekday: "long", day: "numeric", month: "short" }).replace(",", "")}`
														: t`Compare it with your other offers`
													: fake && application.id === "fieldnote"
														? t`Applied 28 Oct · a short note is fine now`
														: t`A short follow-up is usually fine now`
											}
											leading={<StageDot stage={application.status} />}
											trailing="caret"
											last={index === needs.length - 1 && !notifications.length}
											onPress={() =>
												router.push(
													step.kind === "offer" ? "/career/offers" : `/applications/${application.id}/messages`,
												)
											}
											testID={`today-needs-${application.id}`}
										/>
									</SwipeRow>
								))}
								{notifications.map((notice, index) => (
									<SwipeRow
										key={notice.id}
										start={{
											key: "done",
											label: t`Done`,
											icon: "check",
											tone: "accent",
											onCommit: () => {
												void complete(notice.id);
											},
										}}
									>
										<ListRow
											wrapTitle
											wrapSecondary
											key={notice.id}
											title={notice.title}
											secondary={notice.body}
											trailing="caret"
											last={index === notifications.length - 1}
											onPress={() => {
												if (notice.applicationId) {
													router.push(
														`/applications/${notice.applicationId}/${notice.notice.type === "briefing" ? "prepare" : "messages"}`,
													);
													return;
												}
												const scheduleMatch = /[?&]schedule=([^&#]+)/.exec(notice.url ?? "");
												if (scheduleMatch?.[1]) {
													router.push(`/career/schedules/${decodeURIComponent(scheduleMatch[1])}`);
													return;
												}
												if (notice.notice.type === "opportunities") {
													router.push("/roles");
													return;
												}
												router.push("/career");
											}}
										/>
									</SwipeRow>
								))}
							</>
						) : null}

						{!fake && session.status === "signed-in" ? (
							<View
								style={{
									marginHorizontal: 24,
									marginTop: 8,
									paddingTop: 10,
									borderTopWidth: 1,
									borderTopColor: colors.line,
									flexDirection: "row",
									alignItems: "center",
									justifyContent: "space-between",
									flexWrap: "wrap",
									gap: 8,
								}}
							>
								<Text variant="caption" color="ink3">
									{`${mailSummary} · ${scheduleSummary}`}
								</Text>
								<View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
									{mail.reauth.length > 0 ? (
										<TextLink
											label={t`Reconnect email`}
											variant="linkSmall"
											onPress={() => router.push("/settings/applicant")}
										/>
									) : null}
									<TextLink label={t`Schedules`} variant="linkSmall" onPress={() => router.push("/career")} />
								</View>
							</View>
						) : null}

						{combinedUpcoming.length ? (
							<>
								<SectionHeading
									title={t`Coming up`}
									action={t`Calendar`}
									onAction={() => router.push("/applications?view=calendar")}
								/>
								{combinedUpcoming.map((item, index) =>
									item.kind === "mail" ? (
										<TodayMailUpcomingRow
											key={item.key}
											event={item.event}
											format={format}
											time={time}
											last={index === combinedUpcoming.length - 1}
											onFlagMailEvent={isAdmin ? setFlaggingMailEvent : undefined}
										/>
									) : item.entry.step.kind === "interview" ? (
										<ListRow
											wrapTitle
											wrapSecondary
											key={item.key}
											title={item.entry.application.company}
											secondary={`${interviewLabel(item.entry.step.interview.kind)} · ${time(item.entry.step.at)}`}
											leading={
												<RowDate
													day={format(item.entry.step.at, { weekday: "short" })}
													date={format(item.entry.step.at, { day: "numeric" })}
												/>
											}
											trailing="caret"
											last={index === combinedUpcoming.length - 1}
											onPress={() => router.push(`/applications/${item.entry.application.id}`)}
										/>
									) : null,
								)}
							</>
						) : null}

						<SectionHeading
							title={t`Pick up where you left off`}
							count={totalSavedApplications > 0 ? String(totalSavedApplications) : undefined}
							action={t`All applications`}
							onAction={() =>
								router.push(
									totalSavedApplications > 0
										? { pathname: "/applications", params: { stage: "saved" } }
										: "/applications",
								)
							}
						/>
						{recentSavedApplications.length > 0 ? (
							<View style={{ marginHorizontal: 24, gap: 10 }}>
								{recentSavedApplications.map((app) => (
									<Card key={app.id} padding={0}>
										<ListRow
											wrapTitle
											wrapSecondary
											title={app.company}
											secondary={[
												app.role,
												app.location,
												t`Saved ${format(new Date(app.updatedAt), { day: "numeric", month: "short" })}`,
											]
												.filter(Boolean)
												.join(" · ")}
											leading={<Monogram letters={monogram(app.company)} />}
											trailing="caret"
											last
											onPress={() => router.push(`/applications/${app.id}/apply`)}
											testID={`today-pickup-${app.id}`}
										/>
									</Card>
								))}
							</View>
						) : (
							<CollectionState
								message={t`Jobs you save or start tailoring appear here until you apply.`}
								action={t`Save a job`}
								onPress={() => router.push("/applications/new")}
							/>
						)}

						{fake ? (
							<>
								<SectionHeading
									title={t`Matched roles`}
									count={fake && roles.length ? t`4 today` : String(roles.length)}
									action={selectingRoles ? t`Done` : t`Select`}
									onAction={() => {
										setSelectedRoles([]);
										setSelectingRoles(!selectingRoles);
									}}
								/>
								{roles.length ? (
									roles.map((role) => (
										<ListRow
											wrapTitle
											wrapSecondary
											key={role.id}
											title={role.role}
											secondary={[role.company, role.location, role.snippet].filter(Boolean).join(" · ")}
											leading={
												selectingRoles ? (
													<Checkbox value={selectedRoles.includes(role.id)} interactive={false} />
												) : (
													<Monogram letters={monogram(role.company)} />
												)
											}
											trailing="caret"
											onPress={() =>
												selectingRoles
													? setSelectedRoles((ids) =>
															ids.includes(role.id) ? ids.filter((id) => id !== role.id) : [...ids, role.id],
														)
													: setRoleId(role.id)
											}
											onLongPress={() => {
												setSelectingRoles(true);
												setSelectedRoles([role.id]);
											}}
											testID={`today-role-${role.id}`}
											last
										/>
									))
								) : (
									<CollectionState
										message={
											discovery?.enabled
												? t`No new roles today. Next run tomorrow, 07:00.`
												: discovery
													? t`Discovery is paused.`
													: t`Discovery is off.`
										}
										action={discovery?.enabled ? undefined : discovery ? t`Resume` : t`Turn on`}
										onPress={() =>
											router.push(discovery ? `/career/schedules/${discovery.id}` : "/career/knowledge/preferences")
										}
									/>
								)}
								{selectingRoles && selectedRoles.length ? (
									<View style={{ padding: 24 }}>
										<Button
											label={t`Not for me`}
											onPress={() => {
												void (async () => {
													try {
														for (const id of selectedRoles)
															await actions.write("stories-and-facts", "career.dismissOpportunity", { id });
														setSelectedRoles([]);
													} catch {
														setFailure(true);
													}
												})();
											}}
										/>
									</View>
								) : null}
							</>
						) : session.status === "signed-in" ? (
							<OpportunitiesSection />
						) : null}
					</>
				)}
				{today.notifications.data
					?.filter((notice) => today.completion.data?.[notice.id] && today.completion.data[notice.id] !== "undone")
					.map((notice) => (
						<ListRow
							key={notice.id}
							title={notice.title}
							secondary={t`Done`}
							trailing={<TextLink label={t`Undo`} onPress={() => undo(notice.id)} />}
						/>
					))}
			</TabScreen>
			{selectedRole ? (
				<BottomSheet title={selectedRole.role} height={480} onClose={() => setRoleId(undefined)}>
					<View style={{ padding: 24, gap: 20 }}>
						<Text variant="body">
							{selectedRole.company} · {selectedRole.location}
						</Text>
						<Text variant="body">{selectedRole.snippet}</Text>
						<Button
							label={t`Track in Applications`}
							onPress={() => {
								setRoleId(undefined);
								router.push(`/applications/new?opportunityId=${selectedRole.id}`);
							}}
						/>
						<Button
							label={t`Not for me`}
							onPress={() => {
								void actions
									.write("stories-and-facts", "career.dismissOpportunity", { id: selectedRole.id })
									.then(() => setRoleId(undefined))
									.catch(() => setFailure(true));
							}}
						/>
					</View>
				</BottomSheet>
			) : null}
			{flaggingMailEvent ? (
				<FlagMailEventSheet
					key={flaggingMailEvent.id}
					event={flaggingMailEvent}
					onClose={() => setFlaggingMailEvent(null)}
				/>
			) : null}
		</>
	);
}
