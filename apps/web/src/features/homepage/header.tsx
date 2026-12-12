import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { BrandIcon } from "@reactive-resume/ui/components/brand-icon";
import { LanguageDoorway } from "./sections";
import { CtaLink, PublicThemeToggle, SignInLink } from "./ui";

type LandingHeaderProps = { story?: boolean };

export function LandingHeader({ story = true }: LandingHeaderProps) {
	return (
		<header className="blur-ok:backdrop-blur-sm sticky top-0 z-70 border-b border-line bg-bg/95">
			<div className="mx-auto flex h-16 max-w-6xl items-center gap-2 px-5 sm:px-8">
				<a href="/" className="flex shrink-0 items-center gap-2.5 text-[15px] leading-5 font-semibold text-ink">
					<BrandIcon variant="icon" alt="" className="size-7 shrink-0" />
					<span className="max-[380px]:sr-only">Reactive Apply</span>
				</a>

				<nav aria-label={t`Site`} className="ms-4 hidden items-center gap-1 text-sm font-medium text-ink-2 md:flex">
					<a
						href={story ? "#how-it-works" : "/#how-it-works"}
						className="rounded-md px-3 py-1.5 transition-colors duration-quick hover:bg-hover hover:text-ink"
					>
						<Trans>How it works</Trans>
					</a>
					<a
						href={story ? "#getting-started" : "/#getting-started"}
						className="rounded-md px-3 py-1.5 transition-colors duration-quick hover:bg-hover hover:text-ink"
					>
						<Trans>Getting started</Trans>
					</a>
					<Link
						to="/resume-templates"
						className="rounded-md px-3 py-1.5 transition-colors duration-quick hover:bg-hover hover:text-ink"
					>
						<Trans>Templates</Trans>
					</Link>
					<Link
						to="/ats-checker"
						className="rounded-md px-3 py-1.5 transition-colors duration-quick hover:bg-hover hover:text-ink"
					>
						<Trans>ATS checker</Trans>
					</Link>
				</nav>

				<div className="ms-auto flex items-center gap-1.5">
					<PublicThemeToggle />
					<LanguageDoorway
						story={false}
						className="hidden size-9 items-center justify-center rounded-md text-ink-2 transition-colors duration-quick hover:bg-hover hover:text-ink sm:inline-flex"
						nameClassName="sr-only"
					/>
					<SignInLink />
					<CtaLink size="header" />
				</div>
			</div>
		</header>
	);
}
