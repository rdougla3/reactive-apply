import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "@reactive-resume/ui/components/button";
import { EmptyState } from "@reactive-resume/ui/components/empty-state";
import { Icon } from "@reactive-resume/ui/components/icon";
import { Skeleton } from "@reactive-resume/ui/components/skeleton";
import { toast } from "@reactive-resume/ui/components/toast";
import { getInitials } from "@reactive-resume/utils/string";
import { cn } from "@reactive-resume/utils/style";
import {
	buildOpportunityRationale,
	formatJobSource,
	formatSalaryShort,
	formatWorkplaceLabel,
	getOpportunityBadge,
	shouldShowOpportunityBadge,
} from "./format";
import { SectionHeading } from "@/components/calm/section-heading";
import { CareerLoadError } from "@/features/career/load-state";
import { getAccountGeneration } from "@/libs/auth/account-scope";
import { toastError } from "@/libs/error-message";
import { orpc } from "@/libs/orpc/client";

type OpportunitiesSectionProps = {
	/** Hide the section when there are no matching jobs (e.g. during first-run setup). */
	hideWhenEmpty?: boolean;
};

export function OpportunitiesSection({ hideWhenEmpty = false }: OpportunitiesSectionProps) {
	const cache = useQueryClient();
	const navigate = useNavigate();
	const [savedMap, setSavedMap] = useState<Record<string, string>>({});

	const baseOptions = orpc.jobFeed?.recommended?.queryOptions({ input: { limit: 6 } });
	const jobs = useQuery(
		baseOptions
			? {
					...baseOptions,
					placeholderData: (previousData) => {
						if (previousData) return previousData;
						const rolesCached = orpc.jobFeed?.recommended?.queryKey
							? cache.getQueryData(orpc.jobFeed.recommended.queryKey({ input: { limit: 30 } }))
							: undefined;
						return rolesCached ? rolesCached.slice(0, 6) : undefined;
					},
				}
			: {
					queryKey: ["jobFeed", "recommended", "today"],
					queryFn: () => Promise.resolve([]),
					enabled: false,
				},
	);

	const refresh = async () => {
		await Promise.all([
			cache.invalidateQueries({ queryKey: orpc.jobFeed?.key?.() ?? ["jobFeed"] }),
			cache.invalidateQueries({ queryKey: orpc.applications?.key?.() ?? ["applications"] }),
			...(orpc.documents?.key ? [cache.invalidateQueries({ queryKey: orpc.documents.key() })] : []),
			...(orpc.resume?.key ? [cache.invalidateQueries({ queryKey: orpc.resume.key() })] : []),
			...(orpc.linkHub?.key ? [cache.invalidateQueries({ queryKey: orpc.linkHub.key() })] : []),
		]);
	};

	const tailor = useMutation({
		...orpc.jobFeed?.tailor?.mutationOptions(),
		onMutate: () => getAccountGeneration(),
		onSuccess: async ({ applicationId }, _input, generation) => {
			if (generation !== getAccountGeneration()) return;
			await refresh();
			if (generation !== getAccountGeneration()) return;
			await navigate({
				to: "/dashboard/applications/$applicationId/{-$tab}",
				params: { applicationId, tab: "apply" },
			});
		},
		onError: (error) => toastError(error, t`Couldn't save this job. Refresh the feed and try again.`),
	});

	const bookmark = useMutation({
		...orpc.jobFeed?.tailor?.mutationOptions(),
		onMutate: () => getAccountGeneration(),
		onSuccess: async ({ applicationId }, { id }, generation) => {
			if (generation !== getAccountGeneration()) return;
			setSavedMap((current) => ({ ...current, [id]: applicationId }));
			await refresh();
			if (generation !== getAccountGeneration()) return;
			toast.add({
				description: t`Saved to Applications`,
				actionProps: {
					children: t`Open`,
					onClick: () => {
						if (generation === getAccountGeneration()) {
							void navigate({
								to: "/dashboard/applications/$applicationId/{-$tab}",
								params: { applicationId, tab: "apply" },
							});
						}
					},
				},
			});
		},
		onError: (error) => toastError(error, t`Couldn't save this job. Refresh the feed and try again.`),
	});

	const newCount = jobs.data?.filter((job) => job.unseen && job.newToday).length ?? 0;
	const featured = (jobs.data ?? []).slice(0, 3);
	const showBadges = shouldShowOpportunityBadge(featured);

	if (hideWhenEmpty && !jobs.isPending && !(jobs.isError && !jobs.data) && featured.length === 0) return null;

	return (
		<section id="new-roles" aria-labelledby="opportunities-heading">
			<SectionHeading
				id="opportunities-heading"
				note={newCount > 0 ? t`${i18n.number(newCount)} new` : undefined}
				action={
					<Link to="/dashboard/roles" className="inline-flex items-center gap-1 hover:underline">
						<Trans>Explore in Roles</Trans>
						<Icon name="arrow-right" size={15} />
					</Link>
				}
			>
				<Trans>Opportunities for you</Trans>
			</SectionHeading>
			<p className="-mt-1 pb-4 text-sm text-ink-3">
				<Trans>Curated roles that match your experience, goals, and preferences.</Trans>
			</p>

			{jobs.isError && !jobs.data ? (
				<CareerLoadError onRetry={() => void jobs.refetch()} />
			) : jobs.isPending ? (
				<div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
					<Skeleton className="h-56 rounded-xl" />
					<Skeleton className="h-56 rounded-xl" />
					<Skeleton className="h-56 rounded-xl max-xl:hidden" />
				</div>
			) : featured.length === 0 ? (
				<div className="rounded-xl border border-line bg-surface p-5">
					<EmptyState
						variant="compact"
						title={<Trans>No matching jobs yet</Trans>}
						description={<Trans>Set your target roles and preferences, or browse incoming postings in Roles.</Trans>}
						action={
							<div className="flex flex-wrap items-center gap-2">
								<Button
									size="sm"
									variant="secondary"
									nativeButton={false}
									render={<Link to="/dashboard/career/knowledge/preferences" />}
								>
									<Trans>Set preferences</Trans>
								</Button>
								<Button size="sm" variant="ghost" nativeButton={false} render={<Link to="/dashboard/roles" />}>
									<Trans>Open Roles</Trans>
								</Button>
							</div>
						}
					/>
				</div>
			) : (
				<div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
					{featured.map((job) => {
						const badge = getOpportunityBadge(job);
						const savedApplicationId = savedMap[job.id];
						const isSaved = Boolean(savedApplicationId);
						const salary = formatSalaryShort(job);
						const source = formatJobSource(job.source);
						const workplace = formatWorkplaceLabel(job);

						return (
							<article
								key={job.id}
								className="@container flex flex-col justify-between rounded-xl border border-line bg-surface p-5 transition-colors duration-quick hover:border-line-2"
							>
								<div>
									<div className="flex items-start justify-between gap-2">
										{showBadges ? (
											<span className="inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-2.5 py-0.5 text-xs font-medium text-accent-text">
												<Icon name={badge.kind === "new" ? "plus" : "target"} size={13} />
												{badge.label}
											</span>
										) : (
											<div className="flex min-w-0 items-center gap-2 text-sm font-medium text-ink-2">
												<span
													aria-hidden="true"
													className="grid size-6 shrink-0 place-items-center rounded-xs bg-sunken font-mono text-[11px] font-medium text-ink-2"
												>
													{getInitials(job.company)}
												</span>
												<span className="truncate">{job.company}</span>
											</div>
										)}
										<Button
											type="button"
											size="icon-sm"
											variant="ghost"
											aria-label={isSaved ? t`Open saved job` : t`Save ${job.title}`}
											className={cn(
												"shrink-0",
												isSaved ? "text-accent-text hover:text-accent-text" : "text-ink-3 hover:text-ink",
											)}
											disabled={bookmark.isPending}
											onClick={() => {
												if (savedApplicationId) {
													void navigate({
														to: "/dashboard/applications/$applicationId/{-$tab}",
														params: { applicationId: savedApplicationId, tab: "apply" },
													});
													return;
												}
												bookmark.mutate({ id: job.id });
											}}
										>
											<Icon name="bookmark-simple" filled={isSaved} size={18} />
										</Button>
									</div>

									<h3 className="mt-2.5 line-clamp-2 font-display text-[21px]/[27px] font-normal text-ink">
										<Link
											to="/dashboard/roles"
											search={{ job: job.id }}
											className="hover:text-accent-text hover:underline"
										>
											{job.title}
										</Link>
									</h3>

									{showBadges && (
										<div className="mt-2 flex items-center gap-2 text-sm font-medium text-ink-2">
											<span
												aria-hidden="true"
												className="grid size-6 shrink-0 place-items-center rounded-xs bg-sunken font-mono text-[11px] font-medium text-ink-2"
											>
												{getInitials(job.company)}
											</span>
											<span className="truncate">{job.company}</span>
										</div>
									)}

									<p className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-ink-3">
										<Icon name={job.isRemote ? "desktop" : "map-pin"} size={14} className="shrink-0 text-ink-3" />
										<span>{workplace}</span>
										<span aria-hidden="true">·</span>
										<span>{t`From ${source}`}</span>
										{salary ? (
											<>
												<span aria-hidden="true">·</span>
												<span>{salary}</span>
											</>
										) : null}
									</p>

									<p className="mt-3 line-clamp-2 text-[13px]/[19px] text-ink-2">{buildOpportunityRationale(job)}</p>
								</div>

								<footer className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
									<Link
										to="/dashboard/roles"
										search={{ job: job.id }}
										className="touch-target relative text-sm font-medium text-ink-2 transition-colors duration-quick hover:text-ink hover:underline"
									>
										<Trans>View posting</Trans>
									</Link>
									<Button
										size="sm"
										variant="secondary"
										className="shrink-0 border-transparent bg-accent-soft text-accent-text hover:bg-accent-soft/80"
										disabled={tailor.isPending}
										onClick={() => tailor.mutate({ id: job.id })}
									>
										<Icon name="pencil-simple" size={14} />
										<Trans>Tailor & draft</Trans>
									</Button>
								</footer>
							</article>
						);
					})}
				</div>
			)}
		</section>
	);
}
