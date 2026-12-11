import { t } from "@lingui/core/macro";
import { createFileRoute } from "@tanstack/react-router";
import z from "zod";
import { DiscoverPage } from "@/features/job-feed/discover-page";
import { getPageTitle } from "@/libs/seo";

const discoverSearchSchema = z.object({
	job: z.string().min(1).optional().catch(undefined),
	q: z.string().min(1).optional().catch(undefined),
});

export const Route = createFileRoute("/dashboard/discover")({
	head: () => ({ meta: [{ title: getPageTitle(t`Discover`) }] }),
	validateSearch: discoverSearchSchema,
	component: RouteComponent,
});

function RouteComponent() {
	const { job, q } = Route.useSearch();
	return <DiscoverPage job={job} q={q} />;
}
