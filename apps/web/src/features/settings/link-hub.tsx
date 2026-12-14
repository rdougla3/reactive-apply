import type { RouterOutput } from "@/libs/orpc/client";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useRouteContext } from "@tanstack/react-router";
import { useId, useState } from "react";
import { Button } from "@reactive-resume/ui/components/button";
import { Icon } from "@reactive-resume/ui/components/icon";
import { Input } from "@reactive-resume/ui/components/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@reactive-resume/ui/components/input-group";
import { Switch } from "@reactive-resume/ui/components/switch";
import { toast } from "@reactive-resume/ui/components/toast";
import { SettingsRow, SettingsSection } from "./section";
import { CareerLoadError } from "@/features/career/load-state";
import { toastError } from "@/libs/error-message";
import { orpc } from "@/libs/orpc/client";

export function LinkHubSettings() {
	const { session } = useRouteContext({ from: "/dashboard" });
	const appProfile = useQuery(
		orpc.applicationProfile?.get?.queryOptions?.() ?? {
			queryKey: ["applicationProfile", "get"],
			queryFn: () => Promise.resolve(null),
			enabled: false,
		},
	);
	const hub = useQuery(orpc.linkHub.getMine.queryOptions({ input: {} }));
	const provider = useQuery(
		orpc.linkHub.getCustomProvider?.queryOptions?.({ input: {} }) ?? {
			queryKey: ["linkHub", "customProvider"],
			queryFn: () =>
				Promise.resolve({
					enabled: false,
					mintEndpoint: "",
					hasApiKey: false,
					apiKeyPreview: null,
					linkLabel: "",
					headerMode: "alongside" as const,
					lastTestedAt: null,
					lastTestStatus: null,
					callbackUrl: "/api/openapi/link-hub/events",
					encryptionConfigured: true,
				}),
		},
	);

	return (
		<>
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

			<SettingsSection
				id="custom-pass-minter"
				title={<Trans>Custom pass minter</Trans>}
				description={
					<Trans>
						Mint per-application recruiter passes on your own endpoint and receive open and click callbacks over
						OpenAPI.
					</Trans>
				}
			>
				{provider.isError ? (
					<CareerLoadError onRetry={() => void provider.refetch()} />
				) : provider.isPending ? (
					<p>
						<Trans>Loading…</Trans>
					</p>
				) : (
					<CustomPassMinterForm initial={provider.data} />
				)}
			</SettingsSection>
		</>
	);
}

type CustomPassMinterFormProps = {
	initial: RouterOutput["linkHub"]["getCustomProvider"];
};

