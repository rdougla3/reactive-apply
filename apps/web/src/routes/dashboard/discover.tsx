import { createFileRoute, redirect } from "@tanstack/react-router";
import { rolesSearchSchema } from "./roles";

// Roles moved from /dashboard/discover to /dashboard/roles. Keep old links and bookmarks working.
export const Route = createFileRoute("/dashboard/discover")({
	validateSearch: rolesSearchSchema,
	beforeLoad: ({ search }) => {
		throw redirect({ to: "/dashboard/roles", search, replace: true });
	},
});
