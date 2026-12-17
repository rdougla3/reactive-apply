import type { CareerProfileUpdate } from "@reactive-resume/schema/career";
import { t } from "@lingui/core/macro";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useRef, useState } from "react";
import { View } from "react-native";
import { careerProfileUpdateSchema } from "@reactive-resume/schema/career";
import { parseDiscoverySettings } from "@reactive-resume/schema/job-feed";
import { priorityItems, movePriority } from "./model";
import { ResourceState, useCareerLeaveGuard } from "./shared";
import {
	ensureApproved,
	providerConnection,
	useAIProviders,
	useCareerActions,
	useCareerPreferences,
	useCareerSchedules,
	useDataActions,
	useDataBackend,
	useDocuments,
} from "@/data";
import {
	Button,
	FooterBar,
	Icon,
	IconButton,
	ListRow,
	PushScreen,
	ReorderList,
	type ReorderHandle,
	SectionHeading,
	Switch,
	Text,
	TextField,
	Chip,
	TextLink,
} from "@/ui";

function PreferencesContent() {
	const query = useCareerPreferences();
	const schedules = useCareerSchedules();
	const actions = useDataActions();
	const router = useRouter();
	const { edit } = useLocalSearchParams<{ edit?: string }>();
	const { backend } = useDataBackend();
	const [value, setValue] = useState(() =>
		edit === "roles"
			? (query.data?.targetRoles.join(", ") ?? "")
			: edit === "places"
				? (query.data?.locations.join(", ") ?? "")
				: edit === "work"
					? (query.data?.maxOfficeDays?.toString() ?? "")
					: edit === "pay"
						? (query.data?.minBase.amount?.toString() ?? "")
						: edit === "excluded"
							? (query.data?.excludedKeywords.join("\n") ?? "")
							: edit === "boards"
								? (query.data?.trackedAtsBoards.map((board) => `${board.provider}:${board.slug}`).join("\n") ?? "")
								: "",
	);
	const [levels, setLevels] = useState<string[]>(() => query.data?.experienceLevels ?? []);
	const [failure, setFailure] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const profile = query.data;
	// Roles: suggestions from your resume, as dashed chips to add (optional AI; S7 asks the first time).
	const career = useCareerActions();
	const providers = useAIProviders();
	const documents = useDocuments({ type: "resume" });
	const [suggested, setSuggested] = useState<string[] | null>(null);
	const suggest = async () => {
		const provider = providers.data?.find((p) => p.isDefault && p.enabled) ?? providers.data?.find((p) => p.enabled);
		if (!provider || !(await ensureApproved("resume-and-facts", providerConnection(provider)))) return;
		try {
			const result = await career.suggestRoles({
				providerId: provider.id,
				recipientVersion: provider.recipientVersion,
				resumeId: documents.data?.find((doc) => doc.type === "resume")?.id ?? null,
				includeKnowledge: true,
				locale: "en-US",
			});
			setSuggested(result.suggestions.map((row) => row.role));
		} catch {
			setFailure(t`Couldn't suggest roles. Try again.`);
		}
	};
	const chosen = value
		.split(",")
		.map((v) => v.trim().toLowerCase())
		.filter(Boolean);
	const discovery = schedules.data?.find((s) => s.kind === "discovery");
	const initialValue =
		edit === "roles"
			? (profile?.targetRoles.join(", ") ?? "")
			: edit === "places"
				? (profile?.locations.join(", ") ?? "")
				: edit === "work"
					? (profile?.maxOfficeDays?.toString() ?? "")
					: edit === "pay"
						? (profile?.minBase.amount?.toString() ?? "")
						: edit === "excluded"
							? (profile?.excludedKeywords.join("\n") ?? "")
							: edit === "boards"
								? (profile?.trackedAtsBoards.map((board) => `${board.provider}:${board.slug}`).join("\n") ?? "")
								: "";
	const levelsDirty = edit === "levels" && JSON.stringify(levels) !== JSON.stringify(profile?.experienceLevels ?? []);
	const guard = useCareerLeaveGuard(!!edit && (levelsDirty || (edit !== "levels" && value !== initialValue)));
	const open = (key: string, _initial: string) => {
		setFailure(null);
		router.push({ pathname: "/career/knowledge/preferences", params: { edit: key } });
	};
	const save = async () => {
		if (!profile || saving) return;
		let patch: CareerProfileUpdate = {};
		if (edit === "roles")
			patch = {
				targetRoles: value
					.split(",")
					.map((v) => v.trim())
					.filter(Boolean),
			};
		if (edit === "places")
			patch = {
				locations: value
					.split(",")
					.map((v) => v.trim())
					.filter(Boolean),
			};
		if (edit === "work") patch = { maxOfficeDays: value === "" ? null : Number(value) };
		if (edit === "pay") {
			if (value !== "" && !/^\d+$/.test(value)) {
				setFailure(t`Enter a full amount, such as 95000. Your previous amount is unchanged.`);
				return;
			}
			patch = { minBase: { ...profile.minBase, amount: value === "" ? null : Number(value) } };
		}
		if (edit === "levels") {
			try {
				patch = { experienceLevels: parseDiscoverySettings("", levels, "").experienceLevels };
			} catch {
				setFailure(t`Check your entries and try again.`);
				return;
			}
		}
		if (edit === "excluded") {
			try {
				patch = { excludedKeywords: parseDiscoverySettings(value, profile.experienceLevels, "").excludedKeywords };
			} catch {
				setFailure(t`Check your entries and try again.`);
				return;
			}
		}
		if (edit === "boards") {
			try {
				patch = { trackedAtsBoards: parseDiscoverySettings("", profile.experienceLevels, value).trackedAtsBoards };
			} catch {
				setFailure(t`Use one greenhouse:company, lever:company, or ashby:company board per line.`);
				return;
			}
		}
		const parsed = careerProfileUpdateSchema.safeParse(patch);
		if (!parsed.success) {
			setFailure(t`Check your entries and try again.`);
			return;
		}
		setSaving(true);
		try {
			await actions.write("profile", "career.updateProfile", parsed.data);
			guard.allowLeave();
			router.back();
		} catch {
			setFailure(t`Couldn't save your preferences. Try again.`);
		} finally {
			setSaving(false);
		}
	};
	const levelOptions = [
		["internship", t`Internship`],
		["entry", t`Entry`],
		["mid", t`Mid-level`],
		["senior", t`Senior`],
		["staff", t`Staff`],
		["lead", t`Lead`],
		["executive", t`Executive`],
	] as const;
	if (edit === "resume") {
		const choose = async (defaultResumeId: string | null) => {
			if (saving) return;
			setSaving(true);
			setFailure(null);
			try {
				await actions.write("profile", "career.updateProfile", { defaultResumeId });
				router.back();
			} catch {
				setFailure(t`Couldn't save your preferences. Try again.`);
			} finally {
				setSaving(false);
			}
		};
		const resumes = (documents.data ?? []).filter((doc) => doc.type === "resume");
		return (
			<PushScreen
				title={t`Default base resume`}
				subtitle={t`Prepare drafts tailor a copy of it when a job has no resume selected.`}
			>
				<View style={{ marginTop: 20 }}>
					<ListRow
						top
						title={t`None`}
						trailing={profile?.defaultResumeId ? undefined : <Icon name="check" />}
						last={resumes.length === 0}
						onPress={saving ? undefined : () => void choose(null)}
					/>
					{resumes.map((resume, index) => (
						<ListRow
							key={resume.id}
							title={resume.name}
							trailing={profile?.defaultResumeId === resume.id ? <Icon name="check" /> : undefined}
							last={index === resumes.length - 1}
							onPress={saving ? undefined : () => void choose(resume.id)}
						/>
					))}
				</View>
				{failure ? (
					<View style={{ padding: 24 }}>
						<Text variant="body" color="dangerText">
							{failure}
						</Text>
					</View>
				) : null}
			</PushScreen>
		);
	}
	if (edit)
		return (
			<PushScreen
				overlay={guard.confirmation}
				title={
					edit === "roles"
						? t`Roles`
						: edit === "places"
							? t`Places`
							: edit === "work"
								? t`Work`
								: edit === "pay"
									? t`Pay`
									: edit === "levels"
										? t`Experience levels`
										: edit === "excluded"
											? t`Excluded keywords`
											: t`Tracked ATS boards`
				}
				footer={
					<FooterBar>
						<Button
							label={failure === t`Couldn't save your preferences. Try again.` ? t`Retry` : t`Save`}
							block
							tone="primary"
							size="lg"
							disabled={saving}
							onPress={() => void save()}
						/>
					</FooterBar>
				}
			>
				<View style={{ padding: 24, gap: 20 }}>
					{edit === "levels" ? (
						<View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
							{levelOptions.map(([level, label]) => (
								<Chip
									key={level}
									label={label}
									on={levels.includes(level)}
									onPress={() =>
										setLevels(levels.includes(level) ? levels.filter((item) => item !== level) : [...levels, level])
									}
								/>
							))}
						</View>
					) : (
						<TextField
							label={
								edit === "roles"
									? t`Target roles, separated by commas`
									: edit === "places"
										? t`Places, separated by commas`
										: edit === "work"
											? t`Maximum office days a week`
											: edit === "pay"
												? t`Minimum base salary`
												: edit === "excluded"
													? t`Excluded keywords, one per line`
													: t`Tracked ATS boards, one provider:company per line`
							}
							multiline={edit === "excluded" || edit === "boards"}
							value={value}
							onChangeText={setValue}
							keyboardType={edit === "pay" || edit === "work" ? "number-pad" : "default"}
						/>
					)}
					{edit === "roles" ? (
						suggested && suggested.every((role) => chosen.includes(role.toLowerCase())) ? (
							<Text variant="ui" color="ink3">{t`You already have every role your resume suggests.`}</Text>
						) : suggested ? (
							<View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
								{suggested
									.filter((role) => !chosen.includes(role.toLowerCase()))
									.map((role) => (
										<Chip
											key={role}
											label={role}
											icon="plus"
											dashed
											testID={`role-${role}`}
											onPress={() => setValue((current) => [current.trim(), role].filter(Boolean).join(", "))}
										/>
									))}
							</View>
						) : (
							<TextLink label={t`Suggest roles from my resume`} icon="sparkle" onPress={() => void suggest()} />
						)
					) : null}
					{edit === "pay" ? (
						<>
							<Text variant="body">
								{profile?.minBase.currency} · {profile?.minBase.period}
							</Text>
							<Button label={t`Don't use pay to filter`} onPress={() => setValue("")} />
						</>
					) : null}
					{failure ? (
						<Text variant="body" color="dangerText">
							{failure}
						</Text>
					) : null}
				</View>
			</PushScreen>
		);
	const payLine = !profile
		? ""
		: profile.minBase.amount === null
			? t`Don't use pay to filter`
			: t`From ${new Intl.NumberFormat("en", { style: "currency", currency: profile.minBase.currency, maximumFractionDigits: 0 }).format(profile.minBase.amount)} a ${profile.minBase.period}`;
	return (
		<PushScreen title={t`Job search`} subtitle={t`Used to find new roles and to judge fit.`}>
			<ResourceState pending={query.isPending} error={query.isError} retry={() => void query.refetch()}>
				{profile ? (
					<>
						<View style={{ marginTop: 20 }}>
							<ListRow
								top
								title={t`Roles`}
								secondary={profile.targetRoles.join(", ")}
								trailing="caret"
								onPress={() => open("roles", profile.targetRoles.join(", "))}
							/>
							<ListRow
								title={t`Places`}
								secondary={profile.locations.join(" · ")}
								trailing="caret"
								onPress={() => open("places", profile.locations.join(", "))}
							/>
							<ListRow
								title={t`Work`}
								secondary={
									profile.maxOfficeDays === null
										? t`Hybrid or remote`
										: t`At most ${profile.maxOfficeDays} office days a week`
								}
								trailing="caret"
								onPress={() => open("work", profile.maxOfficeDays?.toString() ?? "")}
							/>
							<ListRow
								title={t`Pay`}
								secondary={payLine}
								// The amount is read with the row's name (VoiceOver, and the flow that checks it).
								accessibilityLabel={`${t`Pay`}, ${payLine}`}
								trailing="caret"
								onPress={() => open("pay", profile.minBase.amount?.toString() ?? "")}
							/>
							{backend.kind === "fake" ? (
								// The profile has no field for industries to avoid yet; the storyboard draws one.
								<ListRow title={t`Avoid`} secondary={t`Gambling, defence`} trailing="caret" />
							) : null}
							<ListRow
								title={t`Priorities`}
								secondary={profile.priorities}
								last
								trailing="caret"
								onPress={() => router.push("/career/knowledge/priorities")}
							/>
						</View>
						<SectionHeading title={t`Applying`} />
						<ListRow
							top
							last
							title={t`Default base resume`}
							secondary={
								documents.data?.find((doc) => doc.type === "resume" && doc.id === profile.defaultResumeId)?.name ??
								t`None`
							}
							trailing="caret"
							onPress={() => open("resume", "")}
						/>
						<SectionHeading title={t`Job discovery filters`} />
						<ListRow
							top
							title={t`Experience levels`}
							secondary={
								profile.experienceLevels.length > 0
									? levelOptions
											.filter(([key]) => profile.experienceLevels.includes(key))
											.map(([, label]) => label)
											.join(", ")
									: t`Any experience level`
							}
							trailing="caret"
							onPress={() => open("levels", "")}
						/>
						<ListRow
							title={t`Excluded keywords`}
							secondary={profile.excludedKeywords.join(", ")}
							trailing="caret"
							onPress={() => open("excluded", profile.excludedKeywords.join("\n"))}
						/>
						<ListRow
							title={t`Tracked ATS boards`}
							secondary={profile.trackedAtsBoards.map((board) => `${board.provider}:${board.slug}`).join(", ")}
							trailing="caret"
							last
							onPress={() =>
								open("boards", profile.trackedAtsBoards.map((board) => `${board.provider}:${board.slug}`).join("\n"))
							}
						/>
						<SectionHeading title={t`Discovery`} />
						<ListRow
							top
							title={t`Role discovery`}
							secondary={t`Matches openings from tracked boards and web search`}
							trailing="caret"
							onPress={() => router.push("/roles")}
						/>
						<ListRow
							title={t`Role alerts`}
							secondary={
								backend.kind === "fake"
									? t`07:00 Berlin · Work OpenAI · may charge`
									: t`Alerts you when new roles match your preferences`
							}
							trailing={<Switch value={!!discovery?.enabled} interactive={false} />}
							last
							onPress={() => router.push(`/career/schedules/${discovery?.id ?? "new"}`)}
						/>
					</>
				) : null}
			</ResourceState>
		</PushScreen>
	);
}

