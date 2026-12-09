import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { BrandIcon } from "@reactive-resume/ui/components/brand-icon";
import { LanguageDoorway } from "./sections";
import { CtaLink, SignInLink } from "./ui";

type LandingHeaderProps = { story?: boolean };

export function LandingHeader({ story = true }: LandingHeaderProps) {
	return (
		<header className="sticky top-0 z-70 border-b border-line bg-bg/95 backdrop-blur-sm">
			<div className="mx-auto flex min-h-20 max-w-7xl items-center gap-3 px-5 sm:px-8">
				<a href="/" className="flex shrink-0 items-center gap-2.5 text-lg font-semibold tracking-tight">
					<BrandIcon variant="icon" alt="" className="size-10" />
					<span className="max-[380px]:sr-only">Reactive Apply</span>
				</a>
				<nav aria-label={t`Site`} className="ms-auto hidden items-center gap-7 text-sm text-ink-2 lg:flex">
					<a href={story ? "#how-it-works" : "/#how-it-works"} className="hover:text-accent-text">
						<Trans>How it works</Trans>
					</a>
					<a href={story ? "#email" : "/#email"} className="hover:text-accent-text">
						<Trans>Email integration</Trans>
					</a>
					<a href={story ? "#credits" : "/#credits"} className="hover:text-accent-text">
						<Trans>Built on Reactive Resume</Trans>
					</a>
				</nav>
				<div className="ms-auto flex items-center gap-2 lg:ms-4">
					<LanguageDoorway story={false} className="hidden p-2 sm:inline-flex" nameClassName="sr-only" />
					<SignInLink />
					<CtaLink size="header" />
				</div>
			</div>
		</header>
	);
}
