import type { JobFeedFilters } from "@reactive-resume/schema/job-feed";
import { t } from "@lingui/core/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Linking, View } from "react-native";
import { buildOpportunityRationale, formatJobSource, formatSalaryShort } from "./format";
import { client } from "@/api/client";
import { getAccountScope } from "@/auth/session";
import { Button, ListRow, SectionHeading, TextField, Switch, Text, showToast, Chip } from "@/ui";

function markMobileJobsSeen(cache: ReturnType<typeof useQueryClient>, scope: string | null, ids: string[]) {
	if (!scope) return;
	const seenSet = new Set(ids);
	cache.setQueriesData<Awaited<ReturnType<typeof client.jobFeed.recommended>>>(
		{ queryKey: ["discovery", scope] },
		(current) =>
			Array.isArray(current)
				? current.map((item) => (seenSet.has(item.id) ? { ...item, unseen: false } : item))
				: current,
	);
}

export type DiscoveryFeedProps = {
	focusedJobId?: string | undefined;
	defaultExpanded?: boolean | undefined;
};

export function DiscoveryFeed({ focusedJobId, defaultExpanded = false }: DiscoveryFeedProps = {}) {
	const scope = getAccountScope();
	const profile = useQuery({
		queryKey: ["applicant-profile", scope],
		queryFn: () => client.career.profile(undefined, { context: { scope: scope ?? undefined } }),
		enabled: Boolean(scope),
	});
	const [open, setOpen] = useState<string | null>(focusedJobId ?? null);
	const [expanded, setExpanded] = useState(Boolean(defaultExpanded || focusedJobId));
	const [lastFocusedJobId, setLastFocusedJobId] = useState(focusedJobId);
	if (focusedJobId !== lastFocusedJobId) {
		setLastFocusedJobId(focusedJobId);
		if (focusedJobId) {
			setOpen(focusedJobId);
			setExpanded(true);
		}
	}
	const [selected, setSelected] = useState<string[]>([]);
	const [bulkPending, setBulkPending] = useState(false);
	const [search, setSearch] = useState("");
	const [query, setQuery] = useState("");
	const [remoteOnly, setRemoteOnly] = useState<boolean>();
	const [experienceLevel, setLevel] = useState<JobFeedFilters["experienceLevel"]>();
	const cache = useQueryClient();
	const router = useRouter();
	const jobs = useQuery({
		queryKey: ["discovery", scope, query, remoteOnly, experienceLevel],
		queryFn: () =>
			client.jobFeed.recommended(
				{
					limit: 25,
					...(query ? { query } : {}),
					...(remoteOnly === undefined ? {} : { remoteOnly }),
					...(experienceLevel ? { experienceLevel } : {}),
				},
				{ context: { scope: scope ?? undefined } },
			),
		placeholderData: (previousData) => {
			if (previousData) return previousData;
			if (query || remoteOnly !== undefined || experienceLevel) return undefined;
			return cache.getQueryData<Awaited<ReturnType<typeof client.jobFeed.recommended>>>([
				"discovery",
				scope,
				"today-featured",
			]);
		},
		enabled: Boolean(scope),
	});
	const status = useQuery({
		queryKey: ["discovery-status", scope],
		queryFn: () => client.jobFeed.status({}, { context: { scope: scope ?? undefined } }),
		enabled: Boolean(scope),
	});
	const refresh = async () => {
		await cache.invalidateQueries({ queryKey: ["discovery", scope] });
	};

	useEffect(() => {
		if (!focusedJobId || !scope) return;
		markMobileJobsSeen(cache, scope, [focusedJobId]);
		void client.jobFeed.markSeen({ ids: [focusedJobId] }, { context: { scope } }).catch(() => undefined);
	}, [cache, focusedJobId, scope]);

	const tailor = useMutation({
		mutationFn: (id: string) => client.jobFeed.tailor({ id }, { context: { scope: scope ?? undefined } }),
		onSuccess: ({ applicationId }) => {
			if (scope !== getAccountScope()) return;
			void cache.invalidateQueries({
				predicate: (q) => q.queryKey[0] !== "discovery",
			});
			void cache.invalidateQueries({ queryKey: ["discovery", scope], refetchType: "none" });
			router.push(`/applications/${applicationId}/apply`);
		},
		onError: () => showToast({ message: t`Couldn't draft this role. Refresh the feed and try again.` }),
	});
	const restore = useMutation({
		mutationFn: (id: string) => client.jobFeed.undismiss({ id }, { context: { scope: scope ?? undefined } }),
		onSuccess: refresh,
		onError: () => showToast({ message: t`Couldn't restore this role. Try again.` }),
	});
	const dismiss = useMutation({
		mutationFn: (id: string) => client.jobFeed.dismiss({ id }, { context: { scope: scope ?? undefined } }),
		onSuccess: async (_result, id) => {
			await refresh();
			showToast({
				message: t`Role dismissed`,
				action: {
					label: t`Undo`,
					onPress: () => {
						if (scope === getAccountScope()) restore.mutate(id);
					},
				},
			});
		},
		onError: () => showToast({ message: t`Couldn't dismiss this role. Try again.` }),
	});

	const bulk = async (kind: "save" | "dismiss") => {
		if (bulkPending || scope !== getAccountScope()) return;
		setBulkPending(true);
		const failed: string[] = [];
		for (const id of selected) {
			if (scope !== getAccountScope()) break;
			try {
				if (kind === "save") await client.jobFeed.tailor({ id }, { context: { scope: scope ?? undefined } });
				else await client.jobFeed.dismiss({ id }, { context: { scope: scope ?? undefined } });
			} catch {
				failed.push(id);
			}
		}
		if (scope !== getAccountScope()) return;
		setSelected(failed);
		await refresh();
		await cache.invalidateQueries();
		if (scope !== getAccountScope()) return;
		setBulkPending(false);
		if (failed.length) showToast({ message: t`Some roles couldn't be updated. Try the selected roles again.` });
	};
	const levels = [
		["entry", t`Entry`],
		["mid", t`Mid-level`],
		["senior", t`Senior`],
		["staff", t`Staff`],
		["lead", t`Lead`],
		["internship", t`Internship`],
		["executive", t`Executive`],
	] as const;

	const unseenNewCount = jobs.data?.filter((job) => job.unseen && job.newToday).length ?? 0;
	const visibleJobs = jobs.data ? (expanded ? jobs.data : jobs.data.slice(0, 3)) : [];

	return (
		<>
			<SectionHeading title={t`Matched roles`} count={unseenNewCount ? t`${unseenNewCount} new` : undefined} />
			{status.data?.retrieval === "deferred" && (
				<View style={{ paddingHorizontal: 24, paddingBottom: 8 }}>
					<Text color="ink3">{t`Web discovery is deferred. Collected roles remain available.`}</Text>
				</View>
			)}
			<View style={{ paddingHorizontal: 24, gap: 12 }}>
				<TextField
					label={t`Search roles`}
					value={search}
					maxLength={300}
					onChangeText={setSearch}
					returnKeyType="search"
					onSubmitEditing={() => setQuery(search.trim())}
				/>
				<View style={{ flexDirection: "row", gap: 8 }}>
					<Button label={t`Search`} onPress={() => setQuery(search.trim())} />
					{query ? (
						<Button
							label={t`Clear`}
							tone="ghost"
							onPress={() => {
								setSearch("");
								setQuery("");
							}}
						/>
					) : null}
				</View>
				<ListRow
					title={t`Remote only`}
					trailing={<Switch value={remoteOnly ?? profile.data?.maxOfficeDays === 0} onValueChange={setRemoteOnly} />}
				/>
				<View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
					<Chip label={t`Saved experience preferences`} on={!experienceLevel} onPress={() => setLevel(undefined)} />
					{levels.map(([level, label]) => (
						<Chip key={level} label={label} on={experienceLevel === level} onPress={() => setLevel(level)} />
					))}
				</View>
				{selected.length > 0 && (
					<View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
						<Button label={t`Tailor & draft selected`} disabled={bulkPending} onPress={() => void bulk("save")} />
						<Button
							label={t`Dismiss selected`}
							tone="ghost"
							disabled={bulkPending}
							onPress={() => void bulk("dismiss")}
						/>
					</View>
				)}
				{jobs.isError && !jobs.data ? (
					<>
						<Text>{t`Couldn't load roles. Try again.`}</Text>
						<Button label={t`Retry`} onPress={() => void jobs.refetch()} />
					</>
				) : jobs.isPending ? (
					<Text color="ink3">{t`Loading roles…`}</Text>
				) : jobs.data.length === 0 ? (
					<Text color="ink3">
						{t`No matching roles yet. Update your preferences or check back after the next discovery scan.`}
					</Text>
				) : (
					visibleJobs.map((job) => {
						const salary = formatSalaryShort(job);
						const showSalaryUnknown = Boolean(job.unknowns?.includes("salary") && !salary);
						const showOfficeUnknown = Boolean(job.unknowns?.includes("office") && !job.isRemote && !job.location);
						return (
							<View key={job.id} style={{ gap: 8, paddingVertical: 12 }}>
								<Text variant="rowTitle">{job.title}</Text>
								<Text color="ink3">
									{[job.company, job.location, salary, formatJobSource(job.source)].filter(Boolean).join(" · ")}
								</Text>
								<Text variant="small" color="ink2">
									{buildOpportunityRationale(job)}
								</Text>
								<View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
									<Button
										label={t`Why this role?`}
										size="sm"
										tone="ghost"
										onPress={() => {
											setOpen(open === job.id ? null : job.id);
											markMobileJobsSeen(cache, scope, [job.id]);
											void client.jobFeed
												.markSeen({ ids: [job.id] }, { context: { scope: scope ?? undefined } })
												.catch(() => undefined);
										}}
									/>
									<Chip
										label={t`Select ${job.title}`}
										on={selected.includes(job.id)}
										onPress={() =>
											setSelected((ids) =>
												ids.includes(job.id) ? ids.filter((id) => id !== job.id) : [...ids, job.id],
											)
										}
									/>
								</View>
								{open === job.id && (
									<View style={{ gap: 4 }}>
										{job.description ? (
											<Text variant="small" color="ink2" numberOfLines={4}>
												{job.description}
											</Text>
										) : null}
										{job.availability === "unknown" && <Text color="ink3">{t`Availability not confirmed`}</Text>}
										{job.discoveredVia && <Text color="ink3">{t`Found through ${job.discoveredVia}`}</Text>}
										{job.lastCheckedAt && (
											<Text color="ink3">{t`Posting checked ${new Date(job.lastCheckedAt).toLocaleDateString()}`}</Text>
										)}
										{showSalaryUnknown && <Text color="ink3">{t`Salary not listed`}</Text>}
										{showOfficeUnknown && <Text color="ink3">{t`Workplace not stated`}</Text>}
										{job.matches.length > 0 && <Text color="accentText">{t`Matches: ${job.matches.join(" · ")}`}</Text>}
									</View>
								)}
								<View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
									<Button
										label={t`Tailor & draft`}
										size="sm"
										tone="primary"
										icon="pencil-simple"
										disabled={tailor.isPending}
										onPress={() => tailor.mutate(job.id)}
									/>
									<Button label={t`Read posting`} size="sm" onPress={() => void Linking.openURL(job.applyUrl)} />
									<Button
										label={t`Not for me`}
										size="sm"
										tone="ghost"
										disabled={dismiss.isPending}
										onPress={() => dismiss.mutate(job.id)}
									/>
								</View>
							</View>
						);
					})
				)}
				{!defaultExpanded && jobs.data && jobs.data.length > 3 && (
					<Button label={expanded ? t`Show fewer` : t`See all`} tone="ghost" onPress={() => setExpanded(!expanded)} />
				)}
			</View>
		</>
	);
}
