import type { JobFeedFilters } from "@reactive-resume/schema/job-feed";
import { t } from "@lingui/core/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Linking, View } from "react-native";
import { client } from "@/api/client";
import { getAccountScope } from "@/auth/session";
import { Button, ListRow, SectionHeading, TextField, Switch, Text, showToast, Chip } from "@/ui";

export function DiscoveryFeed() {
	const scope = getAccountScope();
	const profile = useQuery({
		queryKey: ["applicant-profile", scope],
		queryFn: () => client.career.profile(undefined, { context: { scope: scope ?? undefined } }),
		enabled: Boolean(scope),
	});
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
					limit: 20,
					...(query ? { query } : {}),
					...(remoteOnly === undefined ? {} : { remoteOnly }),
					...(experienceLevel ? { experienceLevel } : {}),
				},
				{ context: { scope: scope ?? undefined } },
			),
		enabled: Boolean(scope),
	});
	const refresh = async () => {
		await cache.invalidateQueries({ queryKey: ["discovery", scope] });
	};
	const tailor = useMutation({
		mutationFn: (id: string) => client.jobFeed.tailor({ id }, { context: { scope: scope ?? undefined } }),
		onSuccess: async ({ applicationId }) => {
			if (scope !== getAccountScope()) return;
			await cache.invalidateQueries();
			if (scope !== getAccountScope()) return;
			router.push(`/applications/${applicationId}/apply`);
		},
		onError: () => showToast({ message: t`Couldn't save this job. Refresh the feed and try again.` }),
	});
	const restore = useMutation({
		mutationFn: (id: string) => client.jobFeed.undismiss({ id }, { context: { scope: scope ?? undefined } }),
		onSuccess: refresh,
		onError: () => showToast({ message: t`Couldn't restore this job. Try again.` }),
	});
	const dismiss = useMutation({
		mutationFn: (id: string) => client.jobFeed.dismiss({ id }, { context: { scope: scope ?? undefined } }),
		onSuccess: async (_result, id) => {
			await refresh();
			showToast({
				message: t`Job dismissed`,
				action: {
					label: t`Undo`,
					onPress: () => {
						if (scope === getAccountScope()) restore.mutate(id);
					},
				},
			});
		},
		onError: () => showToast({ message: t`Couldn't dismiss this job. Try again.` }),
	});
	const levels = [
		["entry", t`Entry`],
		["mid", t`Mid-level`],
		["senior", t`Senior`],
		["staff", t`Staff`],
		["lead", t`Lead`],
		["internship", t`Internship`],
		["executive", t`Executive`],
	] as const;
	return (
		<>
			<SectionHeading title={t`Matched jobs`} />
			<View style={{ paddingHorizontal: 24, gap: 12 }}>
				<TextField
					label={t`Search jobs`}
					value={search}
					maxLength={300}
					onChangeText={setSearch}
					returnKeyType="search"
					onSubmitEditing={() => setQuery(search.trim())}
				/>
				<Button label={t`Search`} onPress={() => setQuery(search.trim())} />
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
				{jobs.isError ? (
					<>
						<Text>{t`Couldn't load jobs. Try again.`}</Text>
						<Button label={t`Retry`} onPress={() => void jobs.refetch()} />
					</>
				) : jobs.isPending ? (
					<Text>{t`Loading jobs…`}</Text>
				) : jobs.data.length === 0 ? (
					<Text>{t`No matching jobs yet. Update your preferences or check back after the next discovery scan.`}</Text>
				) : (
					jobs.data.map((job) => (
						<View key={job.id} style={{ gap: 8, paddingVertical: 12 }}>
							<Text variant="rowTitle">{job.title}</Text>
							<Text>{[job.company, job.location, job.source].filter(Boolean).join(" · ")}</Text>
							{job.currency && (job.salaryMin !== null || job.salaryMax !== null) && (
								<Text>{t`${job.currency} ${job.salaryMin ?? "?"}–${job.salaryMax ?? "?"} / year`}</Text>
							)}
							{job.matches.length > 0 && <Text>{t`Matches: ${job.matches.join(" · ")}`}</Text>}
							<Button
								label={t`Tailor & draft`}
								tone="primary"
								disabled={tailor.isPending}
								onPress={() => tailor.mutate(job.id)}
							/>
							<Button label={t`Read posting`} onPress={() => void Linking.openURL(job.applyUrl)} />
							<Button
								label={t`Not for me`}
								tone="ghost"
								disabled={dismiss.isPending}
								onPress={() => dismiss.mutate(job.id)}
							/>
						</View>
					))
				)}
			</View>
		</>
	);
}

type MailTriageProps = { timeZone?: string };
export function MailTriage({ timeZone }: MailTriageProps) {
	const scope = getAccountScope();
	const cache = useQueryClient();
	const router = useRouter();
	const pending = useQuery({
		queryKey: ["mail-triage", scope],
		queryFn: () => client.mailSync.pendingConfirmations({}, { context: { scope: scope ?? undefined } }),
		enabled: Boolean(scope),
	});
	const inquiries = useQuery({
		queryKey: ["mail-inquiries", scope],
		queryFn: () => client.mailSync.recentInquiries({}, { context: { scope: scope ?? undefined } }),
		enabled: Boolean(scope),
	});
	const resolve = useMutation({
		mutationFn: (input: { eventId: string; action: "track" | "dismiss" }) =>
			client.mailSync.resolveConfirmation(input, { context: { scope: scope ?? undefined } }),
		onSuccess: async () => {
			await cache.invalidateQueries();
		},
		onError: () => showToast({ message: t`Couldn't update this receipt. Refresh the mail list and try again.` }),
	});
	if (pending.isError || inquiries.isError)
		return (
			<View style={{ padding: 24 }}>
				<Text>{t`Couldn't load mail. Try again.`}</Text>
				<Button
					label={t`Retry`}
					onPress={() => {
						void pending.refetch();
						void inquiries.refetch();
					}}
				/>
			</View>
		);
	if (!pending.data?.length && !inquiries.data?.length) return null;
	return (
		<>
			<SectionHeading title={t`Mail to review`} />
			{pending.data?.map((event) => (
				<View key={event.id} style={{ paddingHorizontal: 24, paddingVertical: 12, gap: 8 }}>
					<Text variant="rowTitle">{event.detectedCompany ?? t`Unknown employer`}</Text>
					<Text>{event.detectedRole ?? t`Application receipt`}</Text>
					<Text>{new Date(event.emailReceivedAt).toLocaleString(undefined, { timeZone })}</Text>
					<Button
						label={t`Add as applied`}
						tone="primary"
						disabled={resolve.isPending}
						onPress={() => resolve.mutate({ eventId: event.id, action: "track" })}
					/>
					<Button
						label={t`Dismiss`}
						disabled={resolve.isPending}
						onPress={() => resolve.mutate({ eventId: event.id, action: "dismiss" })}
					/>
				</View>
			))}
			{inquiries.data?.map((event) => (
				<ListRow
					key={event.id}
					title={event.detectedCompany ?? t`Recruiter inquiry`}
					secondary={
						event.classification === "pre_screen"
							? t`Pre-screen`
							: event.classification === "coding_challenge"
								? t`Coding challenge`
								: t`Interview invite`
					}
					trailing={event.applicationId ? "caret" : undefined}
					onPress={event.applicationId ? () => router.push(`/applications/${event.applicationId}/messages`) : undefined}
				/>
			))}
		</>
	);
}
