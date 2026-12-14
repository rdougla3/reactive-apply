import type { RouterOutput } from "@/api/client";
import { t } from "@lingui/core/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { Linking, View } from "react-native";
import { client } from "@/api/client";
import { getAccountScope } from "@/auth/session";
import { useAccount, useProfile } from "@/data";
import { Button, Chip, ListRow, PushScreen, SectionHeading, Switch, Text, TextField, showToast } from "@/ui";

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

export function LinkHubSettingsScreen() {
	const scope = getAccountScope();
	const cache = useQueryClient();
	const appProfile = useProfile();

	const provider = useQuery({
		queryKey: ["applicant-hub-provider", scope],
		queryFn: () => client.linkHub.getCustomProvider({}, { context: { scope: scope ?? undefined } }),
		enabled: Boolean(scope),
	});
	const hub = useQuery({
		queryKey: ["applicant-hub", scope],
		queryFn: () => client.linkHub.getMine({}, { context: { scope: scope ?? undefined } }),
		enabled: Boolean(scope),
	});

	const refresh = async () => {
		await cache.invalidateQueries();
	};

	const error = provider.isError || hub.isError;
	return (
		<PushScreen title={t`Link Hub`}>
			{error && (
				<View style={{ padding: 24, gap: 8 }}>
					<Text>{t`Couldn't load Link Hub settings. Try again.`}</Text>
					<Button label={t`Retry`} onPress={() => void refresh()} />
				</View>
			)}
			{hub.data !== undefined && !(hub.data === null && appProfile.isLoading) && (
				<NativeLinkHub initial={hub.data} appProfile={appProfile.data ?? null} />
			)}
			{provider.data && <NativeCustomPassMinter initial={provider.data} />}
		</PushScreen>
	);
}

type NativeCustomPassMinterProps = {
	initial: RouterOutput["linkHub"]["getCustomProvider"];
};