export function PrioritiesScreen() {
	const query = useCareerPreferences();
	return (
		<PushScreen title={t`Priorities`} subtitle={t`Put what matters most first.`}>
			<ResourceState pending={query.isPending} error={query.isError} retry={() => void query.refetch()}>
				{query.data ? <PrioritiesEditor initial={query.data.priorities} /> : null}
			</ResourceState>
		</PushScreen>
	);
}
type PrioritiesEditorProps = { initial: string };
function PrioritiesEditor({ initial }: PrioritiesEditorProps) {
	const [items, setItems] = useState(() => priorityItems(initial).map((text, index) => ({ id: String(index), text })));
	const [failed, setFailed] = useState(false);
	const actions = useDataActions();
	const ref = useRef<ReorderHandle>(null);
	const [selected, setSelected] = useState<string | null>(null);
	const reorder = (from: number, to: number) => {
		const next = movePriority(items, from, to);
		setItems(next);
		void actions
			.write("profile", "career.updateProfile", { priorities: next.map((item) => item.text).join(", then ") })
			.then(() => setFailed(false))
			.catch(() => setFailed(true));
	};
	return (
		<>
			{failed ? (
				<View style={{ padding: 24 }}>
					<Text variant="body" color="dangerText">{t`Couldn't save your preferences. Try again.`}</Text>
					<Button
						label={t`Retry`}
						onPress={() =>
							void actions
								.flush()
								.then(() => setFailed(false))
								.catch(() => setFailed(true))
						}
					/>
				</View>
			) : null}
			<ReorderList
				ref={ref}
				data={items}
				keyOf={(item) => item.id}
				label={(item) => item.text}
				itemHeight={64}
				onReorder={reorder}
				renderItem={(item, { handle }) => (
					<ListRow
						title={item.text}
						leading={handle(
							<View style={{ width: 24, height: 48, justifyContent: "center" }}>
								<Icon name="dots-six-vertical" />
							</View>,
						)}
						trailing={
							<IconButton icon="dots-three" label={t`Actions for ${item.text}`} onPress={() => setSelected(item.id)} />
						}
					/>
				)}
			/>
			{selected ? (
				<View style={{ padding: 24, gap: 20 }}>
					<Button
						label={t`Move up`}
						disabled={items.findIndex((item) => item.id === selected) === 0}
						onPress={() => ref.current?.moveBy(selected, -1)}
					/>
					<Button
						label={t`Move down`}
						disabled={items.findIndex((item) => item.id === selected) === items.length - 1}
						onPress={() => ref.current?.moveBy(selected, 1)}
					/>
				</View>
			) : null}
		</>
	);
}

export function PreferencesScreen() {
	const query = useCareerPreferences();
	const { edit } = useLocalSearchParams<{ edit?: string }>();
	return query.data ? (
		<PreferencesContent key={edit ?? "list"} />
	) : (
		<PushScreen title={t`Job search`}>
			<ResourceState pending={query.isPending} error={query.isError} retry={() => void query.refetch()}>
				{null}
			</ResourceState>
		</PushScreen>
	);
}
