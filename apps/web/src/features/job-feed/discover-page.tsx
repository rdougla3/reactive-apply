import { i18n } from "@lingui/core";
import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Button } from "@reactive-resume/ui/components/button";
import { Icon } from "@reactive-resume/ui/components/icon";
import { Skeleton } from "@reactive-resume/ui/components/skeleton";
import { RecommendedFeed } from "./recommended-feed";
import { Page, PageBody, RootHeader } from "@/components/calm/page";
import { PhoneHeaderActions } from "@/components/layout/phone-header-actions";
import { useShortcutsPage } from "@/features/keyboard-shortcuts/store";
import { orpc } from "@/libs/orpc/client";

export type DiscoverPageProps = {
	job?: string | undefined;
	q?: string | undefined;
};

export function DiscoverPage({ job, q }: DiscoverPageProps) {
	useShortcutsPage(t`Discover`);

	return (
		<Page>
			<PageBody>
				<RootHeader
					title={<Trans>Discover</Trans>}
					subtitle={
						<Trans>Roles collected from tracked boards and scheduled web discovery, matched to your preferences.</Trans>
					}
					actions={
						<>
							<Button
								size="sm"
								variant="secondary"
								className="max-sm:hidden"
								nativeButton={false}
								render={<Link to="/dashboard/career/knowledge/preferences" />}
							>
								<Icon name="target" size={16} />
								<Trans>Role preferences</Trans>
							</Button>
							<PhoneHeaderActions />
						</>
					}
				/>
				<RolePreferencesBanner />
				<RecommendedFeed focusedJobId={job} initialQuery={q} defaultExpanded />
			</PageBody>
		</Page>
	);
}

function RolePreferencesBanner() {
	const profile = useQuery(orpc.career.profile.queryOptions());
	const schedules = useQuery(
		orpc.career?.schedules?.queryOptions({ input: {} }) ?? {
			queryKey: ["career", "schedules"],
			queryFn: () => Promise.resolve([]),
			enabled: false,
		},
	);

	if (profile.isPending) {
		return <Skeleton className="mt-5 h-24 rounded-xl" />;
	}

	const data = profile.data;
	const roles = data?.targetRoles ?? [];
	const locations = data?.locations ?? [];
	const maxOfficeDays = data?.maxOfficeDays ?? null;
	const minBase = data?.minBase ?? { amount: null, currency: "USD", period: "year" as const };
	const excludedCount = data?.excludedKeywords?.length ?? 0;
	const boardsCount = data?.trackedAtsBoards?.length ?? 0;
	const discoverySchedule = schedules.data?.find((item) => item.kind === "discovery");

	const hasAnyCriteria =
		roles.length > 0 ||
		locations.length > 0 ||
		maxOfficeDays !== null ||
		minBase.amount !== null ||
		excludedCount > 0 ||
		boardsCount > 0;

	const workplaceChip =
		maxOfficeDays === 0
			? t`Remote only`
			: maxOfficeDays !== null
				? plural(maxOfficeDays, { one: "Up to # day in office", other: "Up to # days in office" })
				: null;

	const salaryChip = minBase.amount !== null ? `${minBase.currency} ${i18n.number(minBase.amount)}+` : null;

	return (
		<section
			aria-labelledby="discover-preferences-heading"
			className="mt-5 rounded-xl border border-line bg-surface p-4 sm:p-5"
		>
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="min-w-0 flex-1">
					<div className="flex items-center gap-2">
						<Icon name="target" size={18} className="text-accent-text" />
						<h2 id="discover-preferences-heading" className="t-label text-ink">
							<Trans>What you're looking for</Trans>
						</h2>
					</div>
					{hasAnyCriteria ? (
						<div className="mt-2.5 flex flex-wrap items-center gap-1.5">
							{roles.map((role) => (
								<span
									key={`role:${role}`}
									className="inline-flex items-center rounded-sm bg-accent-soft px-2.5 py-1 text-xs font-medium text-accent-text"
								>
									{role}
								</span>
							))}
							{workplaceChip ? (
								<span className="inline-flex items-center rounded-sm border border-line bg-bg px-2.5 py-1 text-xs text-ink-2">
									{workplaceChip}
								</span>
							) : null}
							{locations.map((place) => (
								<span
									key={`loc:${place}`}
									className="inline-flex items-center rounded-sm border border-line bg-bg px-2.5 py-1 text-xs text-ink-2"
								>
									{place}
								</span>
							))}
							{salaryChip ? (
								<span className="inline-flex items-center rounded-sm border border-line bg-bg px-2.5 py-1 text-xs text-ink-2">
									{salaryChip}
								</span>
							) : null}
							{excludedCount > 0 ? (
								<span className="inline-flex items-center rounded-sm border border-line bg-bg px-2.5 py-1 text-xs text-ink-3">
									{plural(excludedCount, { one: "# excluded keyword", other: "# excluded keywords" })}
								</span>
							) : null}
							{boardsCount > 0 ? (
								<span className="inline-flex items-center rounded-sm border border-line bg-bg px-2.5 py-1 text-xs text-ink-3">
									{plural(boardsCount, { one: "# tracked board", other: "# tracked boards" })}
								</span>
							) : null}
						</div>
					) : (
						<p className="mt-1 text-sm text-ink-2">
							<Trans>
								Add target roles, locations, workplace limits, and minimum pay in Career preferences so Discover ranks
								the best roles first.
							</Trans>
						</p>
					)}
				</div>

				<div className="flex flex-wrap items-center gap-2">
					<Button
						size="sm"
						variant={hasAnyCriteria ? "secondary" : "primary"}
						nativeButton={false}
						render={<Link to="/dashboard/career/knowledge/preferences" />}
					>
						{hasAnyCriteria ? <Trans>Edit preferences</Trans> : <Trans>Set preferences</Trans>}
					</Button>
					<Button size="sm" variant="ghost" nativeButton={false} render={<Link to="/dashboard/settings/preferences" />}>
						<Trans>Discovery filters</Trans>
					</Button>
					<Button size="sm" variant="ghost" nativeButton={false} render={<Link to="/dashboard/career/schedules" />}>
						{discoverySchedule?.enabled ? <Trans>Schedule active</Trans> : <Trans>Schedules</Trans>}
					</Button>
				</div>
			</div>
		</section>
	);
}
