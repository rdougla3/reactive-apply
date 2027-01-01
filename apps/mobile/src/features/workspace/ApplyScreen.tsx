import { plural, t } from "@lingui/core/macro";
// W2 · Apply. Before applying: a checklist (Resume, Letter, Answers, Where to apply) with Open the form and Mark as
// applied, which opens the same "What did you send?" step as J7. After: exactly what was sent, frozen as versions.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { useLocalSearchParams, useRouter } from "expo-router";
import { openBrowserAsync } from "expo-web-browser";
import { useState } from "react";
import { View } from "react-native";
import { useWorkspace } from "./shared";
import { client } from "@/api/client";
import { getAccountScope } from "@/auth/session";
import { useApplicationWorkspace, useDocuments, useLetter, useResumeVersions } from "@/data";
import { sentStepHref } from "@/features/applications/actions";
import { LinkDocumentSheet } from "@/features/applications/detail-sheets";
import { clockTime, dayMonth, longDay, longWeekday, stageDate } from "@/features/applications/model";
import { useBarMenu } from "@/features/applications/parts";
import { storyboard } from "@/features/applications/storyboard";
import {
	BottomSheet,
	Button,
	DocThumb,
	FooterBar,
	IconButton,
	IconTile,
	layout,
	ListRow,
	MenuItem,
	PageSubtitle,
	PushScreen,
	SectionHeading,
	SheetScrollView,
	showToast,
	Text,
} from "@/ui";

const DAY_MS = 86_400_000;
const host = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

export function ApplyScreen() {
	const { id = "" } = useLocalSearchParams<{ id: string }>();
	const router = useRouter();
	const ws = useWorkspace(id);
	const workspace = useApplicationWorkspace(id);
	const app = ws.app;
	const versions = useResumeVersions(app?.resumeId ?? "");
	const resumes = useDocuments({ type: "resume" });
	const letter = useLetter(app?.coverLetterId ?? "");
	const more = useBarMenu();
	const [answersOpen, setAnswersOpen] = useState(false);
	const [picker, setPicker] = useState<"resume" | "letter" | null>(null);
	const answers = workspace.data?.answers ?? [];
	if (!app) return <PushScreen title={t`Apply`}>{null}</PushScreen>;

	const sent = app.status !== "saved";
	const defaultResume =
		!sent && !app.resumeId ? resumes.data?.find((doc) => doc.type === "resume" && doc.isDefault) : undefined;
	const sentOn = stageDate(app, "applied");
	const sentVersion =
		versions.data?.find((v) => v.id === app.sentResumeVersionId) ?? versions.data?.find((v) => v.kind === "sent");
	const sentAt = storyboard?.sentVersionAt[app.id] ?? (sentVersion ? new Date(sentVersion.createdAt) : null);
	const answerCount = storyboard?.answerCount[app.id] ?? answers.length;
	const followUp = sentOn ? new Date(sentOn.getTime() + 14 * DAY_MS) : null;
	const where = app.sourceUrl ?? "";
	const answersLine =
		answerCount === 1 ? t`1 answer saved` : answerCount ? t`${answerCount} answers saved` : t`No answers yet`;
	const copy = async (text: string) => {
		await Clipboard.setStringAsync(text);
		showToast({ message: t`Copied` });
	};

	return (
		<>
			<PushScreen
				title={t`Apply`}
				subtitle={
					<PageSubtitle status>
						{sent && sentOn ? t`Sent on ${longDay(sentOn, ws.zone)}` : t`Before you apply`}
					</PageSubtitle>
				}
				barEnd={
					sent ? undefined : more.wrap(<IconButton icon="dots-three" label={t`Document options`} onPress={more.open} />)
				}
				overlay={
					<>
						{more.menu(
							<>
								<MenuItem
									label={t`Choose a resume`}
									icon="file-text"
									onPress={() => {
										more.close();
										setPicker("resume");
									}}
								/>
								<MenuItem
									label={t`Choose a cover letter`}
									icon="envelope-simple"
									onPress={() => {
										more.close();
										setPicker("letter");
									}}
								/>
								<MenuItem
									label={t`New resume or letter`}
									icon="copy"
									onPress={() => {
										more.close();
										router.push("/new");
									}}
								/>
							</>,
						)}
						{picker ? <LinkDocumentSheet app={app} filterType={picker} onClose={() => setPicker(null)} /> : null}
					</>
				}
				footer={
					sent ? undefined : (
						<FooterBar>
							<Button
								label={t`Open the form`}
								tone="secondary"
								size="lg"
								grow
								disabled={!where}
								onPress={() => void openBrowserAsync(where)}
							/>
							<Button
								label={t`Mark as applied`}
								tone="primary"
								size="lg"
								grow
								onPress={() => router.push(sentStepHref(app.id))}
							/>
						</FooterBar>
					)
				}
			>
				<SectionHeading title={sent ? t`What you sent` : t`Documents for this job`} />
				<ListRow
					title={t`Resume`}
					secondary={
						sent
							? sentAt
								? t`Version sent ${dayMonth(sentAt, ws.zone)}, ${clockTime(sentAt, ws.zone)}`
								: t`No resume recorded`
							: app.resumeId
								? t`Ready`
								: defaultResume
									? t`${defaultResume.name} · Default resume`
									: t`None selected · tap to choose`
					}
					leading={<DocThumb />}
					trailing="caret"
					// Before applying, open the resume copy in the editor; after applying, Versions (B15) holds the sent version.
					onPress={
						app.resumeId
							? () => router.push(sent ? `/builder/${app.resumeId}/versions` : `/builder/${app.resumeId}`)
							: () => setPicker("resume")
					}
				/>
				<ListRow
					title={t`Cover letter`}
					secondary={
						letter.data?.name ?? (app.coverLetterId ? "" : sent ? t`No letter sent` : t`None selected · optional`)
					}
					leading={<DocThumb letter />}
					trailing="caret"
					onPress={
						app.coverLetterId
							? () => router.push(`/letter/${app.coverLetterId}`)
							: sent
								? undefined
								: () => setPicker("letter")
					}
				/>
				<ListRow
					title={t`Form answers`}
					secondary={answersLine}
					leading={<IconTile icon="list-checks" />}
					trailing="caret"
					onPress={() => setAnswersOpen(true)}
				/>
				<ListRow
					title={t`Where`}
					secondary={where ? host(where) : t`Add the application link`}
					leading={<IconTile icon="globe-simple" />}
					trailing="external"
					onPress={where ? () => void openBrowserAsync(where) : undefined}
				/>
				<MobileLinkHubRow applicationId={app.id} onCopy={copy} />
				{sent && followUp ? (
					<>
						<SectionHeading title={t`Next`} />
						<ListRow
							title={t`Follow up`}
							secondary={t`Suggested for ${longWeekday(followUp, ws.zone)}`}
							leading={<IconTile icon="envelope-simple" />}
							trailing="caret"
							last
							onPress={() => router.push(`/applications/${app.id}/messages`)}
						/>
					</>
				) : null}
			</PushScreen>
			{answersOpen ? (
				<BottomSheet title={t`Form answers`} height={640} onClose={() => setAnswersOpen(false)}>
					<SheetScrollView contentContainerStyle={{ paddingBottom: 24 }}>
						{answers.length === 0 ? (
							<View style={{ paddingHorizontal: layout.screenMargin }}>
								<Text variant="ui" color="ink3">
									{t`Answers you draft for this job's form are kept here to copy.`}
								</Text>
							</View>
						) : (
							answers.map((answer, i) => (
								<ListRow
									key={answer.id}
									title={answer.question}
									secondary={answer.answer}
									wrapTitle
									wrapSecondary
									last={i === answers.length - 1}
									onLongPress={() => void copy(answer.answer)}
									trailing={
										<Button
											label={t`Copy`}
											icon="copy"
											tone="secondary"
											size="sm"
											onPress={() => void copy(answer.answer)}
										/>
									}
								/>
							))
						)}
					</SheetScrollView>
				</BottomSheet>
			) : null}
		</>
	);
}

