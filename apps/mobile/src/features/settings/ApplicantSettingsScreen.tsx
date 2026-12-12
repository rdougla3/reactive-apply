import type { RouterOutput } from "@/api/client";
import type { CareerProfileData } from "@reactive-resume/schema/career";
import { t } from "@lingui/core/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Linking, View } from "react-native";
import { parseDiscoverySettings } from "@reactive-resume/schema/job-feed";
import { client } from "@/api/client";
import { getAccountScope, useSession } from "@/auth/session";
import { useAccount, useProfile } from "@/data";
import { Button, Chip, ListRow, PushScreen, SectionHeading, Switch, Text, TextField, showToast } from "@/ui";

export function ApplicantSettingsScreen() {
	const scope = getAccountScope();
	const cache = useQueryClient();
	const session = useSession();
	const appProfile = useProfile();
	const profile = useQuery({
		queryKey: ["applicant-profile", scope],
		queryFn: () => client.career.profile(undefined, { context: { scope: scope ?? undefined } }),
		enabled: Boolean(scope),
	});
	const hub = useQuery({
		queryKey: ["applicant-hub", scope],
		queryFn: () => client.linkHub.getMine({}, { context: { scope: scope ?? undefined } }),
		enabled: Boolean(scope),
	});
	const connections = useQuery({
		queryKey: ["applicant-mail", scope],
		queryFn: () => client.mailSync.listConnections({}, { context: { scope: scope ?? undefined } }),
		enabled: Boolean(scope),
	});
	const status = useQuery({
		queryKey: ["applicant-status", scope],
		queryFn: () => client.mailSync.integrationStatus({}, { context: { scope: scope ?? undefined } }),
		enabled: Boolean(scope),
	});
	const [email, setEmail] = useState("");
	const [host, setHost] = useState("");
	const [username, setUsername] = useState("");
	const [password, setPassword] = useState("");
	const [port, setPort] = useState("993");
	const [lookbackDays, setLookbackDays] = useState<7 | 30 | 90>(7);
	const [showImap, setShowImap] = useState(false);
	const refresh = async () => {
		await cache.invalidateQueries();
	};
	const failure = () => showToast({ message: t`Couldn't save your changes. Check the settings and try again.` });
	const disconnect = useMutation({
		mutationFn: (connectionId: string) =>
			client.mailSync.disconnect({ connectionId }, { context: { scope: scope ?? undefined } }),
		onSuccess: refresh,
		onError: failure,
	});
	const backfill = useMutation({
		mutationFn: (connectionId: string) =>
			client.mailSync.requestBackfill({ connectionId, days: 30 }, { context: { scope: scope ?? undefined } }),
		onSuccess: refresh,
		onError: failure,
	});
	const imap = useMutation({
		mutationFn: () =>
			client.mailSync.connectImap(
				{ email, host, username, password, port: Number(port), tls: true, lookbackDays },
				{ context: { scope: scope ?? undefined } },
			),
		onSuccess: async () => {
			setPassword("");
			await refresh();
		},
		onError: failure,
	});
	const error = profile.isError || hub.isError || connections.isError || status.isError;
	return (
		<PushScreen title={t`Applicant integrations`}>
			{error && (
				<View style={{ padding: 24, gap: 8 }}>
					<Text>{t`Couldn't load integrations. Try again.`}</Text>
					<Button label={t`Retry`} onPress={() => void refresh()} />
				</View>
			)}
			<View style={{ paddingHorizontal: 24 }}>
				<Button label={t`Refresh integrations`} onPress={() => void refresh()} />
			</View>
			<SectionHeading title={t`Mail sync and push alerts`} first />
			{connections.data?.map((connection) => {
				const mailboxLabel =
					connection.email === "unreadable-mailbox" || connection.email === "encrypted-mailbox"
						? t`your email account`
						: connection.email;
				return (
					<View key={connection.id} style={{ padding: 24, gap: 8 }}>
						<Text variant="rowTitle">{mailboxLabel}</Text>
						<Text>
							{connection.provider} ·{" "}
							{connection.status === "active"
								? t`Connected`
								: connection.status === "reauth_required"
									? t`Reconnect required`
									: t`Paused`}
						</Text>
						{connection.lastSyncedAt && (
							<Text>{t`Last synced ${new Date(connection.lastSyncedAt).toLocaleString()}`}</Text>
						)}
						<Button
							label={t`Import past 30 days`}
							onPress={() => backfill.mutate(connection.id)}
							disabled={backfill.isPending}
						/>
						<Button
							label={t`Disconnect`}
							onPress={() => disconnect.mutate(connection.id)}
							disabled={disconnect.isPending}
						/>
					</View>
				);
			})}
			<View style={{ padding: 24, gap: 12 }}>
				<Button
					label={t`Connect Gmail`}
					disabled={!status.data?.gmailConnectAllowed}
					onPress={() => void Linking.openURL(`${session.server}/dashboard/settings/preferences#mail-sync`)}
				/>
				{status.data && !status.data.gmailConnectAllowed && (
					<Text>{t`Gmail connection is unavailable for this account. Use IMAP or contact the administrator.`}</Text>
				)}
				<Text>{t`Connect Gmail in your browser while signed in to the same account.`}</Text>
				<Text>{t`Initial history`}</Text>
				<View style={{ flexDirection: "row", gap: 8 }}>
					{([7, 30, 90] as const).map((days) => (
						<Chip key={days} label={t`${days} days`} on={lookbackDays === days} onPress={() => setLookbackDays(days)} />
					))}
				</View>
				<Button label={t`Connect an IMAP mailbox`} onPress={() => setShowImap(!showImap)} />
				{showImap && (
					<>
						<TextField
							label={t`Email address`}
							value={email}
							onChangeText={setEmail}
							keyboardType="email-address"
							autoCapitalize="none"
						/>
						<TextField label={t`IMAP server`} value={host} onChangeText={setHost} autoCapitalize="none" />
						<TextField label={t`Port`} value={port} onChangeText={setPort} keyboardType="number-pad" />
						<TextField label={t`Username`} value={username} onChangeText={setUsername} autoCapitalize="none" />
						<TextField label={t`App password`} value={password} onChangeText={setPassword} secureTextEntry />
						<Button
							label={t`Connect IMAP`}
							tone="primary"
							disabled={!status.data?.imapAllowed || imap.isPending || !email || !host || !username || !password}
							onPress={() => imap.mutate()}
						/>
					</>
				)}
				<Button
					label={t`Browser push alerts`}
					onPress={() => void Linking.openURL(`${session.server}/dashboard/settings/preferences`)}
				/>
				<Text>{t`Manage browser push alerts in the browser where you want to receive them.`}</Text>
			</View>
			{hub.data !== undefined && !(hub.data === null && appProfile.isLoading) && (
				<NativeLinkHub initial={hub.data} appProfile={appProfile.data ?? null} />
			)}
			{profile.data && <NativeDiscovery initial={profile.data} />}
		</PushScreen>
	);
}

