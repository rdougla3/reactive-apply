import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { BrandIcon } from "@reactive-resume/ui/components/brand-icon";
import { CHROME_EXTENSION_URL } from "@/features/applications/capture";

type LandingFooterProps = { story?: boolean };

export function LandingFooter({ story = true }: LandingFooterProps) {
	return (
		<footer id="credits" className="border-t border-line bg-bg px-5 py-12 text-ink sm:px-8">
			<div className="mx-auto grid max-w-6xl gap-8 md:grid-cols-[1fr_1.6fr]">
				<div>
					<a href="/" className="flex w-fit items-center gap-2.5 text-base font-semibold">
						<BrandIcon variant="icon" alt="" className="size-8 shrink-0" />
						Reactive Apply
					</a>
					<p className="mt-2.5 max-w-sm text-sm leading-6 text-ink-2">
						<Trans>
							Job discovery, one-page application packets, inbox tracking, and interview preparation in one workspace.
						</Trans>
					</p>
					<p className="mt-2.5 font-mono text-xs text-ink-3">v{__APP_VERSION__} · MIT</p>
				</div>

				<div className="space-y-4 text-sm leading-6 text-ink-2">
					<p>
						<Trans>
							Built on{" "}
							<a
								href="https://github.com/reactive-resume/reactive-resume"
								className="font-medium text-accent-text underline underline-offset-4 hover:text-accent-hover"
							>
								Reactive Resume
							</a>{" "}
							by{" "}
							<a
								href="https://github.com/AmruthPillai"
								className="font-medium text-accent-text underline underline-offset-4 hover:text-accent-hover"
							>
								Amruth Pillai
							</a>{" "}
							and its open-source contributors.
						</Trans>
					</p>

					<nav aria-label={t`Footer`} className="flex flex-wrap gap-x-5 gap-y-2 text-ink-2">
						{!story && (
							<a href="/#how-it-works" className="underline underline-offset-4 hover:text-ink">
								<Trans>How it works</Trans>
							</a>
						)}
						<a href="/resume-templates" className="underline underline-offset-4 hover:text-ink">
							<Trans>Templates</Trans>
						</a>
						<a href="/ats-checker" className="underline underline-offset-4 hover:text-ink">
							<Trans>ATS checker</Trans>
						</a>
						<a
							href={CHROME_EXTENSION_URL}
							target="_blank"
							rel="noreferrer"
							className="underline underline-offset-4 hover:text-ink"
						>
							<Trans>Chrome extension</Trans>
						</a>
						<a
							href="https://github.com/rdougla3/reactive-apply"
							className="underline underline-offset-4 hover:text-ink"
						>
							<Trans>Reactive Apply source</Trans>
						</a>
						<a
							href="https://github.com/reactive-resume/reactive-resume"
							className="underline underline-offset-4 hover:text-ink"
						>
							<Trans>Original project</Trans>
						</a>
						<a
							href="https://github.com/reactive-resume/reactive-resume/blob/main/LICENSE"
							className="underline underline-offset-4 hover:text-ink"
						>
							<Trans>MIT License</Trans>
						</a>
						<a
							href="https://opencollective.com/reactive-resume/donate"
							className="underline underline-offset-4 hover:text-ink"
						>
							<Trans>Support Reactive Resume</Trans>
						</a>
						<a href="/privacy" className="underline underline-offset-4 hover:text-ink">
							<Trans>Privacy policy</Trans>
						</a>
						<a href="/terms" className="underline underline-offset-4 hover:text-ink">
							<Trans>Terms of Service</Trans>
						</a>
					</nav>
				</div>
			</div>
		</footer>
	);
}