function MobileLinkHubRow({
	applicationId,
	onCopy,
}: {
	applicationId: string;
	onCopy: (text: string) => Promise<void>;
}) {
	const router = useRouter();
	const scope = getAccountScope();
	const cache = useQueryClient();
	const live = Boolean(scope && !storyboard);
	const hub = useQuery({
		queryKey: ["applicant-hub", scope],
		queryFn: () => client.linkHub.getMine({}, { context: { scope: scope ?? undefined } }),
		enabled: live,
	});
	const provider = useQuery({
		queryKey: ["applicant-hub-provider", scope],
		queryFn: () => client.linkHub.getCustomProvider({}, { context: { scope: scope ?? undefined } }),
		enabled: live,
	});
	const enabled = Boolean(provider.data?.enabled || hub.data?.enabled);
	const engagement = useQuery({
		queryKey: ["applicant-hub-engagement", scope, applicationId],
		queryFn: () => client.linkHub.applicationEngagement({ applicationId }, { context: { scope: scope ?? undefined } }),
		enabled: live && enabled,
	});
	const mint = useMutation({
		mutationFn: () => client.linkHub.mintApplicationRef({ applicationId }, { context: { scope: scope ?? undefined } }),
		onSuccess: async () => {
			await cache.invalidateQueries({ queryKey: ["applicant-hub-engagement", scope, applicationId] });
			showToast({ message: t`Tracked Link Hub address created` });
		},
		onError: () => showToast({ message: t`Couldn't create Link Hub address. Try again.` }),
	});

	if (!live || !hub.isSuccess || !enabled) {
		return (
			<ListRow
				title={t`Tracked portfolio link`}
				secondary={t`Set up Link Hub to see when recruiters visit`}
				leading={<IconTile icon="link-simple" />}
				trailing="caret"
				last
				onPress={() => router.push("/settings/link-hub")}
			/>
		);
	}

	const ref = engagement.data;
	if (!ref) {
		return (
			<ListRow
				title={t`Tracked portfolio link`}
				secondary={mint.isPending ? t`Creating tracked link…` : t`Tap to create this application's Link Hub address`}
				leading={<IconTile icon="link-simple" />}
				trailing="caret"
				last
				onPress={mint.isPending ? undefined : () => mint.mutate()}
			/>
		);
	}

	const visits =
		ref.openCount === 0 && ref.clickCount === 0
			? t`No recruiter visits yet`
			: `${plural(ref.openCount, { one: "# human open", other: "# human opens" })} · ${plural(ref.clickCount, { one: "# link click", other: "# link clicks" })}`;

	return (
		<ListRow
			title={t`Tracked portfolio link`}
			secondary={`${visits} · ${host(ref.url)}`}
			leading={<IconTile icon="link-simple" />}
			last
			onPress={() => router.push("/settings/link-hub")}
			trailing={<Button label={t`Copy`} icon="copy" tone="secondary" size="sm" onPress={() => void onCopy(ref.url)} />}
		/>
	);
}
