import type { JobFeedFilters } from "@reactive-resume/schema/job-feed";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import { Button } from "@reactive-resume/ui/components/button";
import { Input } from "@reactive-resume/ui/components/input";
import { Switch } from "@reactive-resume/ui/components/switch";
import { toast } from "@reactive-resume/ui/components/toast";
import { getInitials } from "@reactive-resume/utils/string";
import { cn } from "@reactive-resume/utils/style";
import { buildOpportunityRationale, formatJobSource } from "./format";
import { IconTile, List, ListRow } from "@/components/calm/list-row";
import { SectionHeading } from "@/components/calm/section-heading";
import { CareerLoadError } from "@/features/career/load-state";
import { getAccountGeneration } from "@/libs/auth/account-scope";
import { toastError } from "@/libs/error-message";
import { client, orpc } from "@/libs/orpc/client";

export type RecommendedFeedProps = {
	focusedJobId?: string | undefined;
	initialQuery?: string | undefined;
	defaultExpanded?: boolean | undefined;
};

export function RecommendedFeed({
	focusedJobId,
	initialQuery = "",
	defaultExpanded = false,
}: RecommendedFeedProps = {}) {
	const remoteId = useId();
	const profile = useQuery(orpc.career.profile.queryOptions());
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
	const [query, setQuery] = useState(initialQuery);
	const [search, setSearch] = useState(initialQuery);
	const [remoteOnly, setRemoteOnly] = useState<boolean>();
	const [experienceLevel, setExperienceLevel] = useState<JobFeedFilters["experienceLevel"]>();
	const cache = useQueryClient();
	const navigate = useNavigate();

	const jobs = useQuery(
		orpc.jobFeed.recommended.queryOptions({
			input: {
				limit: 30,
				...(search ? { query: search } : {}),
				...(remoteOnly === undefined ? {} : { remoteOnly }),
				...(experienceLevel ? { experienceLevel } : {}),
			},
		}),
	);
	const status = useQuery(orpc.jobFeed.status.queryOptions({ input: {} }));
	const refresh = () => cache.invalidateQueries({ queryKey: orpc.jobFeed.key() });

	useEffect(() => {
		if (!focusedJobId) return;
		void client.jobFeed
			.markSeen({ ids: [focusedJobId] })
			.then(() => cache.invalidateQueries({ queryKey: orpc.jobFeed.key() }))
			.catch(() => undefined);
	}, [cache, focusedJobId]);

	useEffect(() => {
		if (!focusedJobId || !jobs.data?.some((job) => job.id === focusedJobId)) return;
		const element = document.getElementById(`discover-job-${focusedJobId}`);
		element?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
	}, [focusedJobId, jobs.data]);

	const tailor = useMutation({
		...orpc.jobFeed.tailor.mutationOptions(),
		onMutate: () => getAccountGeneration(),
		onSuccess: async ({ applicationId }, _input, generation) => {
			if (generation !== getAccountGeneration()) return;
			await cache.invalidateQueries({ queryKey: orpc.applications.key() });
			await refresh();
			if (generation !== getAccountGeneration()) return;
			await navigate({ to: "/dashboard/applications/$applicationId/{-$tab}", params: { applicationId, tab: "apply" } });
		},
		onError: (error) => toastError(error, t`Couldn't save this job. Refresh the feed and try again.`),
	});
	const restore = useMutation({
		...orpc.jobFeed.undismiss.mutationOptions(),
		onSuccess: refresh,
		onError: (error) => toastError(error, t`Couldn't restore this job. Try again.`),
	});
	const dismiss = useMutation({
		...orpc.jobFeed.dismiss.mutationOptions(),
		onMutate: () => getAccountGeneration(),
		onSuccess: async (_result, { id }, generation) => {
			if (generation !== getAccountGeneration()) return;
			await refresh();
			if (generation !== getAccountGeneration()) return;
			toast.add({
				description: t`Job dismissed`,
				actionProps: {
					children: t`Undo`,
					onClick: () => {
						if (generation === getAccountGeneration()) restore.mutate({ id });
					},
				},
			});
		},
		onError: (error) => toastError(error, t`Couldn't dismiss this job. Try again.`),
	});

	const bulk = async (kind: "save" | "dismiss") => {
		if (bulkPending) return;
		const generation = getAccountGeneration();
		setBulkPending(true);
		const failed: string[] = [];
		for (const id of selected) {
			if (generation !== getAccountGeneration()) return;
			try {
				if (kind === "save") await client.jobFeed.tailor({ id });
				else await client.jobFeed.dismiss({ id });
			} catch {
				failed.push(id);
			}
		}
		if (generation !== getAccountGeneration()) return;
		setSelected(failed);
		await refresh();
		await cache.invalidateQueries({ queryKey: orpc.applications.key() });
		if (generation !== getAccountGeneration()) return;
		setBulkPending(false);
		if (failed.length)
			toast.add({ type: "error", description: t`Some jobs couldn't be updated. Try the selected jobs again.` });
	};

	const visibleJobs = jobs.data ? (expanded ? jobs.data : jobs.data.slice(0, 3)) : [];
	const unseenNewCount = jobs.data?.filter((job) => job.unseen && job.newToday).length ?? 0;

	return (
		<section id="new-roles" aria-label={t`Matched jobs`}>
			<SectionHeading>
				<Trans>Matched jobs</Trans>
				{unseenNewCount > 0 && <span className="ms-2 text-sm font-normal text-ink-3">{t`${unseenNewCount} new`}</span>}
			</SectionHeading>
			{status.data?.retrieval === "deferred" && (
				<p className="mb-3 text-sm text-ink-3">
					<Trans>Web discovery is deferred. Collected jobs remain available.</Trans>
				</p>
			)}
			<form
				className="flex flex-wrap items-center gap-3 pb-4"
				onSubmit={(event) => {
					event.preventDefault();
					setSearch(query.trim());
				}}
			>
				<Input
					aria-label={t`Search jobs`}
					placeholder={t`Role, company, or keyword…`}
					value={query}
					maxLength={300}
					onChange={(event) => setQuery(event.target.value)}
					className="w-64 max-w-full"
				/>
				<Button type="submit" variant="secondary">
					<Trans>Search</Trans>
				</Button>
				{search ? (
					<Button
						type="button"
						variant="ghost"
						onClick={() => {
							setQuery("");
							setSearch("");
						}}
					>
						<Trans>Clear</Trans>
					</Button>
				) : null}
				<label htmlFor={remoteId} className="flex items-center gap-2 text-sm">
					<Switch
						id={remoteId}
						checked={remoteOnly ?? profile.data?.maxOfficeDays === 0}
						onCheckedChange={setRemoteOnly}
					/>
					<Trans>Remote only</Trans>
				</label>
				<select
					aria-label={t`Experience`}
					className="h-10 rounded-md border border-control-border bg-raised px-3 text-sm"
					value={experienceLevel ?? ""}
					onChange={(event) =>
						setExperienceLevel((event.target.value as JobFeedFilters["experienceLevel"]) || undefined)
					}
				>
					<option value="">
						<Trans>Saved experience preferences</Trans>
					</option>
					<option value="internship">
						<Trans>Internship</Trans>
					</option>
					<option value="entry">
						<Trans>Entry</Trans>
					</option>
					<option value="mid">
						<Trans>Mid-level</Trans>
					</option>
					<option value="senior">
						<Trans>Senior</Trans>
					</option>
					<option value="staff">
						<Trans>Staff</Trans>
					</option>
					<option value="lead">
						<Trans>Lead</Trans>
					</option>
					<option value="executive">
						<Trans>Executive</Trans>
					</option>
				</select>
			</form>
			{selected.length > 0 && (
				<div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2">
					<span className="me-1 text-xs font-medium text-ink-2">{t`${selected.length} selected`}</span>
					<Button size="sm" disabled={bulkPending} onClick={() => void bulk("save")}>
						<Trans>Save selected jobs</Trans>
					</Button>
					<Button size="sm" variant="ghost" disabled={bulkPending} onClick={() => void bulk("dismiss")}>
						<Trans>Dismiss selected jobs</Trans>
					</Button>
				</div>
			)}
			{jobs.isError ? (
				<CareerLoadError onRetry={() => void jobs.refetch()} />
			) : jobs.isPending ? (
				<p className="text-sm text-ink-3">
					<Trans>Loading jobs…</Trans>
				</p>
			) : jobs.data.length === 0 ? (
				<p className="text-sm text-ink-3">
					<Trans>No matching jobs yet. Update your preferences or check back after the next discovery scan.</Trans>
				</p>
			) : (
				<List>
					{visibleJobs.map((job) => {
						const isFocused = focusedJobId === job.id;
						const isOpen = open === job.id;
						return (
							<ListRow
								key={job.id}
								id={`discover-job-${job.id}`}
								className={cn(isFocused && "rounded-lg bg-accent-soft/35 px-3")}
								leading={<IconTile>{getInitials(job.company)}</IconTile>}
							>
								<div className="min-w-0 flex-1 py-2">
									<div className="flex flex-wrap items-center gap-3">
										<input
											type="checkbox"
											aria-label={t`Select ${job.title}`}
											checked={selected.includes(job.id)}
											onChange={() =>
												setSelected((ids) =>
													ids.includes(job.id) ? ids.filter((id) => id !== job.id) : [...ids, job.id],
												)
											}
										/>
										<h3 className="font-medium text-ink">
											<button
												type="button"
												aria-expanded={isOpen}
												className="text-start hover:underline"
												onClick={() => {
													setOpen(isOpen ? null : job.id);
													void client.jobFeed
														.markSeen({ ids: [job.id] })
														.then(refresh)
														.catch(() => undefined);
												}}
											>
												{job.title}
											</button>
										</h3>
										{job.newToday && job.unseen ? (
											<span className="rounded-full bg-accent-soft px-2 py-0.5 text-xs font-medium text-accent-text">
												<Trans>New</Trans>
											</span>
										) : null}
									</div>
									<p className="mt-0.5 text-sm text-ink-3">
										{[
											job.company,
											job.location || (job.isRemote ? t`Remote` : null),
											job.currency && (job.salaryMax ?? job.salaryMin) !== null
												? t`${job.currency} ${job.salaryMin ?? "?"}–${job.salaryMax ?? "?"} / year`
												: null,
											formatJobSource(job.source),
										]
											.filter(Boolean)
											.join(" · ")}
									</p>
									<p className="mt-1 text-[13px]/[18px] text-ink-2">{buildOpportunityRationale(job)}</p>
									{isOpen && (
										<div className="mt-2 space-y-1 rounded-lg bg-sunken/60 p-3">
											{job.description ? (
												<p className="line-clamp-4 text-[13px]/[19px] text-ink-2">{job.description}</p>
											) : null}
											{job.availability === "unknown" && (
												<p className="text-sm text-ink-3">
													<Trans>Availability not confirmed</Trans>
												</p>
											)}
											{job.discoveredVia && (
												<p className="text-sm text-ink-3">{t`Found through ${job.discoveredVia}`}</p>
											)}
											{job.lastCheckedAt && (
												<p className="text-sm text-ink-3">{t`Posting checked ${new Date(job.lastCheckedAt).toLocaleDateString()}`}</p>
											)}
											{job.unknowns?.includes("salary") && (
												<p className="text-sm text-ink-3">
													<Trans>Salary not listed</Trans>
												</p>
											)}
											{job.unknowns?.includes("office") && (
												<p className="text-sm text-ink-3">
													<Trans>Workplace not stated</Trans>
												</p>
											)}
											{job.matches.length > 0 && (
												<p className="pt-0.5 text-sm text-accent-text">
													<Trans>Matches: {job.matches.join(" · ")}</Trans>
												</p>
											)}
										</div>
									)}
									<div className="mt-2.5 flex flex-wrap gap-2">
										<Button size="sm" disabled={tailor.isPending} onClick={() => tailor.mutate({ id: job.id })}>
											<Trans>Save job</Trans>
										</Button>
										<Button
											size="sm"
											variant="ghost"
											nativeButton={false}
											render={<a href={job.applyUrl} target="_blank" rel="noopener noreferrer" />}
										>
											<Trans>Read posting</Trans>
										</Button>
										<Button
											size="sm"
											variant="ghost"
											disabled={dismiss.isPending}
											onClick={() => dismiss.mutate({ id: job.id })}
										>
											<Trans>Not for me</Trans>
										</Button>
									</div>
								</div>
							</ListRow>
						);
					})}
				</List>
			)}
			{!defaultExpanded && jobs.data && jobs.data.length > 3 && (
				<Button variant="ghost" onClick={() => setExpanded(!expanded)}>
					{expanded ? <Trans>Show fewer</Trans> : <Trans>See all</Trans>}
				</Button>
			)}
		</section>
	);
}
