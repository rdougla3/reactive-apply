import { t } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { legacyDocumentsSearch } from "./-documents-search";
import { Page, PageBody, RootHeader } from "@/components/calm/page";
import { PhoneHeaderActions } from "@/components/layout/phone-header-actions";
import { applicationsListQueryOptions } from "@/features/applications/queries";
import { useOverlayHistory } from "@/features/career/hooks";
import { useCareerTime, useNow, ZoneNamedOnPage } from "@/features/career/shared";
import { TodayPage, TodayTimezoneNote } from "@/features/career/today";
import { orpc } from "@/libs/orpc/client";
import { getPageTitle } from "@/libs/seo";

const TODAY_LOADER_WAIT_MS = 600;

export const Route = createFileRoute("/dashboard/")({
	head: () => ({ meta: [{ title: getPageTitle(t`Today`) }] }),
	validateSearch: (search: Record<string, unknown>) => {
		// Never written by this page: only read off old Documents addresses, to send them on.
		const documents = legacyDocumentsSearch(search);
		return {
			// A schedule's id or "new" opens the schedule sheet, as on Career.
			...(typeof search.schedule === "string" && search.schedule ? { schedule: search.schedule } : {}),
			...(documents ? { documents } : {}),
		};
	},
	beforeLoad: ({ search }) => {
		if (search.documents) throw redirect({ to: "/dashboard/documents", search: search.documents, replace: true });
	},
	loader: async ({ context }) => {
		const queries = [
			context.queryClient.ensureQueryData(orpc.career.notifications.queryOptions({ input: {} })),
			context.queryClient.ensureQueryData(orpc.documents.list.queryOptions({ input: { sort: "edited", limit: 2 } })),
			context.queryClient.ensureQueryData(applicationsListQueryOptions()),
			...(orpc.jobFeed?.recommended
				? [context.queryClient.ensureQueryData(orpc.jobFeed.recommended.queryOptions({ input: { limit: 6 } }))]
				: []),
		];
		await Promise.race([
			Promise.allSettled(queries),
			new Promise((resolve) => setTimeout(resolve, TODAY_LOADER_WAIT_MS)),
		]);
	},
	component: RouteComponent,
});

function RouteComponent() {
	const { i18n } = useLingui();
	const { schedule } = Route.useSearch();
	const navigate = Route.useNavigate();
	const overlay = useOverlayHistory();
	const { timeZone } = useCareerTime();
	const now = useNow();
	const onScheduleChange = (next: string | undefined) => {
		if (!next) return overlay.close(() => void navigate({ search: {}, replace: true }));
		if (!schedule) overlay.open();
		void navigate({ search: { schedule: next }, replace: Boolean(schedule) });
	};

	return (
		<Page>
			<PageBody>
				<RootHeader
					title={<Trans>Today</Trans>}
					subtitle={
						<>
							{i18n.date(now, { weekday: "long", day: "numeric", month: "long", timeZone })}
							<TodayTimezoneNote />
						</>
					}
					actions={<PhoneHeaderActions />}
				/>
				<ZoneNamedOnPage>
					<TodayPage schedule={schedule} onScheduleChange={onScheduleChange} />
				</ZoneNamedOnPage>
			</PageBody>
		</Page>
	);
}