function CustomPassMinterForm({ initial }: CustomPassMinterFormProps) {
	const id = useId();
	const cache = useQueryClient();
	const [enabled, setEnabled] = useState(initial.enabled);
	const [mintEndpoint, setMintEndpoint] = useState(initial.mintEndpoint);
	const [apiKey, setApiKey] = useState("");
	const [showApiKey, setShowApiKey] = useState(false);
	const [linkLabel, setLinkLabel] = useState(initial.linkLabel);
	const [headerMode, setHeaderMode] = useState<"consolidate" | "alongside">(initial.headerMode);

	const save = useMutation({
		...orpc.linkHub.upsertCustomProvider.mutationOptions(),
		onSuccess: async () => {
			setApiKey("");
			await cache.invalidateQueries({ queryKey: orpc.linkHub.key() });
			toast.add({ description: t`Pass minter saved` });
		},
		onError: (error) =>
			toastError(error, t`Couldn't save pass minter. Check the endpoint URL and API key, then try again.`, {
				allowServerMessage: true,
			}),
	});

	const testConnection = useMutation({
		...orpc.linkHub.testCustomProvider.mutationOptions(),
		onSuccess: async (result) => {
			await cache.invalidateQueries({ queryKey: orpc.linkHub.key() });
			toast.add({ description: t`Connection verified (${result.sampleUrl})` });
		},
		onError: (error) =>
			toastError(error, t`Couldn't verify the minting endpoint. Check the URL and API key, then try again.`, {
				allowServerMessage: true,
			}),
	});

	const remove = useMutation({
		...orpc.linkHub.deleteCustomProvider.mutationOptions(),
		onSuccess: async (next) => {
			setEnabled(next.enabled);
			setMintEndpoint(next.mintEndpoint);
			setLinkLabel(next.linkLabel);
			setApiKey("");
			await cache.invalidateQueries({ queryKey: orpc.linkHub.key() });
			toast.add({ description: t`Pass minter removed` });
		},
		onError: (error) => toastError(error, t`Couldn't remove pass minter. Try again.`),
	});

	const copyText = async (value: string) => {
		try {
			await navigator.clipboard.writeText(value);
			toast.add({ description: t`Copied to clipboard` });
		} catch {
			toast.add({ type: "error", description: t`Couldn't copy to the clipboard. Try again.` });
		}
	};

	const specUrl = initial.callbackUrl.replace(/\/api\/openapi\/link-hub\/events$/, "/openapi.json");
	const callbackExample = JSON.stringify(
		{
			token: "k7m4p9x2",
			eventType: "open",
			label: "Research Verifier Agent",
		},
		null,
		2,
	);

	return (
		<div className="grid gap-5">
			<form
				aria-label={t`Custom pass minter`}
				className="grid gap-4"
				onSubmit={(event) => {
					event.preventDefault();
					save.mutate({
						enabled,
						mintEndpoint,
						...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
						linkLabel,
						headerMode,
					});
				}}
			>
				<SettingsRow
					title={
						<label htmlFor={`${id}-enabled`} className="block">
							<Trans>Enable custom pass minter</Trans>
						</label>
					}
					description={
						<Trans>
							When active, new application links and PDF exports mint passes from this endpoint instead of Hosted Link
							Hub.
						</Trans>
					}
				>
					<Switch id={`${id}-enabled`} checked={enabled} onCheckedChange={setEnabled} />
				</SettingsRow>

				{!initial.encryptionConfigured && (
					<p role="alert" className="text-sm text-danger">
						<Trans>Set ENCRYPTION_SECRET on the server before saving external API keys.</Trans>
					</p>
				)}

				<label htmlFor={`${id}-endpoint`} className="grid gap-2 text-sm">
					<Trans>Minting API endpoint</Trans>
					<Input
						id={`${id}-endpoint`}
						name="mintEndpoint"
						type="url"
						required
						maxLength={2000}
						autoCorrect="off"
						autoCapitalize="none"
						spellCheck={false}
						placeholder="https://portfolio.example.com/api/passes/mint"
						value={mintEndpoint}
						onChange={(event) => setMintEndpoint(event.target.value)}
					/>
				</label>

				<div className="grid gap-2 text-sm">
					<div className="flex items-center justify-between gap-2">
						<label htmlFor={`${id}-api-key`}>
							<Trans>API key</Trans>
						</label>
						<button
							type="button"
							aria-pressed={showApiKey}
							className="text-xs font-medium text-accent-text hover:underline"
							onClick={() => setShowApiKey((current) => !current)}
						>
							{showApiKey ? <Trans>Hide key</Trans> : <Trans>Show key</Trans>}
						</button>
					</div>
					<Input
						id={`${id}-api-key`}
						name="apiKey"
						type={showApiKey ? "text" : "password"}
						required={!initial.hasApiKey}
						maxLength={512}
						autoComplete="off"
						autoCorrect="off"
						autoCapitalize="none"
						spellCheck={false}
						aria-describedby={initial.apiKeyPreview ? `${id}-key-hint` : undefined}
						value={apiKey}
						onChange={(event) => setApiKey(event.target.value)}
					/>
					{initial.apiKeyPreview && (
						<p id={`${id}-key-hint`} className="text-xs text-ink-3">
							<Trans>Saved key: {initial.apiKeyPreview}. Leave blank to keep the existing key.</Trans>
						</p>
					)}
				</div>

				<div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,220px)]">
					<label htmlFor={`${id}-header-mode`} className="grid gap-2 text-sm">
						<Trans>PDF header links</Trans>
						<select
							id={`${id}-header-mode`}
							name="headerMode"
							className="h-9 rounded-md border border-line bg-surface px-2.5 text-sm"
							value={headerMode}
							onChange={(event) => setHeaderMode(event.target.value as "consolidate" | "alongside")}
						>
							<option value="alongside">
								<Trans>Alongside existing links</Trans>
							</option>
							<option value="consolidate">
								<Trans>Consolidate links</Trans>
							</option>
						</select>
					</label>

					<div className="grid gap-2 text-sm">
						<label htmlFor={`${id}-link-label`}>
							<Trans>Header link label</Trans>
						</label>
						<InputGroup>
							<InputGroupAddon align="inline-start">
								<Icon name="tag" size={18} />
							</InputGroupAddon>
							<InputGroupInput
								id={`${id}-link-label`}
								name="linkLabel"
								dir="auto"
								maxLength={100}
								placeholder={t`Portfolio`}
								aria-describedby={`${id}-link-label-hint`}
								value={linkLabel}
								onChange={(event) => setLinkLabel(event.target.value)}
							/>
						</InputGroup>
					</div>

					<p id={`${id}-link-label-hint`} className="-mt-2 t-caption text-ink-3 sm:col-span-2">
						<Trans>The label prints in place of the address. Empty prints the address.</Trans>
					</p>
				</div>

				<div className="flex flex-wrap items-center gap-2">
					<Button type="submit" disabled={save.isPending || !initial.encryptionConfigured}>
						<Trans>Save pass minter</Trans>
					</Button>
					<Button
						type="button"
						variant="secondary"
						disabled={testConnection.isPending || (!mintEndpoint.trim() && !initial.mintEndpoint)}
						onClick={() =>
							testConnection.mutate({
								...(mintEndpoint.trim() ? { mintEndpoint: mintEndpoint.trim() } : {}),
								...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
							})
						}
					>
						<Trans>Test connection</Trans>
					</Button>
					{initial.hasApiKey && (
						<Button type="button" variant="ghost" disabled={remove.isPending} onClick={() => remove.mutate({})}>
							<Trans>Remove</Trans>
						</Button>
					)}
				</div>
			</form>

			<div className="grid gap-3 rounded-lg border border-line bg-surface p-4 text-sm">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<b className="font-semibold text-ink">
						<Trans>OpenAPI callback on open and click</Trans>
					</b>
					<div className="flex flex-wrap items-center gap-3 text-xs">
						<a
							href={specUrl}
							target="_blank"
							rel="noopener noreferrer"
							className="font-medium text-accent-text hover:underline"
						>
							<Trans>OpenAPI spec (/openapi.json)</Trans>
						</a>
						<Link
							to="/dashboard/settings/developer"
							search={{ newKey: true }}
							hash="api-keys"
							className="font-medium text-accent-text hover:underline"
						>
							<Trans>Create callback API key</Trans>
						</Link>
					</div>
				</div>
				<p className="text-xs text-ink-3">
					<Trans>
						Send POST requests to this endpoint with your Reactive Apply API key in the x-api-key header (operationId:
						recordLinkHubCallbackEvent).
					</Trans>
				</p>
				<div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-raised px-3 py-2">
					<code dir="ltr" className="min-w-0 flex-1 truncate font-mono text-xs text-ink-2">
						POST {initial.callbackUrl}
					</code>
					<Button
						type="button"
						variant="ghost"
						className="h-7 px-2 text-xs"
						onClick={() => void copyText(initial.callbackUrl)}
					>
						<Trans>Copy URL</Trans>
					</Button>
				</div>
				<pre
					dir="ltr"
					className="overflow-x-auto rounded-md border border-line bg-raised p-3 font-mono text-xs text-ink-2"
				>
					{callbackExample}
				</pre>
			</div>
		</div>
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
	const [linkLabel, setLinkLabel] = useState(initial?.linkLabel ?? "");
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
			aria-label={t`Hosted Link Hub`}
			className="grid gap-4"
			onSubmit={(e) => {
				e.preventDefault();
				save.mutate({ handle, displayName, headline, linkLabel, enabled, headerMode, items });
			}}
		>
			<SettingsRow title={<Trans>Enable public Link Hub</Trans>}>
				<Switch checked={enabled} onCheckedChange={setEnabled} />
			</SettingsRow>
			<label htmlFor={`${id}-handle`} className="grid gap-2 text-sm">
				<Trans>Handle</Trans>
				<Input
					id={`${id}-handle`}
					name="handle"
					required
					minLength={3}
					maxLength={30}
					autoCorrect="off"
					autoCapitalize="none"
					spellCheck={false}
					value={handle}
					onChange={(e) => setHandle(e.target.value)}
				/>
			</label>
			<label htmlFor={`${id}-name`} className="grid gap-2 text-sm">
				<Trans>Display name</Trans>
				<Input
					id={`${id}-name`}
					name="displayName"
					required
					maxLength={120}
					value={displayName}
					onChange={(e) => setDisplayName(e.target.value)}
				/>
			</label>
			<label htmlFor={`${id}-headline`} className="grid gap-2 text-sm">
				<Trans>Headline</Trans>
				<Input
					id={`${id}-headline`}
					name="headline"
					maxLength={240}
					value={headline}
					onChange={(e) => setHeadline(e.target.value)}
				/>
			</label>
			<div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,220px)]">
				<label htmlFor={`${id}-hub-header-mode`} className="grid gap-2 text-sm">
					<Trans>PDF header links</Trans>
					<select
						id={`${id}-hub-header-mode`}
						name="hubHeaderMode"
						className="h-9 rounded-md border border-line bg-surface px-2.5 text-sm"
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

				<div className="grid gap-2 text-sm">
					<label htmlFor={`${id}-hub-link-label`}>
						<Trans>Header link label</Trans>
					</label>
					<InputGroup>
						<InputGroupAddon align="inline-start">
							<Icon name="tag" size={18} />
						</InputGroupAddon>
						<InputGroupInput
							id={`${id}-hub-link-label`}
							name="hubLinkLabel"
							dir="auto"
							maxLength={100}
							placeholder={t`Portfolio`}
							aria-describedby={`${id}-hub-link-label-hint`}
							value={linkLabel}
							onChange={(e) => setLinkLabel(e.target.value)}
						/>
					</InputGroup>
				</div>

				<p id={`${id}-hub-link-label-hint`} className="-mt-2 t-caption text-ink-3 sm:col-span-2">
					<Trans>The label prints in place of the address. Empty prints the address.</Trans>
				</p>
			</div>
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
						autoCorrect="off"
						autoCapitalize="none"
						spellCheck={false}
						value={item.url}
						onChange={(e) => setItems(items.map((row, i) => (i === index ? { ...row, url: e.target.value } : row)))}
					/>
					<Button type="button" variant="ghost" onClick={() => setItems(items.filter((_, i) => i !== index))}>
						<Trans>Remove link</Trans>
					</Button>
				</div>
			))}
			<div className="flex flex-wrap items-center gap-2">
				<Button
					type="button"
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
						type="button"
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
				<Button type="submit" disabled={save.isPending}>
					<Trans>Save Link Hub</Trans>
				</Button>
			</div>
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
