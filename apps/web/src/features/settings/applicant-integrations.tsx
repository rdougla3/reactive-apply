import type { RouterOutput } from "@/libs/orpc/client";
import type { CareerProfileData } from "@reactive-resume/schema/career";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import { parseDiscoverySettings } from "@reactive-resume/schema/job-feed";
import { Button } from "@reactive-resume/ui/components/button";
import { Input } from "@reactive-resume/ui/components/input";
import { Switch } from "@reactive-resume/ui/components/switch";
import { toast } from "@reactive-resume/ui/components/toast";
import { SettingsSection, SettingsRow } from "./section";
import { CareerLoadError } from "@/features/career/load-state";
import { useCareerTime } from "@/features/career/shared";
import { getAccountId, getAccountGeneration } from "@/libs/auth/account-scope";
import { toastError } from "@/libs/error-message";
import { client, orpc } from "@/libs/orpc/client";

export function ApplicantIntegrations() {
	const { session } = useRouteContext({ from: "/dashboard" });
	const profile = useQuery(orpc.career.profile.queryOptions());
	const appProfile = useQuery(
		orpc.applicationProfile?.get?.queryOptions?.() ?? {
			queryKey: ["applicationProfile", "get"],
			queryFn: () => Promise.resolve(null),
			enabled: false,
		},
	);
	const hub = useQuery(orpc.linkHub.getMine.queryOptions({ input: {} }));
	return (
		<>
			<MailSettings />
			<SettingsSection
				id="link-hub"
				title={<Trans>Hosted Link Hub</Trans>}
				description={<Trans>Give each application its own portfolio link and see when recruiters visit.</Trans>}
			>
				{hub.isError ? (
					<CareerLoadError onRetry={() => void hub.refetch()} />
				) : hub.isPending || (hub.data === null && appProfile.isLoading) ? (
					<p>
						<Trans>Loading…</Trans>
					</p>
				) : (
					<LinkHubForm initial={hub.data} appProfile={appProfile.data ?? null} user={session?.user} />
				)}
			</SettingsSection>
			<SettingsSection title={<Trans>Job discovery filters</Trans>}>
				{profile.isError ? (
					<CareerLoadError onRetry={() => void profile.refetch()} />
				) : profile.isPending ? (
					<p>
						<Trans>Loading…</Trans>
					</p>
				) : (
					<DiscoverySettingsForm initial={profile.data} />
				)}
			</SettingsSection>
		</>
	);
}

