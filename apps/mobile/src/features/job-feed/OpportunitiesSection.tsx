import { t } from "@lingui/core/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import {
	buildOpportunityRationale,
	formatJobSource,
	formatSalaryShort,
	formatWorkplaceLabel,
	getOpportunityBadge,
	shouldShowOpportunityBadge,
} from "./format";
import { client } from "@/api/client";
import { getAccountScope } from "@/auth/session";
import { Badge, Button, Card, Icon, IconButton, Monogram, SectionHeading, Text, TextLink, showToast } from "@/ui";

const monogram = (company: string) => {
	const words = company.split(/\s+/).filter(Boolean);
	return (words.length > 1 ? `${words[0]?.[0] ?? ""}${words[1]?.[0] ?? ""}` : company.slice(0, 2)).toUpperCase();
};

type OpportunitiesSectionProps = {
	hideWhenEmpty?: boolean;
};

export function OpportunitiesSection({ hideWhenEmpty = false }: OpportunitiesSectionProps) {
	const scope = getAccountScope();
	const router = useRouter();
	const cache = useQueryClient();
	const [savedMap, setSavedMap] = useState<Record<string, string>>({});

	const jobs = useQuery({
		queryKey: ["discovery", scope, "today-featured"],
		queryFn: () => client.jobFeed.recommended({ limit: 4 }, { context: { scope: scope ?? undefined } }),
		placeholderData: (previousData) => {
			if (previousData) return previousData;
			const rolesCached = cache.getQueryData<Awaited<ReturnType<typeof client.jobFeed.recommended>>>([
				"discovery",
				scope,
				"",
				undefined,
				undefined,
			]);
			return rolesCached ? rolesCached.slice(0, 4) : undefined;
		},
		enabled: Boolean(scope),
	});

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
		onError: () => showToast({ message: t`Couldn't save this job. Refresh the feed and try again.` }),
	});

	const bookmark = useMutation({
		mutationFn: (id: string) => client.jobFeed.tailor({ id }, { context: { scope: scope ?? undefined } }),
		onSuccess: ({ applicationId }, id) => {
			if (scope !== getAccountScope()) return;
			setSavedMap((current) => ({ ...current, [id]: applicationId }));
			void cache.invalidateQueries();
			showToast({
				message: t`Saved to Applications`,
				action: {
					label: t`Open`,
					onPress: () => {
						if (scope === getAccountScope()) router.push(`/applications/${applicationId}/apply`);
					},
				},
			});
		},
		onError: () => showToast({ message: t`Couldn't save this job. Refresh the feed and try again.` }),
	});

	const newCount = jobs.data?.filter((job) => job.unseen && job.newToday).length ?? 0;
	const featured = (jobs.data ?? []).slice(0, 3);
	const showBadges = shouldShowOpportunityBadge(featured);

	if (hideWhenEmpty && !jobs.isPending && !(jobs.isError && !jobs.data) && featured.length === 0) return null;

	return (
		<>
			<SectionHeading
				title={t`Opportunities for you`}
				count={newCount > 0 ? t`${newCount} new` : undefined}
				action={t`Roles`}
				onAction={() => router.push("/roles")}
			/>
			<View style={{ paddingHorizontal: 24, paddingBottom: 8 }}>
				<Text variant="small" color="ink3">
					{t`Curated roles that match your experience, goals, and preferences.`}
				</Text>
			</View>

			{jobs.isError && !jobs.data ? (
				<Card style={{ marginHorizontal: 24, marginTop: 4 }}>
					<Text variant="ui" color="ink2">
						{t`Couldn't load opportunities right now.`}
					</Text>
					<Button label={t`Retry`} size="sm" onPress={() => void jobs.refetch()} />
				</Card>
			) : jobs.isPending ? (
				<View style={{ paddingHorizontal: 24, paddingVertical: 8 }}>
					<Text variant="small" color="ink3">
						{t`Loading jobs…`}
					</Text>
				</View>
			) : featured.length === 0 ? (
				<Card style={{ marginHorizontal: 24, marginTop: 4 }}>
					<Text variant="label">{t`No matching jobs yet`}</Text>
					<Text variant="small" color="ink2">
						{t`Set your target roles and preferences, or explore incoming postings in Roles.`}
					</Text>
					<View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 4 }}>
						<Button label={t`Set preferences`} size="sm" onPress={() => router.push("/career/knowledge/preferences")} />
						<Button label={t`Open Roles`} size="sm" tone="ghost" onPress={() => router.push("/roles")} />
					</View>
				</Card>
			) : (
				<View style={{ paddingHorizontal: 24, gap: 12 }}>
					{featured.map((job) => {
						const badge = getOpportunityBadge(job);
						const savedApplicationId = savedMap[job.id];
						const isSaved = Boolean(savedApplicationId);
						const salary = formatSalaryShort(job);
						const source = formatJobSource(job.source);
						const workplace = formatWorkplaceLabel(job);

						return (
							<Card key={job.id} gap={8} padding={18}>
								<View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
									{showBadges ? (
										<Badge label={badge.label} tone="accent" icon={badge.kind === "new" ? "plus" : "target"} />
									) : (
										<View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
											<Monogram letters={monogram(job.company)} />
											<Text variant="label" color="ink2" numberOfLines={1} style={{ flex: 1 }}>
												{job.company}
											</Text>
										</View>
									)}
									<IconButton
										icon="bookmark-simple"
										size={36}
										on={isSaved}
										label={isSaved ? t`Open saved job` : t`Save ${job.title}`}
										disabled={bookmark.isPending}
										onPress={() => {
											if (savedApplicationId) {
												router.push(`/applications/${savedApplicationId}/apply`);
												return;
											}
											bookmark.mutate(job.id);
										}}
									/>
								</View>

								<Text variant="sheetTitle">{job.title}</Text>

								{showBadges ? (
									<View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
										<Monogram letters={monogram(job.company)} />
										<Text variant="label" color="ink2" numberOfLines={1} style={{ flex: 1 }}>
											{job.company}
										</Text>
									</View>
								) : null}

								<View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
									<Icon name={job.isRemote ? "desktop" : "globe-simple"} size={14} color="ink3" />
									<Text variant="caption" color="ink3">
										{[workplace, t`From ${source}`, salary].filter(Boolean).join(" · ")}
									</Text>
								</View>

								<Text variant="small" color="ink2" numberOfLines={2}>
									{buildOpportunityRationale(job)}
								</Text>

								<View
									style={{
										flexDirection: "row",
										alignItems: "center",
										justifyContent: "space-between",
										gap: 12,
										marginTop: 4,
									}}
								>
									<TextLink
										label={t`View posting`}
										onPress={() => {
											router.push({ pathname: "/roles", params: { job: job.id } });
										}}
									/>
									<Button
										label={t`Tailor & draft`}
										size="sm"
										tone="soft"
										icon="pencil-simple"
										disabled={tailor.isPending}
										onPress={() => tailor.mutate(job.id)}
									/>
								</View>
							</Card>
						);
					})}
				</View>
			)}
		</>
	);
}
