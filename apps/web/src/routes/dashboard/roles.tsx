import { t } from "@lingui/core/macro";
import { createFileRoute } from "@tanstack/react-router";
import z from "zod";
import { RolesPage } from "@/features/job-feed/roles-page";
import { orpc } from "@/libs/orpc/client";
import { getPageTitle } from "@/libs/seo";

const ROLES_LOADER_WAIT_MS = 600;

export const rolesSearchSchema = z.object({
	job: z.string().min(1).optional().catch(undefined),
	q: z.string().min(1).optional().catch(undefined),
});

export const Route = createFileRoute("/dashboard/roles")({
	head: () => ({ meta: [{ title: getPageTitle(t`Roles`) }] }),
	validateSearch: rolesSearchSchema,
	loaderDeps: ({ search }) => ({ q: search.q }),
	loader: async ({ context, deps }) => {
		const queries = [
			context.queryClient.ensureQueryData(orpc.career.profile.queryOptions()),
			...(orpc.jobFeed?.recommended
				? [
						context.queryClient.ensureQueryData(
							orpc.jobFeed.recommended.queryOptions({
								input: { limit: 30, ...(deps.q ? { query: deps.q } : {}) },
							}),
						),
					]
				: []),
			...(orpc.jobFeed?.status
				? [context.queryClient.ensureQueryData(orpc.jobFeed.status.queryOptions({ input: {} }))]
				: []),
		];
		await Promise.race([
			Promise.allSettled(queries),
			new Promise((resolve) => setTimeout(resolve, ROLES_LOADER_WAIT_MS)),
		]);
	},
	component: RouteComponent,
});

function RouteComponent() {
	const { job, q } = Route.useSearch();
	return <RolesPage job={job} q={q} />;
}