type DiscoverySettingsFormProps = { initial: CareerProfileData };
function DiscoverySettingsForm({ initial }: DiscoverySettingsFormProps) {
	const [excluded, setExcluded] = useState(initial.excludedKeywords.join("\n"));
	const [boards, setBoards] = useState(initial.trackedAtsBoards.map((b) => `${b.provider}:${b.slug}`).join("\n"));
	const [levels, setLevels] = useState<string[]>(initial.experienceLevels);
	const cache = useQueryClient();
	const save = useMutation({
		...orpc.career.updateProfile.mutationOptions(),
		onSuccess: async () => {
			await Promise.all([
				cache.invalidateQueries({ queryKey: orpc.career.profile.key() }),
				cache.invalidateQueries({ queryKey: orpc.jobFeed.key() }),
			]);
			toast.add({ description: t`Discovery preferences saved` });
		},
		onError: (error) => toastError(error, t`Couldn't save discovery preferences. Try again.`),
	});
	const options: [string, string][] = [
		["internship", t`Internship`],
		["entry", t`Entry`],
		["mid", t`Mid-level`],
		["senior", t`Senior`],
		["staff", t`Staff`],
		["lead", t`Lead`],
		["executive", t`Executive`],
	];
	return (
		<form
			className="grid gap-4"
			onSubmit={(event) => {
				event.preventDefault();
				try {
					save.mutate(parseDiscoverySettings(excluded, levels, boards));
				} catch {
					toast.add({
						description: t`Check your filters. Use one greenhouse:company, lever:company, or ashby:company board per line.`,
					});
				}
			}}
		>
			<label className="grid gap-2 text-sm">
				<Trans>Excluded keywords, one per line</Trans>
				<textarea
					className="min-h-24 rounded-md border border-line bg-surface p-3"
					maxLength={6030}
					value={excluded}
					onChange={(e) => setExcluded(e.target.value)}
				/>
			</label>
			<fieldset>
				<legend className="mb-2 text-sm">
					<Trans>Experience levels</Trans>
				</legend>
				<div className="flex flex-wrap gap-3">
					{options.map(([value, label]) => (
						<label key={value} className="flex items-center gap-2 text-sm">
							<input
								type="checkbox"
								checked={levels.includes(value)}
								onChange={(e) => setLevels(e.target.checked ? [...levels, value] : levels.filter((v) => v !== value))}
							/>
							{label}
						</label>
					))}
				</div>
			</fieldset>
			<label className="grid gap-2 text-sm">
				<Trans>Tracked ATS boards, one provider:company per line</Trans>
				<textarea
					className="min-h-24 rounded-md border border-line bg-surface p-3"
					maxLength={3000}
					value={boards}
					onChange={(e) => setBoards(e.target.value)}
				/>
			</label>
			<p className="text-sm text-ink-3">
				<Trans>
					Roles, locations, remote preference, and minimum pay come from your career preferences. Unknown experience and
					compensation stay visible.
				</Trans>
			</p>
			<Button type="submit" className="justify-self-start" disabled={save.isPending}>
				<Trans>Save discovery filters</Trans>
			</Button>
		</form>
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

type LinkHubFormProps = {
	initial: RouterOutput["linkHub"]["getMine"];
	appProfile?: RouterOutput["applicationProfile"]["get"] | null | undefined;
	user?: { name?: string | null; username?: string | null } | null | undefined;
};
function LinkHubForm({ initial, appProfile, user }: LinkHubFormProps) {
	const id = useId();
	const profileName = [appProfile?.data.givenName, appProfile?.data.familyName].filter(Boolean).join(" ").trim();
	const profileLinks = appProfile?.data.links ?? [];
	const [handle, setHandle] = useState(
		() => initial?.handle || suggestHandle(user?.username) || suggestHandle(profileName || user?.name),
	);
	const [displayName, setDisplayName] = useState(() => initial?.displayName || profileName || user?.name?.trim() || "");
	const [headline, setHeadline] = useState(initial?.headline ?? "");
	const [enabled, setEnabled] = useState(initial?.enabled ?? false);
	const [headerMode, setHeaderMode] = useState<"consolidate" | "alongside">(initial?.headerMode ?? "alongside");
	const [items, setItems] = useState(() =>
		initial
			? initial.items.map(({ id, label, url, skillTags, icon }) => ({ id, label, url, skillTags, icon }))
			: profileLinks.slice(0, 25).map((link) => ({
					id: crypto.randomUUID(),
					label: link.label,
					url: link.url,
					skillTags: [] as string[],
					icon: null as string | null,
				})),
	);

	const unimportedLinks = profileLinks.filter(
		(candidate) => !items.some((existing) => existing.url.trim().toLowerCase() === candidate.url.trim().toLowerCase()),
	);
	const cache = useQueryClient();
	const save = useMutation({
		...orpc.linkHub.upsert.mutationOptions(),
		onSuccess: async () => {
			await cache.invalidateQueries({ queryKey: orpc.linkHub.key() });
			toast.add({ description: t`Link Hub saved` });
		},
		onError: (error) =>
			toastError(error, t`Couldn't save Link Hub. Check the handle and links, then try again.`, {
				allowServerMessage: true,
			}),
	});
	return (
		<form
			className="grid gap-4"
			onSubmit={(e) => {
				e.preventDefault();
				save.mutate({ handle, displayName, headline, enabled, headerMode, items });
			}}
		>
			<SettingsRow title={<Trans>Enable public Link Hub</Trans>}>
				<Switch checked={enabled} onCheckedChange={setEnabled} />
			</SettingsRow>
			<label htmlFor={`${id}-handle`} className="grid gap-2 text-sm">
				<Trans>Handle</Trans>
				<Input
					id={`${id}-handle`}
					required
					minLength={3}
					maxLength={30}
					value={handle}
					onChange={(e) => setHandle(e.target.value)}
				/>
			</label>
			<label htmlFor={`${id}-name`} className="grid gap-2 text-sm">
				<Trans>Display name</Trans>
				<Input
					id={`${id}-name`}
					required
					maxLength={120}
					value={displayName}
					onChange={(e) => setDisplayName(e.target.value)}
				/>
			</label>
			<label htmlFor={`${id}-headline`} className="grid gap-2 text-sm">
				<Trans>Headline</Trans>
				<Input id={`${id}-headline`} maxLength={240} value={headline} onChange={(e) => setHeadline(e.target.value)} />
			</label>
			<label className="grid gap-2 text-sm">
				<Trans>PDF header links</Trans>
				<select
					className="rounded-md border border-line bg-surface p-2"
					value={headerMode}
					onChange={(e) => setHeaderMode(e.target.value as "consolidate" | "alongside")}
				>
					<option value="alongside">
						<Trans>Alongside existing links</Trans>
					</option>
					<option value="consolidate">
						<Trans>Consolidate links</Trans>
					</option>
				</select>
			</label>
			{items.map((item, index) => (
				<div key={item.id} className="flex flex-wrap gap-2">
					<Input
						aria-label={t`Link label`}
						required
						maxLength={100}
						value={item.label}
						onChange={(e) => setItems(items.map((row, i) => (i === index ? { ...row, label: e.target.value } : row)))}
					/>
					<Input
						aria-label={t`Link URL`}
						required
						maxLength={2000}
						value={item.url}
						onChange={(e) => setItems(items.map((row, i) => (i === index ? { ...row, url: e.target.value } : row)))}
					/>
					<Button variant="ghost" onClick={() => setItems(items.filter((_, i) => i !== index))}>
						<Trans>Remove link</Trans>
					</Button>
				</div>
			))}
			<div className="flex flex-wrap items-center gap-2">
				<Button
					variant="secondary"
					disabled={items.length >= 25}
					onClick={() =>
						setItems([...items, { id: crypto.randomUUID(), label: "", url: "", skillTags: [], icon: null }])
					}
				>
					<Trans>Add link</Trans>
				</Button>
				{unimportedLinks.length > 0 && items.length < 25 && (
					<Button
						variant="secondary"
						onClick={() =>
							setItems([
								...items,
								...unimportedLinks.slice(0, 25 - items.length).map((link) => ({
									id: crypto.randomUUID(),
									label: link.label,
									url: link.url,
									skillTags: [] as string[],
									icon: null as string | null,
								})),
							])
						}
					>
						<Trans>Import links from Application profile</Trans>
					</Button>
				)}
			</div>
			<Button type="submit" className="justify-self-start" disabled={save.isPending}>
				<Trans>Save Link Hub</Trans>
			</Button>
			{initial?.publicUrl && (
				<a
					href={initial.publicUrl}
					target="_blank"
					rel="noopener noreferrer"
					className="text-sm text-accent-text hover:underline"
				>
					<Trans>Preview Link Hub</Trans>
				</a>
			)}
		</form>
	);
}

function MailSettings() {
	const { when } = useCareerTime();
	const id = useId();
	const connections = useQuery(orpc.mailSync.listConnections.queryOptions({ input: {} }));
	const status = useQuery(orpc.mailSync.integrationStatus.queryOptions({ input: {} }));
	const cache = useQueryClient();
	const [email, setEmail] = useState("");
	const [host, setHost] = useState("");
	const [username, setUsername] = useState("");
	const [password, setPassword] = useState("");
	const [port, setPort] = useState(993);
	const [lookbackDays, setLookbackDays] = useState<7 | 30 | 90>(7);
	const refresh = () => cache.invalidateQueries({ queryKey: orpc.mailSync.key() });
	const connect = useMutation({
		...orpc.mailSync.connectImap.mutationOptions(),
		onSuccess: async () => {
			setPassword("");
			await refresh();
		},
		onError: (error) => toastError(error, t`Couldn't connect this mailbox. Check the settings and try again.`),
	});
	const disconnect = useMutation({
		...orpc.mailSync.disconnect.mutationOptions(),
		onSuccess: refresh,
		onError: (error) => toastError(error, t`Couldn't disconnect this mailbox. Try again.`),
	});
	const gmail = useMutation({
		...orpc.mailSync.createGmailConnectUrl.mutationOptions(),
		onMutate: () => getAccountGeneration(),
		onSuccess: ({ url }, _input, generation) => {
			if (generation !== getAccountGeneration()) return;
			window.location.assign(url);
		},
		onError: (error) => toastError(error, t`Couldn't start Gmail connection. Try again.`),
	});
	const backfill = useMutation({
		...orpc.mailSync.requestBackfill.mutationOptions(),
		onSuccess: refresh,
		onError: (error) => toastError(error, t`Couldn't request mail history. Try again.`),
	});
	useEffect(() => {
		if (typeof window === "undefined") return;
		const url = new URL(window.location.href);
		const result = url.searchParams.get("gmail");
		if (!result) return;
		url.searchParams.delete("gmail");
		window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
		if (result === "connected") {
			void cache.invalidateQueries({ queryKey: orpc.mailSync.key() });
			toast.add({ description: t`Gmail connected` });
		} else if (result === "cancelled") {
			toast.add({ description: t`Gmail connection cancelled` });
		} else if (result === "error") {
			toast.add({
				type: "error",
				description: t`Couldn't finish connecting Gmail. Verify your Google account and try again.`,
			});
		}
	}, [cache]);
	return (
		<SettingsSection id="mail-sync" title={<Trans>Mail sync and push alerts</Trans>}>
			{connections.isError || status.isError ? (
				<CareerLoadError
					onRetry={() => {
						void connections.refetch();
						void status.refetch();
					}}
				/>
			) : (
				<>
					{connections.data?.map((connection) => {
						const mailboxLabel =
							connection.email === "unreadable-mailbox" || connection.email === "encrypted-mailbox"
								? t`your email account`
								: connection.email;
						return (
							<div
								key={connection.id}
								className="flex flex-col gap-2.5 border-b border-line py-3 text-sm sm:flex-row sm:items-center sm:justify-between sm:gap-3"
							>
								<span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
									{connection.provider} · {mailboxLabel} ·{" "}
									{connection.status === "active"
										? t`Connected`
										: connection.status === "reauth_required"
											? t`Reconnect required`
											: t`Paused`}
									{connection.lastSyncedAt && (
										<>
											{" "}
											· <Trans>Last synced {when(connection.lastSyncedAt)}</Trans>
										</>
									)}
									{connection.lastError && (
										<span className="mt-1 block text-danger-text">
											<Trans>Sync needs attention. Check mailbox credentials or reconnect.</Trans>
										</span>
									)}
								</span>
								<div className="flex shrink-0 flex-wrap items-center gap-2">
									<Button
										size="sm"
										variant="secondary"
										disabled={backfill.isPending}
										onClick={() => backfill.mutate({ connectionId: connection.id, days: 30 })}
									>
										<Trans>Import past 30 days</Trans>
									</Button>
									<Button
										size="sm"
										variant="ghost"
										disabled={disconnect.isPending}
										onClick={() => disconnect.mutate({ connectionId: connection.id })}
									>
										<Trans>Disconnect</Trans>
									</Button>
								</div>
							</div>
						);
					})}
					<div className="flex flex-wrap gap-3 py-3">
						<Button
							variant="secondary"
							disabled={!status.data?.gmailConnectAllowed || gmail.isPending}
							onClick={() => gmail.mutate({ lookbackDays })}
						>
							<Trans>Connect Gmail</Trans>
						</Button>
						<label className="flex items-center gap-2 text-sm">
							<Trans>Initial history</Trans>
							<select value={lookbackDays} onChange={(e) => setLookbackDays(Number(e.target.value) as 7 | 30 | 90)}>
								<option value="7">
									<Trans>7 days</Trans>
								</option>
								<option value="30">
									<Trans>30 days</Trans>
								</option>
								<option value="90">
									<Trans>90 days</Trans>
								</option>
							</select>
						</label>
					</div>
					{status.data && !status.data.gmailConnectAllowed && (
						<p className="text-sm text-ink-3">
							<Trans>Gmail connection is unavailable for this account. Use IMAP or contact the administrator.</Trans>
						</p>
					)}
					<details className="py-3">
						<summary className="cursor-pointer text-sm font-medium">
							<Trans>Connect an IMAP mailbox</Trans>
						</summary>
						<form
							className="mt-4 grid gap-3"
							onSubmit={(e) => {
								e.preventDefault();
								connect.mutate({ email, host, port, username, password, tls: true, lookbackDays });
							}}
						>
							<label htmlFor={`${id}-email`} className="grid gap-1 text-sm">
								<Trans>Email address</Trans>
								<Input
									id={`${id}-email`}
									type="email"
									required
									value={email}
									onChange={(e) => setEmail(e.target.value)}
								/>
							</label>
							<label htmlFor={`${id}-host`} className="grid gap-1 text-sm">
								<Trans>IMAP server</Trans>
								<Input id={`${id}-host`} required value={host} onChange={(e) => setHost(e.target.value)} />
							</label>
							<label htmlFor={`${id}-port`} className="grid gap-1 text-sm">
								<Trans>Port</Trans>
								<Input
									id={`${id}-port`}
									type="number"
									min={1}
									max={65535}
									required
									value={port}
									onChange={(e) => setPort(Number(e.target.value))}
								/>
							</label>
							<label htmlFor={`${id}-username`} className="grid gap-1 text-sm">
								<Trans>Username</Trans>
								<Input
									id={`${id}-username`}
									required
									autoComplete="username"
									value={username}
									onChange={(e) => setUsername(e.target.value)}
								/>
							</label>
							<label htmlFor={`${id}-password`} className="grid gap-1 text-sm">
								<Trans>App password</Trans>
								<Input
									id={`${id}-password`}
									type="password"
									required
									autoComplete="new-password"
									value={password}
									onChange={(e) => setPassword(e.target.value)}
								/>
							</label>
							<Button
								type="submit"
								className="justify-self-start"
								disabled={!status.data?.imapAllowed || connect.isPending}
							>
								<Trans>Connect IMAP</Trans>
							</Button>
						</form>
					</details>
				</>
			)}
			<BrowserPushSetting />
		</SettingsSection>
	);
}

function BrowserPushSetting() {
	const [enabled, setEnabled] = useState(false);
	const [busy, setBusy] = useState(false);
	const supported = typeof navigator !== "undefined" && "serviceWorker" in navigator && "PushManager" in window;
	useEffect(() => {
		if (supported)
			void navigator.serviceWorker
				.getRegistration("/push-sw.js")
				.then((r) => r?.pushManager.getSubscription())
				.then(async (s) =>
					setEnabled(s ? (await client.mailSync.pushStatus({ endpoint: s.endpoint })).registered : false),
				)
				.catch(() => setEnabled(false));
	}, [supported]);
	const toggle = async (value: boolean) => {
		const accountId = getAccountId();
		if (!accountId) return;
		const generation = getAccountGeneration();
		const options = { context: { accountId } };
		setBusy(true);
		try {
			const registration = await navigator.serviceWorker.register("/push-sw.js");
			let subscription = await registration.pushManager.getSubscription();
			if (value) {
				const { publicKey } = await client.mailSync.vapidPublicKey({}, options);
				if (!publicKey) throw new Error("Push unavailable");
				if ((await Notification.requestPermission()) !== "granted") throw new Error("Permission denied");
				const base64 = publicKey.replaceAll("-", "+").replaceAll("_", "/");
				const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
				subscription ??= await registration.pushManager.subscribe({
					userVisibleOnly: true,
					applicationServerKey: bytes,
				});
				const json = subscription.toJSON();
				await client.mailSync.registerPush(
					{
						endpoint: subscription.endpoint,
						p256dh: json.keys?.p256dh ?? "",
						auth: json.keys?.auth ?? "",
					},
					options,
				);
			} else if (subscription) {
				await client.mailSync.unregisterPush({ endpoint: subscription.endpoint }, options);
				if (generation !== getAccountGeneration()) return;
				await subscription.unsubscribe();
			}
			if (generation === getAccountGeneration()) setEnabled(value);
		} catch {
			toast.add({ description: t`Couldn't change push alerts. Check browser permissions and try again.` });
		} finally {
			setBusy(false);
		}
	};
	return (
		<SettingsRow
			title={<Trans>Browser push alerts</Trans>}
			description={
				supported ? (
					<Trans>Recruiter inquiries on this browser.</Trans>
				) : (
					<Trans>Push alerts are unavailable in this browser.</Trans>
				)
			}
		>
			<Switch
				aria-label={t`Browser push alerts`}
				checked={enabled}
				disabled={!supported || busy}
				onCheckedChange={(v) => void toggle(v)}
			/>
		</SettingsRow>
	);
}
