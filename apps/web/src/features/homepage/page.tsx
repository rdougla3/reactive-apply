import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Icon } from "@reactive-resume/ui/components/icon";
import { InboxPreview } from "./email-preview";
import { LandingFooter } from "./footer";
import { LandingHeader } from "./header";
import { CtaLink } from "./ui";

/** The fork's public tutorial: email first, then discovery, preparation, and automatic tracking. */
export function Homepage() {
	return (
		<div className="landing overflow-x-clip bg-bg font-ui text-ink">
			<a
				href="#main"
				className="fixed start-4 top-3 z-100 -translate-y-32 rounded-md bg-ink px-4 py-3 text-bg focus:translate-y-0"
			>
				<Trans>Skip to content</Trans>
			</a>
			<LandingHeader />
			<main id="main">
				<section className="mx-auto grid max-w-7xl items-center gap-12 px-5 py-16 sm:px-8 sm:py-24 lg:grid-cols-[1.08fr_1fr] lg:gap-16">
					<div>
						<p className="mb-6 flex items-center gap-2 text-sm font-semibold text-accent-text">
							<span className="size-2 rounded-full bg-accent" />
							<Trans>Your job search, connected</Trans>
						</p>
						<h1 className="max-w-2xl font-display text-[clamp(48px,6vw,82px)] leading-[1.02] tracking-[-.035em]">
							<Trans>
								Your inbox.
								<br />
								<span className="text-accent-text">Your next opportunity.</span>
							</Trans>
						</h1>
						<p className="mt-7 max-w-lg text-lg leading-8 text-ink-2">
							<Trans>
								Connect your email. Discover roles. Let application receipts and employer responses help keep your job
								search up to date.
							</Trans>
						</p>
						<div className="mt-9 flex flex-wrap items-center gap-5">
							<CtaLink size="hero" />
							<a href="#how-it-works" className="flex min-h-11 items-center gap-2 text-sm font-semibold">
								<Trans>Show me how</Trans>
								<Icon name="arrow-down" />
							</a>
						</div>
						<p className="mt-5 text-sm text-ink-3">
							<Trans>Open source. Built on Reactive Resume. You stay in control.</Trans>
						</p>
					</div>
					<InboxPreview />
				</section>
				<section id="how-it-works" className="scroll-mt-24 border-y border-line bg-raised px-5 py-20 sm:px-8">
					<div className="mx-auto max-w-7xl">
						<p className="text-sm font-semibold text-accent-text">
							<Trans>From setup to your next response</Trans>
						</p>
						<h2 className="mt-4 max-w-3xl font-display text-4xl leading-tight sm:text-5xl">
							<Trans>A job search that keeps moving.</Trans>
						</h2>
						<p className="mt-5 max-w-2xl text-lg leading-8 text-ink-2">
							<Trans>
								Start with your mailbox. Reactive Apply connects the jobs you find, the applications you prepare, and
								the replies that come back.
							</Trans>
						</p>
						<div className="mt-12 grid gap-10 md:grid-cols-2 xl:grid-cols-4">
							{[
								{
									number: "01",
									icon: "envelope-simple" as const,
									title: t`Connect your email`,
									body: t`Open Settings → Preferences → Email Sync. Connect Gmail when available, or use an IMAP mailbox with an app password.`,
								},
								{
									number: "02",
									icon: "magnifying-glass" as const,
									title: t`Discover your next role`,
									body: t`Save your target roles, locations, and preferences. Matched jobs arrive in Today, ready for you to review.`,
								},
								{
									number: "03",
									icon: "file-text" as const,
									title: t`Make the application yours`,
									body: t`Choose Tailor & draft to prepare your resume and cover letter in the application workspace. Review them, then apply with the employer.`,
								},
								{
									number: "04",
									icon: "arrows-clockwise" as const,
									title: t`Let the replies update you`,
									body: t`Recognized receipts update matching drafts. Interview invites and assessments surface in Today. Confirm unmatched receipts before adding them.`,
								},
							].map((step) => (
								<article key={step.number}>
									<div className="mb-6 flex items-center gap-3">
										<span className="grid size-12 place-items-center rounded-xl bg-accent-soft text-accent-text">
											<Icon name={step.icon} size={24} />
										</span>
										<span className="font-mono text-sm text-ink-3">{step.number}</span>
									</div>
									<h3 className="text-lg font-semibold">{step.title}</h3>
									<p className="mt-3 text-sm leading-7 text-ink-2">{step.body}</p>
								</article>
							))}
						</div>
					</div>
				</section>
				<section
					id="email"
					className="mx-auto grid max-w-7xl scroll-mt-24 gap-12 px-5 py-20 sm:px-8 lg:grid-cols-2 lg:gap-24"
				>
					<div>
						<p className="text-sm font-semibold text-accent-text">
							<Trans>Email is the missing connection</Trans>
						</p>
						<h2 className="mt-4 font-display text-4xl leading-tight sm:text-5xl">
							<Trans>
								The reply arrives.
								<br />
								Your tracker catches up.
							</Trans>
						</h2>
						<p className="mt-6 text-lg leading-8 text-ink-2">
							<Trans>
								A tracker is useful when it reflects what happened. Reactive Apply looks for recruitment messages in
								your connected mailbox and turns recognized responses into updates you can review.
							</Trans>
						</p>
					</div>
					<div className="space-y-6">
						{[
							t`Application receipts can move a matching draft to Applied.`,
							t`Interview invitations, screening requests, and coding assessments appear in Today.`,
							t`Unmatched application receipts wait for your confirmation.`,
							t`Optional browser push alerts help you notice employer requests.`,
						].map((text) => (
							<p key={text} className="flex items-start gap-3 text-base leading-7">
								<Icon name="check-circle" size={22} className="mt-1 shrink-0 text-accent-text" />
								{text}
							</p>
						))}
						<p className="border-t border-line pt-6 text-sm leading-6 text-ink-3">
							<Trans>
								Sync runs periodically while the background service is available. Classification can miss a message or
								need correction. Check your mailbox for urgent requests.
							</Trans>
						</p>
					</div>
				</section>
				<section className="border-y border-line bg-accent-soft px-5 py-16 sm:px-8">
					<div className="mx-auto grid max-w-7xl gap-8 md:grid-cols-3">
						<div>
							<Icon name="lock" size={26} className="text-accent-text" />
							<h2 className="mt-4 text-lg font-semibold">
								<Trans>Connect on your terms</Trans>
							</h2>
							<p className="mt-3 text-sm leading-7 text-ink-2">
								<Trans>
									Email connection is optional. Disconnect in Settings whenever you want. You can still add and manage
									applications yourself.
								</Trans>
							</p>
						</div>
						<div>
							<Icon name="eye" size={26} className="text-accent-text" />
							<h2 className="mt-4 text-lg font-semibold">
								<Trans>Review before you act</Trans>
							</h2>
							<p className="mt-3 text-sm leading-7 text-ink-2">
								<Trans>
									Finding a role does not submit an application. Reading a message does not send a reply. Your
									application materials and decisions stay yours.
								</Trans>
							</p>
						</div>
						<div>
							<Icon name="code" size={26} className="text-accent-text" />
							<h2 className="mt-4 text-lg font-semibold">
								<Trans>A strong open-source foundation</Trans>
							</h2>
							<p className="mt-3 text-sm leading-7 text-ink-2">
								<Trans>
									Reactive Resume provides the editor, templates, and career tools. Reactive Apply connects that
									foundation to your inbox and job discovery.
								</Trans>
							</p>
						</div>
					</div>
				</section>
				<section className="mx-auto max-w-4xl px-5 py-20 text-center sm:px-8">
					<h2 className="font-display text-4xl leading-tight sm:text-5xl">
						<Trans>
							Spend less time updating.
							<br />
							More time moving forward.
						</Trans>
					</h2>
					<p className="mx-auto mt-6 max-w-xl text-lg leading-8 text-ink-2">
						<Trans>Create your account, connect your mailbox, and give your next application a place to land.</Trans>
					</p>
					<div className="mt-8 flex justify-center">
						<CtaLink size="closing" />
					</div>
				</section>
			</main>
			<LandingFooter />
		</div>
	);
}