type NativeDiscoveryProps = { initial: CareerProfileData };
function NativeDiscovery({ initial }: NativeDiscoveryProps) {
	const scope = getAccountScope();
	const cache = useQueryClient();
	const [excluded, setExcluded] = useState(initial.excludedKeywords.join("\n"));
	const [boards, setBoards] = useState(initial.trackedAtsBoards.map((b) => `${b.provider}:${b.slug}`).join("\n"));
	const [levels, setLevels] = useState<string[]>(initial.experienceLevels);
	const save = useMutation({
		mutationFn: () =>
			client.career.updateProfile(parseDiscoverySettings(excluded, levels, boards), {
				context: { scope: scope ?? undefined },
			}),
		onSuccess: async () => {
			await cache.invalidateQueries();
			showToast({ message: t`Discovery preferences saved` });
		},
		onError: () =>
			showToast({
				message: t`Check your filters. Use one greenhouse:company, lever:company, or ashby:company board per line.`,
			}),
	});
	const options = [
		["internship", t`Internship`],
		["entry", t`Entry`],
		["mid", t`Mid-level`],
		["senior", t`Senior`],
		["staff", t`Staff`],
		["lead", t`Lead`],
		["executive", t`Executive`],
	] as const;
	return (
		<>
			<SectionHeading title={t`Job discovery filters`} />
			<View style={{ padding: 24, gap: 12 }}>
				<TextField
					label={t`Excluded keywords, one per line`}
					multiline
					value={excluded}
					maxLength={6030}
					onChangeText={setExcluded}
				/>
				<Text>{t`Experience levels`}</Text>
				<View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
					{options.map(([level, label]) => (
						<Chip
							key={level}
							label={label}
							on={levels.includes(level)}
							onPress={() => setLevels(levels.includes(level) ? levels.filter((v) => v !== level) : [...levels, level])}
						/>
					))}
				</View>
				<TextField
					label={t`Tracked ATS boards, one provider:company per line`}
					multiline
					value={boards}
					maxLength={3000}
					onChangeText={setBoards}
				/>
				<Text>{t`Roles, locations, remote preference, and minimum pay come from your career preferences. Unknown experience and compensation stay visible.`}</Text>
				<Button
					label={t`Save discovery filters`}
					tone="primary"
					disabled={save.isPending}
					onPress={() => save.mutate()}
				/>
			</View>
		</>
	);
}

