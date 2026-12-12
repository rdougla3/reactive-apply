import { t } from "@lingui/core/macro";
import { createFileRoute } from "@tanstack/react-router";
import z from "zod";
import { RolesPage } from "@/features/job-feed/roles-page";
import { getPageTitle } from "@/libs/seo";

export const rolesSearchSchema = z.object({
	job: z.string().min(1).optional().catch(undefined),
	q: z.string().min(1).optional().catch(undefined),
});

export const Route = createFileRoute("/dashboard/roles")({
	head: () => ({ meta: [{ title: getPageTitle(t`Roles`) }] }),
	validateSearch: rolesSearchSchema,
	component: RouteComponent,
});

function RouteComponent() {
	const { job, q } = Route.useSearch();
	return <RolesPage job={job} q={q} />;
}
