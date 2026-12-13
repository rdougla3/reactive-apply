import { t } from "@lingui/core/macro";
import { createFileRoute } from "@tanstack/react-router";
import { LinkHubSettings } from "@/features/settings/link-hub";
import { getPageTitle } from "@/libs/seo";

export const Route = createFileRoute("/dashboard/settings/link-hub")({
	head: () => ({ meta: [{ title: getPageTitle(t`Link Hub`) }] }),
	component: LinkHubSettings,
});
