import { Trans } from "@lingui/react/macro";
import { BrandIcon } from "@reactive-resume/ui/components/brand-icon";

type LandingFooterProps = { story?: boolean };
export function LandingFooter({ story = true }: LandingFooterProps) {
	return (
		<footer id="credits" className="border-t border-line bg-bg px-5 py-12 text-ink sm:px-8">
			<div className="mx-auto grid max-w-7xl gap-8 md:grid-cols-[1fr_2fr]">
				<div>
					<a href="/" className="flex w-fit items-center gap-2.5 text-lg font-semibold">
						<BrandIcon variant="icon" alt="" className="size-10" />
						Reactive Apply
					</a>
					<p className="mt-3 max-w-sm text-sm leading-6 text-ink-2">
						<Trans>
							End-to-end job discovery, one-page resume fitting, combined cover letter packets, referral link tracking,
							and automated inbox pipeline updates.
						</Trans>
					</p>
					<p className="mt-3 font-mono text-xs text-ink-3">v{__APP_VERSION__} · MIT</p>
				</div>
				<div className="space-y-4 text-sm leading-6 text-ink-2">
					<p>
						<Trans>
							Reactive Apply is an independent fork of{" "}
							<a
								href="https://github.com/reactive-resume/reactive-resume"
								className="font-semibold text-accent-text underline underline-offset-4"
							>
								Reactive Resume
							</a>
							, created by{" "}
							<a href="https://github.com/AmruthPillai" className="text-accent-text underline underline-offset-4">
								Amruth Pillai
							</a>{" "}
							and developed with its open-source contributors.
						</Trans>
					</p>
					<p>
						<Trans>
							The structured resume builder, print templates, ATS readability checker, and interview workspace come from
							their foundation. Reactive Apply extends that platform with ATS and JobSpy discovery feeds, Forme WASM
							one-page excerpt fitting, two-page submission PDFs, Hosted Link Hub open tracking, browser extension
							clipping, and read-only Gmail or IMAP pipeline automation.
						</Trans>
					</p>
					<nav className="flex flex-wrap gap-x-6 gap-y-2">
						<a href="https://github.com/rdougla3/reactive-apply" className="underline underline-offset-4">
							<Trans>Reactive Apply source</Trans>
						</a>
						<a href="https://github.com/reactive-resume/reactive-resume" className="underline underline-offset-4">
							<Trans>Original project</Trans>
						</a>
						<a
							href="https://github.com/reactive-resume/reactive-resume/blob/main/LICENSE"
							className="underline underline-offset-4"
						>
							<Trans>MIT License</Trans>
						</a>
						<a href="https://opencollective.com/reactive-resume/donate" className="underline underline-offset-4">
							<Trans>Support Reactive Resume</Trans>
						</a>
						<a href="/resume-templates" className="underline underline-offset-4">
							<Trans>Templates</Trans>
						</a>
						<a href="/ats-checker" className="underline underline-offset-4">
							<Trans>ATS checker</Trans>
						</a>
						<a href="/privacy" className="underline underline-offset-4">
							<Trans>Privacy policy</Trans>
						</a>
						<a href="/terms" className="underline underline-offset-4">
							<Trans>Terms of Service</Trans>
						</a>
						{!story && (
							<a href="/#how-it-works" className="underline underline-offset-4">
								<Trans>Workflow tutorial</Trans>
							</a>
						)}
					</nav>
				</div>
			</div>
		</footer>
	);
}
