import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { BrandIcon } from "@reactive-resume/ui/components/brand-icon";
import { LanguageDoorway } from "./sections";
import { CtaLink, SignInLink } from "./ui";

type LandingHeaderProps = { story?: boolean };

export function LandingHeader({ story = true }: LandingHeaderProps) {
	return (
		<header className="sticky top-0 z-70 border-b border-line bg-bg/95 backdrop-blur-sm">
			<div className="mx-auto flex min-h-18 max-w-7xl items-center gap-3 px-5 sm:px-8">
				<a href="/" className="flex shrink-0 items-center gap-2.5 text-lg font-semibold tracking-tight">
					<BrandIcon variant="icon" alt="" className="size-9" />
					<span className="max-[380px]:sr-only">Reactive Apply</span>
				</a>
				<nav aria-label={t`Site`} className="ms-6 hidden items-center gap-6 text-sm font-medium text-ink-2 xl:flex">
					<a href={story ? "#how-it-works" : "/#how-it-works"} className="transition-colors hover:text-ink">
						<Trans>Workflow tutorial</Trans>
					</a>
					<a href={story ? "#enhancements" : "/#enhancements"} className="transition-colors hover:text-ink">
						<Trans>Reactive Apply features</Trans>
					</a>
					<a href={story ? "#foundation" : "/#foundation"} className="transition-colors hover:text-ink">
						<Trans>Base platform</Trans>
					</a>
					<Link to="/resume-templates" className="transition-colors hover:text-ink">
						<Trans>Templates</Trans>
					</Link>
					<Link to="/ats-checker" className="transition-colors hover:text-ink">
						<Trans>ATS checker</Trans>
					</Link>
				</nav>
				<div className="ms-auto flex items-center gap-2">
					<LanguageDoorway story={false} className="hidden p-2 sm:inline-flex" nameClassName="sr-only" />
					<SignInLink />
					<CtaLink size="header" />
				</div>
			</div>
		</header>
	);
}
