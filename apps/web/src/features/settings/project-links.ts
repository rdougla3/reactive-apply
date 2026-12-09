import type { IconName } from "@reactive-resume/ui/components/icon";
import { t } from "@lingui/core/macro";

/** The project's own pages, under Settings on desktop and as rows on the phone's Settings root. */
export const getProjectLinks = (): { href: string; label: string; icon: IconName }[] => [
	{ href: "https://docs.rxresu.me", label: t`Upstream docs`, icon: "book-open" },
	{ href: "https://github.com/rdougla3/reactive-apply", label: t`Source`, icon: "code" },
	{ href: "https://github.com/rdougla3/reactive-apply/issues", label: t`Report a bug`, icon: "bug" },
	{ href: "https://opencollective.com/reactive-resume/donate", label: t`Support Reactive Resume`, icon: "hand-heart" },
	{ href: "https://github.com/reactive-resume/reactive-resume", label: t`Based on Reactive Resume`, icon: "code" },
];