function NativeCustomPassMinter({ initial }: NativeCustomPassMinterProps) {
	const scope = getAccountScope();
	const cache = useQueryClient();
	const [enabled, setEnabled] = useState(initial.enabled);
	const [mintEndpoint, setMintEndpoint] = useState(initial.mintEndpoint);
	const [apiKey, setApiKey] = useState("");
	const [linkLabel, setLinkLabel] = useState(initial.linkLabel);
	const [headerMode, setHeaderMode] = useState<"alongside" | "consolidate">(initial.headerMode);

	const save = useMutation({
		mutationFn: () =>
			client.linkHub.upsertCustomProvider(
				{
					enabled,
					mintEndpoint,
					...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
					linkLabel,
					headerMode,
				},
				{ context: { scope: scope ?? undefined } },
			),
		onSuccess: async () => {
			setApiKey("");
			await cache.invalidateQueries();
			showToast({ message: t`Pass minter saved` });
		},
		onError: () =>
			showToast({ message: t`Couldn't save pass minter. Check the endpoint URL and API key, then try again.` }),
	});

	const testConnection = useMutation({
		mutationFn: () =>
			client.linkHub.testCustomProvider(
				{
					...(mintEndpoint.trim() ? { mintEndpoint: mintEndpoint.trim() } : {}),
					...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
				},
				{ context: { scope: scope ?? undefined } },
			),
		onSuccess: async (result) => {
			await cache.invalidateQueries();
			showToast({ message: t`Connection verified (${result.sampleUrl})` });
		},
		onError: () =>
			showToast({ message: t`Couldn't verify the minting endpoint. Check the URL and API key, then try again.` }),
	});

	const remove = useMutation({
		mutationFn: () => client.linkHub.deleteCustomProvider({}, { context: { scope: scope ?? undefined } }),
		onSuccess: async (next) => {
			setEnabled(next.enabled);
			setMintEndpoint(next.mintEndpoint);
			setLinkLabel(next.linkLabel);
			setApiKey("");
			await cache.invalidateQueries();
			showToast({ message: t`Pass minter removed` });
		},
		onError: () => showToast({ message: t`Couldn't remove pass minter. Try again.` }),
	});

	const specUrl = initial.callbackUrl.replace(/\/api\/openapi\/link-hub\/events$/, "/openapi.json");

	const copyCallbackUrl = async () => {
		try {
			await Clipboard.setStringAsync(initial.callbackUrl);
			showToast({ message: t`Copied to clipboard` });
		} catch {
			showToast({ message: t`Couldn't copy to the clipboard. Try again.` });
		}
	};

	return (
		<>
			<SectionHeading title={t`Custom pass minter`} />
			<View style={{ padding: 24, gap: 12 }}>
				<ListRow
					title={t`Enable custom pass minter`}
					trailing={<Switch value={enabled} onValueChange={setEnabled} />}
				/>
				{!initial.encryptionConfigured && (
					<Text>{t`Set ENCRYPTION_SECRET on the server before saving external API keys.`}</Text>
				)}
				<TextField
					label={t`Minting API endpoint`}
					value={mintEndpoint}
					onChangeText={setMintEndpoint}
					maxLength={2000}
					autoCapitalize="none"
					keyboardType="url"
				/>
				<TextField
					label={t`API key`}
					value={apiKey}
					onChangeText={setApiKey}
					maxLength={512}
					autoCapitalize="none"
					secureTextEntry
				/>
				{initial.apiKeyPreview && (
					<Text>{t`Saved key: ${initial.apiKeyPreview}. Leave blank to keep the existing key.`}</Text>
				)}
				<View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
					<Chip
						label={t`Alongside existing links`}
						on={headerMode === "alongside"}
						onPress={() => setHeaderMode("alongside")}
					/>
					<Chip
						label={t`Consolidate links`}
						on={headerMode === "consolidate"}
						onPress={() => setHeaderMode("consolidate")}
					/>
				</View>
				<TextField
					label={t`Header link label`}
					value={linkLabel}
					onChangeText={setLinkLabel}
					maxLength={100}
					placeholder={t`Portfolio`}
				/>
				<Text>{t`The label prints in place of the address. Empty prints the address.`}</Text>
				<Button
					label={t`Save pass minter`}
					tone="primary"
					disabled={save.isPending || !initial.encryptionConfigured || !mintEndpoint.trim()}
					onPress={() => save.mutate()}
				/>
				<Button
					label={t`Test connection`}
					disabled={testConnection.isPending || (!mintEndpoint.trim() && !initial.mintEndpoint)}
					onPress={() => testConnection.mutate()}
				/>
				{initial.hasApiKey && (
					<Button label={t`Remove`} tone="ghost" disabled={remove.isPending} onPress={() => remove.mutate()} />
				)}
				<Text variant="rowTitle">{t`OpenAPI callback on open and click`}</Text>
				<Text>{initial.callbackUrl}</Text>
				<Button label={t`Copy URL`} onPress={() => void copyCallbackUrl()} />
				<Button label={t`OpenAPI spec (/openapi.json)`} onPress={() => void Linking.openURL(specUrl)} />
			</View>
		</>
	);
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
	const [linkLabel, setLinkLabel] = useState(initial?.linkLabel ?? "");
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
				{ handle, displayName: name, headline, linkLabel, enabled, headerMode: mode, items },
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
			<SectionHeading title={t`Hosted Link Hub`} first />
			<View style={{ padding: 24, gap: 12 }}>
				<ListRow title={t`Enable public Link Hub`} trailing={<Switch value={enabled} onValueChange={setEnabled} />} />
				<TextField label={t`Handle`} value={handle} onChangeText={setHandle} maxLength={30} autoCapitalize="none" />
				<TextField label={t`Display name`} value={name} onChangeText={setName} maxLength={120} />
				<TextField label={t`Headline`} value={headline} onChangeText={setHeadline} maxLength={240} />
				<Chip label={t`Alongside existing links`} on={mode === "alongside"} onPress={() => setMode("alongside")} />
				<Chip label={t`Consolidate links`} on={mode === "consolidate"} onPress={() => setMode("consolidate")} />
				<TextField
					label={t`Header link label`}
					value={linkLabel}
					onChangeText={setLinkLabel}
					maxLength={100}
					placeholder={t`Portfolio`}
				/>
				<Text>{t`The label prints in place of the address. Empty prints the address.`}</Text>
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