function suggestHandle(raw?: string | null): string {
	if (!raw) return "";
	const cleaned = raw
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 30)
		.replace(/-+$/, "");
	return cleaned.length >= 3 ? cleaned : "";
}

type NativeLinkHubProps = {
	initial: RouterOutput["linkHub"]["getMine"];
	appProfile: ReturnType<typeof useProfile>["data"];
};
function NativeLinkHub({ initial, appProfile }: NativeLinkHubProps) {
	const scope = getAccountScope();
	const account = useAccount();
	const cache = useQueryClient();
	const profileData = appProfile?.data;
	const profileName = [profileData?.givenName, profileData?.familyName].filter(Boolean).join(" ").trim();
	const profileLinks = profileData?.links ?? [];
	const [handle, setHandle] = useState(
		() => initial?.handle || suggestHandle(account.data?.username) || suggestHandle(profileName || account.data?.name),
	);
	const [name, setName] = useState(() => initial?.displayName || profileName || account.data?.name?.trim() || "");
	const [headline, setHeadline] = useState(initial?.headline ?? "");
	const [enabled, setEnabled] = useState(initial?.enabled ?? false);
	const [mode, setMode] = useState<"alongside" | "consolidate">(initial?.headerMode ?? "alongside");
	const [items, setItems] = useState(() =>
		initial
			? initial.items.map(({ id, label, url, skillTags, icon }) => ({ id, label, url, skillTags, icon }))
			: profileLinks.slice(0, 25).map((link, index) => ({
					id: `${Date.now()}-${index}`,
					label: link.label,
					url: link.url,
					skillTags: [] as string[],
					icon: null as string | null,
				})),
	);
	const unimportedLinks = profileLinks.filter(
		(candidate) => !items.some((existing) => existing.url.trim().toLowerCase() === candidate.url.trim().toLowerCase()),
	);
	const save = useMutation({
		mutationFn: () =>
			client.linkHub.upsert(
				{ handle, displayName: name, headline, enabled, headerMode: mode, items },
				{ context: { scope: scope ?? undefined } },
			),
		onSuccess: async () => {
			await cache.invalidateQueries();
			showToast({ message: t`Link Hub saved` });
		},
		onError: () => showToast({ message: t`Couldn't save Link Hub. Check the handle and links, then try again.` }),
	});
	return (
		<>
			<SectionHeading title={t`Hosted Link Hub`} />
			<View style={{ padding: 24, gap: 12 }}>
				<ListRow title={t`Enable public Link Hub`} trailing={<Switch value={enabled} onValueChange={setEnabled} />} />
				<TextField label={t`Handle`} value={handle} onChangeText={setHandle} maxLength={30} autoCapitalize="none" />
				<TextField label={t`Display name`} value={name} onChangeText={setName} maxLength={120} />
				<TextField label={t`Headline`} value={headline} onChangeText={setHeadline} maxLength={240} />
				<Chip label={t`Alongside existing links`} on={mode === "alongside"} onPress={() => setMode("alongside")} />
				<Chip label={t`Consolidate links`} on={mode === "consolidate"} onPress={() => setMode("consolidate")} />
				{items.map((item, index) => (
					<View key={index} style={{ gap: 8 }}>
						<TextField
							label={t`Link label`}
							value={item.label}
							maxLength={100}
							onChangeText={(label) => setItems(items.map((row, i) => (i === index ? { ...row, label } : row)))}
						/>
						<TextField
							label={t`Link URL`}
							value={item.url}
							maxLength={2000}
							autoCapitalize="none"
							onChangeText={(url) => setItems(items.map((row, i) => (i === index ? { ...row, url } : row)))}
						/>
						<Button label={t`Remove link`} tone="ghost" onPress={() => setItems(items.filter((_, i) => i !== index))} />
					</View>
				))}
				<Button
					label={t`Add link`}
					disabled={items.length >= 25}
					onPress={() =>
						setItems([...items, { id: String(Date.now()), label: "", url: "", skillTags: [], icon: null }])
					}
				/>
				{unimportedLinks.length > 0 && items.length < 25 && (
					<Button
						label={t`Import links from Application profile`}
						onPress={() =>
							setItems([
								...items,
								...unimportedLinks.slice(0, 25 - items.length).map((link, index) => ({
									id: `${Date.now()}-${index}`,
									label: link.label,
									url: link.url,
									skillTags: [] as string[],
									icon: null as string | null,
								})),
							])
						}
					/>
				)}
				<Button label={t`Save Link Hub`} tone="primary" disabled={save.isPending} onPress={() => save.mutate()} />
				{initial?.publicUrl && (
					<Button label={t`Preview Link Hub`} onPress={() => void Linking.openURL(initial.publicUrl)} />
				)}
			</View>
		</>
	);
}
