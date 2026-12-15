import type { IconName } from "@reactive-resume/ui/components/icon";
import type { ReactNode } from "react";
import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@reactive-resume/ui/components/icon";
import { cn } from "@reactive-resume/utils/style";
import { LandingFooter } from "./footer";
import { LandingHeader } from "./header";
import { Languages } from "./sections";
import { CtaLink } from "./ui";
import { CHROME_EXTENSION_URL } from "@/features/applications/capture";

type TutorialStepId = "resume" | "discover" | "packet" | "inbox" | "prepare";

type TutorialStep = {
	id: TutorialStepId;
	stepNumber: string;
	icon: IconName;
	navTitle: () => string;
	whereInApp: () => string;
	heading: () => string;
	summary: () => string;
	bullets: Array<() => ReactNode>;
};

const TUTORIAL_STEPS: TutorialStep[] = [
	{
		id: "resume",
		stepNumber: "01",
		icon: "books",
		navTitle: () => t`Build your resume & facts`,
		whereInApp: () => t`Documents · Career → Knowledge`,
		heading: () => t`Start from your existing resume and record key facts once`,
		summary: () =>
			t`Import a PDF, Word, or JSON resume—or start from a print template—and keep reusable accomplishments and stories ready for future applications.`,
		bullets: [
			() =>
				t`Mark core roles as required and tag optional bullets or projects with skills so each application can pick what fits best.`,
			() =>
				t`Save verified numbers, achievements, and interview stories in Career → Knowledge so letters and prep draw only on real work.`,
			() =>
				t`Store contact details, portfolio links, work authorization, and references once in Settings → Application profile.`,
		],
	},
	{
		id: "discover",
		stepNumber: "02",
		icon: "target",
		navTitle: () => t`Find or save roles`,
		whereInApp: () => t`Roles · Applications → Save a job`,
		heading: () => t`Review matched openings or save any job posting in one step`,
		summary: () =>
			t`Set target titles, locations, workplace limits, and minimum pay in Career → Preferences so Roles surfaces relevant openings first.`,
		bullets: [
			() =>
				t`Follow company job boards and filter experience or keywords in Career → Preferences, and set optional role alerts in Career → Schedules.`,
			() => (
				<Trans>
					Save external postings from any board with the{" "}
					<a
						href={CHROME_EXTENSION_URL}
						target="_blank"
						rel="noreferrer"
						className="font-medium text-accent-text underline underline-offset-4 hover:text-accent-hover"
					>
						Chrome extension
					</a>
					, paste a link into Save a job, or share a URL from your phone.
				</Trans>
			),
			() =>
				t`Select Tailor & draft on any opening in Roles to start an application with the full posting already attached.`,
		],
	},
	{
		id: "packet",
		stepNumber: "03",
		icon: "files",
		navTitle: () => t`Tailor & export packet`,
		whereInApp: () => t`Application → Apply · Resume editor`,
		heading: () => t`Fit a one-page resume and pair it with a matching cover letter`,
		summary: () =>
			t`Each application packs your highest-matching tagged bullets onto one page and pairs it with an editable cover letter in the same typography.`,
		bullets: [
			() =>
				t`One-page fitting keeps required experience locked and includes top-matching optional bullets without spilling onto page two.`,
			() =>
				t`Write your cover letter by hand or draft with your own AI connection—every suggestion arrives as a numbered proposal you accept, edit, or reject.`,
			() =>
				t`Download a combined two-page PDF (cover letter + resume), separate PDFs, or Word—with your application's tracked Link Hub address placed in the header automatically when enabled.`,
		],
	},
	{
		id: "inbox",
		stepNumber: "04",
		icon: "envelope-simple",
		navTitle: () => t`Track visits & replies`,
		whereInApp: () => t`Settings → Preferences · Application → Apply · Today`,
		heading: () => t`See when recruiters visit your links and let email replies organize themselves`,
		summary: () =>
			t`Set up your Link Hub and optional read-only email once in Settings → Preferences to get clear signals after submitting—without manual status entry.`,
		bullets: [
			() =>
				t`Set up your Link Hub to give each application its own portfolio address (/u/handle/token) and see when a human opens your work or clicks through, with email scanners and self-views filtered out.`,
			() =>
				t`Connect read-only Gmail or IMAP (zero raw email bodies stored) so confirmation receipts match saved drafts and move them to Applied automatically.`,
			() =>
				t`Interview invites show up in Today → Coming up, assessments and unmatched receipts surface in Needs you with a direct link to the email, and rejection notices close the role.`,
		],
	},
	{
		id: "prepare",
		stepNumber: "05",
		icon: "briefcase",
		navTitle: () => t`Prepare & compare offers`,
		whereInApp: () => t`Applications · Application workspace · Career → Offers`,
		heading: () => t`Stay focused on active applications through every interview round`,
		summary: () =>
			t`Applications focuses on active stages (Applied, Screening, Interview, Offer) by default while keeping drafts and closed roles one filter away.`,
		bullets: [
			() =>
				t`Open any application workspace to check role fit, generate round briefings, rehearse answers in Practise, and capture Debrief notes.`,
			() =>
				t`Switch between list, board, calendar, and insights views to spot overdue follow-ups and stage progression.`,
			() => t`Record compensation terms and compare offers side by side in Career → Offers.`,
		],
	},
];

export function Homepage() {
	const [activeStepId, setActiveStepId] = useState<TutorialStepId>("resume");
	const tabListRef = useRef<HTMLDivElement>(null);
	const activeIndex = Math.max(
		0,
		TUTORIAL_STEPS.findIndex((step) => step.id === activeStepId),
	);

	useEffect(() => {
		const selected = tabListRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
		selected?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
	}, [activeStepId]);

	const selectByIndex = (nextIndex: number) => {
		const target = TUTORIAL_STEPS[nextIndex];
		if (target) setActiveStepId(target.id);
	};

	return (
		<div className="min-h-svh bg-bg font-ui text-ink">
			<a
				href="#main-content"
				className="sr-only focus-visible:not-sr-only focus-visible:fixed focus-visible:inset-s-4 focus-visible:top-4 focus-visible:z-100 focus-visible:rounded-md focus-visible:bg-bg focus-visible:px-4 focus-visible:py-2 focus-visible:text-ink focus-visible:shadow-lg focus-visible:ring-2 focus-visible:ring-accent"
			>
				<Trans>Skip to main content</Trans>
			</a>

			<LandingHeader />

			<main id="main-content" tabIndex={-1} className="focus:outline-none">
				{/* Hero */}
				<section className="border-b border-line bg-bg px-5 pt-10 pb-14 sm:px-8 sm:pt-14 sm:pb-18">
					<div className="mx-auto grid max-w-6xl items-center gap-10 lg:grid-cols-[1.08fr_0.92fr] lg:gap-12">
						<div>
							<p className="inline-flex items-center gap-2 rounded-full border border-line bg-surface px-3 py-1 text-xs font-medium text-ink-2">
								<span aria-hidden="true" className="inline-block size-2 rounded-full bg-accent" />
								<Trans>End-to-end job search and application workspace</Trans>
							</p>

							<h1 className="mt-4 font-display text-4xl leading-[1.1] font-normal tracking-[-0.01em] text-balance sm:text-5xl">
								<Trans>Find roles, tailor one-page application packets, and track replies automatically</Trans>
							</h1>

							<p className="mt-4 max-w-xl text-[15px] leading-6 text-ink-2 sm:text-base sm:leading-7">
								<Trans>
									Keep one master resume and career facts, discover roles that match your preferences, and export a
									fitted one-page resume with a tailored cover letter. Connect read-only email when you want receipts,
									invites, and status changes tracked for you.
								</Trans>
							</p>

							<div className="mt-7 flex flex-wrap items-center gap-3">
								<CtaLink size="hero" />
								<a
									href="#how-it-works"
									className="inline-flex h-12 items-center gap-2 rounded-lg border border-line-2 bg-surface px-5 text-[15px] font-semibold text-ink transition-colors duration-quick hover:bg-hover"
								>
									<Icon name="list-numbers" size={18} />
									<Trans>See how it works</Trans>
								</a>
							</div>

							<div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-ink-2">
								<Link
									to="/resume-templates"
									className="inline-flex items-center gap-1.5 font-medium hover:text-accent-text hover:underline"
								>
									<Icon name="layout" size={16} />
									<Trans>Browse resume templates</Trans>
								</Link>
								<Link
									to="/ats-checker"
									className="inline-flex items-center gap-1.5 font-medium hover:text-accent-text hover:underline"
								>
									<Icon name="magnifying-glass" size={16} />
									<Trans>Check a resume PDF in your browser</Trans>
								</Link>
							</div>
						</div>

						<HeroLifecycleCard />
					</div>
				</section>

				{/* 5-step interactive tutorial */}
				<section id="how-it-works" className="scroll-mt-16 border-b border-line bg-sunken px-5 py-14 sm:px-8 sm:py-18">
					<div className="mx-auto max-w-6xl">
						<div className="max-w-2xl">
							<h2 className="font-display text-3xl leading-tight font-normal sm:text-[34px]">
								<Trans>How your search flows from master resume to offer</Trans>
							</h2>
							<p className="mt-2.5 text-[15px] leading-6 text-ink-2 sm:text-base sm:leading-7">
								<Trans>
									Follow the five stages below to see what each tool does and where to find it once you sign in.
								</Trans>
							</p>
						</div>

						<TabsPrimitive.Root
							value={activeStepId}
							onValueChange={(value) => setActiveStepId(value as TutorialStepId)}
							className="mt-7"
						>
							{/* Single-row horizontal scroll below 1024px so tabs never wrap; 5-column row on wide screens. */}
							<TabsPrimitive.List
								ref={tabListRef}
								activateOnFocus
								aria-label={t`Application workflow tutorial steps`}
								className="flex snap-x snap-proximity [scrollbar-width:none] gap-2.5 overflow-x-auto pb-1 lg:grid lg:grid-cols-5 lg:overflow-visible lg:pb-0 [&::-webkit-scrollbar]:hidden"
							>
								{TUTORIAL_STEPS.map((step) => (
									<TabsPrimitive.Tab
										key={step.id}
										id={`tutorial-tab-${step.id}`}
										value={step.id}
										className={cn(
											"relative flex min-w-[196px] flex-none snap-start flex-col items-start gap-2 overflow-hidden rounded-xl border border-line bg-surface p-4 text-start text-ink-2 transition-colors duration-quick lg:min-w-0",
											"hover:border-line-2 hover:bg-hover hover:text-ink",
											"after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:border-b-[3px] after:border-transparent",
											"aria-selected:border-line-2 aria-selected:bg-raised aria-selected:text-ink aria-selected:shadow-e1 aria-selected:after:border-accent",
										)}
									>
										<div className="flex w-full items-center justify-between gap-2">
											<span className="font-mono text-xs font-medium text-ink-3 in-aria-selected:text-accent-text">
												{step.stepNumber}
											</span>
											<Icon name={step.icon} size={18} className="text-ink-3 in-aria-selected:text-accent-text" />
										</div>
										<span className="text-sm leading-5 font-medium text-current">{step.navTitle()}</span>
									</TabsPrimitive.Tab>
								))}
							</TabsPrimitive.List>

							{TUTORIAL_STEPS.map((step, index) => (
								<TabsPrimitive.Panel
									key={step.id}
									id={`tutorial-panel-${step.id}`}
									value={step.id}
									className="focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
								>
									<div className="mt-5 grid gap-8 rounded-2xl border border-line bg-raised p-6 shadow-e1 sm:p-8 lg:grid-cols-[1.05fr_0.95fr]">
										<div className="flex flex-col justify-between">
											<div>
												<div className="inline-flex items-center gap-2 rounded-sm bg-accent-soft px-2.5 py-1 text-xs font-medium text-accent-text">
													<Icon name="map-pin" size={14} />
													<span>{step.whereInApp()}</span>
												</div>

												<h3 className="mt-3.5 font-display text-2xl leading-snug font-normal sm:text-[28px]">
													{step.heading()}
												</h3>

												<p className="mt-2.5 text-[15px] leading-6 text-ink-2">{step.summary()}</p>

												<ul className="mt-5 space-y-3 text-sm leading-6 text-ink-2">
													{step.bullets.map((getBullet, bulletIndex) => (
														<li key={bulletIndex} className="flex items-start gap-2.5">
															<Icon name="check-circle" size={18} className="mt-1 shrink-0 text-accent-text" />
															<span>{getBullet()}</span>
														</li>
													))}
												</ul>
											</div>

											<div className="mt-8 flex items-center justify-between border-t border-line pt-4">
												<button
													type="button"
													disabled={index === 0}
													onClick={() => selectByIndex(Math.max(0, activeIndex - 1))}
													className="touch-target relative inline-flex min-h-9 items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium text-ink-2 transition-colors duration-quick hover:bg-hover hover:text-ink disabled:pointer-events-none disabled:opacity-40"
												>
													<Icon name="arrow-left" size={16} />
													<Trans>Previous step</Trans>
												</button>
												<span className="font-mono text-xs text-ink-3">
													{index + 1} / {TUTORIAL_STEPS.length}
												</span>
												<button
													type="button"
													disabled={index === TUTORIAL_STEPS.length - 1}
													onClick={() => selectByIndex(Math.min(TUTORIAL_STEPS.length - 1, activeIndex + 1))}
													className="touch-target relative inline-flex min-h-9 items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium text-accent-text transition-colors duration-quick hover:bg-accent-soft disabled:pointer-events-none disabled:opacity-40"
												>
													<Trans>Next step</Trans>
													<Icon name="arrow-right" size={16} />
												</button>
											</div>
										</div>

										<div className="flex flex-col justify-center">
											<TutorialStepVisual stepId={step.id} />
										</div>
									</div>
								</TabsPrimitive.Panel>
							))}
						</TabsPrimitive.Root>
					</div>
				</section>

				{/* Getting started & built-in tools */}
				<section id="getting-started" className="scroll-mt-16 bg-bg px-5 py-14 sm:px-8 sm:py-18">
					<div className="mx-auto grid max-w-6xl gap-10 lg:grid-cols-[1.05fr_0.95fr] lg:items-start lg:gap-12">
						<div className="rounded-xl border border-line bg-surface p-6 shadow-e1 sm:p-8">
							<h2 className="font-display text-2xl leading-tight font-normal sm:text-[28px]">
								<Trans>Your first five minutes after signing in</Trans>
							</h2>
							<p className="mt-2 text-sm leading-6 text-ink-2">
								<Trans>
									Today guides you through setup step by step—start with your resume and add automation only where you
									want it.
								</Trans>
							</p>

							<ol className="mt-5 divide-y divide-line">
								<li className="flex items-start gap-3.5 py-3.5 first:pt-0">
									<span className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-accent-soft font-mono text-xs font-medium text-accent-text">
										1
									</span>
									<div className="text-sm leading-6">
										<p className="font-medium text-ink">
											<Trans>Import or start your master resume</Trans>
										</p>
										<p className="text-ink-2">
											<Trans>
												Drop a PDF, Word, or JSON file onto Today—or pick a template—and tag optional bullets you want
												tailored per role.
											</Trans>
										</p>
									</div>
								</li>
								<li className="flex items-start gap-3.5 py-3.5">
									<span className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-accent-soft font-mono text-xs font-medium text-accent-text">
										2
									</span>
									<div className="text-sm leading-6">
										<p className="font-medium text-ink">
											<Trans>Set preferences, Link Hub, and optional email sync</Trans>
										</p>
										<p className="text-ink-2">
											<Trans>
												Add target titles, locations, and minimum pay in Career → Preferences, then set up your Link Hub
												in Settings → Preferences to see when recruiters visit (and connect Gmail or IMAP to track
												replies).
											</Trans>
										</p>
									</div>
								</li>
								<li className="flex items-start gap-3.5 py-3.5 last:pb-0">
									<span className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-accent-soft font-mono text-xs font-medium text-accent-text">
										3
									</span>
									<div className="text-sm leading-6">
										<p className="font-medium text-ink">
											<Trans>Pick a role and export your packet</Trans>
										</p>
										<p className="text-ink-2">
											<Trans>
												Open an opening from Roles or paste any job link into Save a job, review your fitted resume and
												cover letter in Apply, and download your PDF.
											</Trans>
										</p>
									</div>
								</li>
							</ol>

							<div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5">
								<CtaLink size="closing" />
								<p className="text-xs leading-5 text-ink-3">
									<Trans>Works out of the box—no AI key required to start</Trans>
								</p>
							</div>
						</div>

						<div>
							<h2 className="font-display text-2xl leading-tight font-normal sm:text-[28px]">
								<Trans>Standalone tools and privacy defaults</Trans>
							</h2>
							<p className="mt-2 text-sm leading-6 text-ink-2">
								<Trans>
									Use the public tools without an account, keep full manual control, and export your data whenever you
									like.
								</Trans>
							</p>

							<ul className="mt-4 divide-y divide-line border-y border-line">
								<li className="flex items-start gap-3.5 py-4">
									<span className="mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-md bg-surface text-accent-text">
										<Icon name="layout" size={18} />
									</span>
									<div className="min-w-0 flex-1 text-sm leading-6">
										<div className="flex flex-wrap items-baseline justify-between gap-2">
											<h3 className="font-medium text-ink">
												<Trans>Print templates and Word export</Trans>
											</h3>
											<Link to="/resume-templates" className="text-xs font-medium text-accent-text hover:underline">
												<Trans>Explore templates</Trans>
											</Link>
										</div>
										<p className="text-ink-2">
											<Trans>
												Single-column and two-column layouts with live preview, custom fonts and colours, and PDF, Word,
												or JSON downloads.
											</Trans>
										</p>
									</div>
								</li>

								<li className="flex items-start gap-3.5 py-4">
									<span className="mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-md bg-surface text-accent-text">
										<Icon name="magnifying-glass" size={18} />
									</span>
									<div className="min-w-0 flex-1 text-sm leading-6">
										<div className="flex flex-wrap items-baseline justify-between gap-2">
											<h3 className="font-medium text-ink">
												<Trans>Browser ATS readability checker</Trans>
											</h3>
											<Link to="/ats-checker" className="text-xs font-medium text-accent-text hover:underline">
												<Trans>Test a PDF</Trans>
											</Link>
										</div>
										<p className="text-ink-2">
											<Trans>
												Inspect how recruiting software parses your PDF layout, dates, and contact details directly in
												your browser without uploading the file.
											</Trans>
										</p>
									</div>
								</li>

								<li className="flex items-start gap-3.5 py-4">
									<span className="mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-md bg-surface text-accent-text">
										<Icon name="key" size={18} />
									</span>
									<div className="min-w-0 flex-1 text-sm leading-6">
										<h3 className="font-medium text-ink">
											<Trans>Optional bring-your-own AI</Trans>
										</h3>
										<p className="text-ink-2">
											<Trans>
												Every editor, fitting, and inbox feature works without AI. Connect OpenAI, Anthropic Claude,
												Google Gemini, Ollama, or a compatible provider when you want proposed edits and coaching.
											</Trans>
										</p>
									</div>
								</li>

								<li className="flex items-start gap-3.5 py-4">
									<span className="mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-md bg-surface text-accent-text">
										<Icon name="shield-check" size={18} />
									</span>
									<div className="min-w-0 flex-1 text-sm leading-6">
										<h3 className="font-medium text-ink">
											<Trans>Security and privacy by default</Trans>
										</h3>
										<p className="text-ink-2">
											<Trans>
												Connected mailbox and AI credentials are encrypted at rest with per-account keys, inbox sync
												runs read-only without storing raw email bodies, and you can export or permanently delete your
												data at any time.
											</Trans>
										</p>
									</div>
								</li>
							</ul>
						</div>
					</div>
				</section>

				{/* 56-locale language directory (preserves SEO & ?locale= switching) */}
				<Languages />
			</main>

			<LandingFooter />
		</div>
	);
}

function HeroLifecycleCard() {
	return (
		<div className="overflow-hidden rounded-xl border border-line bg-surface shadow-e1">
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-raised px-5 py-3.5">
				<div className="flex items-center gap-2.5">
					<span className="inline-flex size-8 items-center justify-center rounded-sm bg-accent-soft font-mono text-xs font-medium text-accent-text">
						NL
					</span>
					<div>
						<p className="text-sm font-medium text-ink">
							<Trans>Staff Systems Engineer</Trans>
						</p>
						<p className="text-xs text-ink-3">
							<span>Northwind Labs</span> · <Trans>Remote</Trans>
						</p>
					</div>
				</div>
				<span className="inline-flex items-center gap-1.5 rounded-xs bg-accent-soft px-2.5 py-1 text-xs font-medium text-accent-text">
					<span aria-hidden="true" className="size-1.5 rounded-full bg-accent" />
					<Trans>Applied</Trans>
				</span>
			</div>

			<div className="divide-y divide-line px-5">
				<div className="flex items-start gap-3.5 py-3.5">
					<span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-raised text-accent-text">
						<Icon name="target" size={18} />
					</span>
					<div className="min-w-0 flex-1">
						<div className="flex items-center justify-between gap-2">
							<p className="text-xs font-medium text-ink-3">
								<Trans>1. Matched in Roles</Trans>
							</p>
							<span className="font-mono text-xs text-ink-3">
								<Trans>USD 175k–205k</Trans>
							</span>
						</div>
						<p className="mt-0.5 text-sm text-ink-2">
							<Trans>Ranked for your Systems Engineer title, remote workplace filter, and minimum pay.</Trans>
						</p>
					</div>
				</div>

				<div className="flex items-start gap-3.5 py-3.5">
					<span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-raised text-accent-text">
						<Icon name="file-pdf" size={18} />
					</span>
					<div className="min-w-0 flex-1">
						<div className="flex items-center justify-between gap-2">
							<p className="text-xs font-medium text-ink-3">
								<Trans>2. Two-page packet exported</Trans>
							</p>
							<span className="rounded-xs bg-raised px-2 py-0.5 font-mono text-xs text-ink-2">
								<Trans>2 pages</Trans>
							</span>
						</div>
						<p className="mt-0.5 text-sm text-ink-2">
							<Trans>Page 1 tailored cover letter paired with Page 2 one-page fitted resume (6 of 9 bullets).</Trans>
						</p>
					</div>
				</div>

				<div className="flex items-start gap-3.5 py-3.5">
					<span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-raised text-accent-text">
						<Icon name="link" size={18} />
					</span>
					<div className="min-w-0 flex-1">
						<div className="flex items-center justify-between gap-2">
							<p className="text-xs font-medium text-ink-3">
								<Trans>3. Recruiter visited your Link Hub</Trans>
							</p>
							<span className="font-mono text-xs text-accent-text">/u/alex/k7m9x2p4</span>
						</div>
						<p className="mt-0.5 text-sm text-ink-2">
							<Trans>2 human opens and 1 portfolio click recorded (automated scanners filtered out).</Trans>
						</p>
					</div>
				</div>

				<div className="flex items-start gap-3.5 py-3.5">
					<span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-raised text-accent-text">
						<Icon name="envelope-simple" size={18} />
					</span>
					<div className="min-w-0 flex-1">
						<div className="flex items-center justify-between gap-2">
							<p className="text-xs font-medium text-ink-3">
								<Trans>4. Reply tracked from email</Trans>
							</p>
							<span className="font-mono text-xs text-ink-3">
								<Trans>Draft → Applied</Trans>
							</span>
						</div>
						<p className="mt-0.5 text-sm text-ink-2">
							<Trans>Confirmation receipt matched in your inbox and linked directly on the timeline.</Trans>
						</p>
					</div>
				</div>
			</div>
		</div>
	);
}

function TutorialStepVisual({ stepId }: { stepId: TutorialStepId }) {
	if (stepId === "resume") {
		return (
			<div className="rounded-xl border border-line bg-bg p-5">
				<div className="flex items-center justify-between gap-2 border-b border-line pb-3">
					<span className="text-xs font-medium text-ink-2">
						<Trans>Master resume & Career Knowledge</Trans>
					</span>
					<span className="rounded-xs bg-surface px-2 py-0.5 font-mono text-[11px] text-ink-3">
						<Trans>Imported from PDF</Trans>
					</span>
				</div>
				<div className="mt-3 space-y-2.5 text-xs">
					<div className="flex items-center justify-between gap-2 rounded-lg border border-line bg-raised px-3.5 py-2.5">
						<div>
							<p className="font-medium text-ink">
								<Trans>Lead Systems Engineer · Northwind Labs</Trans>
							</p>
							<p className="text-ink-3">
								<Trans>Required role · 2 core bullets, 3 skill-tagged bullets</Trans>
							</p>
						</div>
						<span className="rounded-xs bg-accent-soft px-2 py-0.5 font-mono text-[11px] font-medium text-accent-text">
							<Trans>Required</Trans>
						</span>
					</div>
					<div className="rounded-lg border border-line bg-raised px-3.5 py-2.5">
						<div className="flex items-center justify-between gap-2">
							<p className="font-medium text-ink">
								<Trans>Verified fact · Queue migration</Trans>
							</p>
							<span className="font-mono text-[11px] text-ink-3">
								<Trans>Career → Knowledge</Trans>
							</span>
						</div>
						<p className="mt-1 text-ink-2">
							<Trans>Cut p99 job latency by 38% across 14 regional workers without adding instance cost.</Trans>
						</p>
					</div>
					<div className="rounded-lg border border-line bg-surface px-3.5 py-2.5 text-ink-2">
						<Trans>Application profile ready: contact links, work authorization, and 3 references saved.</Trans>
					</div>
				</div>
			</div>
		);
	}

	if (stepId === "discover") {
		return (
			<div className="rounded-xl border border-line bg-bg p-5">
				<div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
					<span className="text-xs font-medium text-ink-2">
						<Trans>Roles · What you're looking for</Trans>
					</span>
					<div className="flex items-center gap-1.5 text-[11px] text-ink-2">
						<span className="rounded-xs bg-surface px-2 py-0.5">
							<Trans>Remote only</Trans>
						</span>
						<span className="rounded-xs bg-surface px-2 py-0.5 font-mono">USD 160k+</span>
					</div>
				</div>
				<div className="mt-3 space-y-2.5 text-xs">
					<div className="rounded-lg border border-line bg-raised p-3.5">
						<div className="flex items-start justify-between gap-2">
							<div>
								<p className="text-sm font-medium text-ink">
									<Trans>Senior Backend Engineer</Trans>
								</p>
								<p className="text-ink-3">
									<span>Fieldnote</span> · <Trans>Remote · USD 165,000–190,000</Trans>
								</p>
							</div>
							<span className="rounded-xs bg-accent-soft px-2.5 py-1 text-[11px] font-medium text-accent-text">
								<Trans>Tailor & draft</Trans>
							</span>
						</div>
						<p className="mt-2 text-accent-text">
							<Trans>Matches: Backend Engineer · Remote · Go · PostgreSQL</Trans>
						</p>
					</div>
					<div className="rounded-lg border border-line bg-surface p-3 text-ink-2">
						<p className="font-medium text-ink">
							<Trans>Found an opening elsewhere?</Trans>
						</p>
						<p className="mt-1 text-ink-3">
							<Trans>
								Paste any job link into Save a job, clip the page from the{" "}
								<a
									href={CHROME_EXTENSION_URL}
									target="_blank"
									rel="noreferrer"
									className="font-medium text-accent-text underline underline-offset-4 hover:text-accent-hover"
								>
									Chrome extension
								</a>
								, or share it from mobile to capture the clean posting.
							</Trans>
						</p>
					</div>
				</div>
			</div>
		);
	}

	if (stepId === "packet") {
		return (
			<div className="rounded-xl border border-line bg-bg p-5">
				<div className="flex items-center justify-between gap-2 border-b border-line pb-3">
					<span className="text-xs font-medium text-ink-2">
						<Trans>Two-page packet · 1.0 / 1 page resume fit</Trans>
					</span>
					<span className="font-mono text-xs text-accent-text">application-packet.pdf</span>
				</div>
				<div className="mt-3 grid gap-3 sm:grid-cols-2">
					<div className="rounded-paper border border-line bg-raised p-3.5">
						<p className="font-mono text-[11px] text-ink-3">
							<Trans>Page 1 · Cover letter</Trans>
						</p>
						<p className="mt-1.5 text-xs font-medium text-ink">Alex Morgan</p>
						<p className="font-mono text-[11px] [overflow-wrap:anywhere] text-accent-text">/u/alex/k7m9x2p4</p>
						<p className="mt-2.5 text-[11px] leading-4 text-ink-2">
							<Trans>Editable letter grounded in your saved facts and tailored to the posting…</Trans>
						</p>
					</div>
					<div className="rounded-paper border border-line bg-raised p-3.5">
						<p className="font-mono text-[11px] text-ink-3">
							<Trans>Page 2 · Fitted resume</Trans>
						</p>
						<p className="mt-1.5 text-xs font-medium text-ink">Alex Morgan</p>
						<p className="font-mono text-[11px] [overflow-wrap:anywhere] text-accent-text">/u/alex/k7m9x2p4</p>
						<p className="mt-2.5 text-[11px] leading-4 text-ink-2">
							<Trans>Matching template type, clickable links, and top-scoring bullets packed cleanly…</Trans>
						</p>
					</div>
				</div>
			</div>
		);
	}

	if (stepId === "inbox") {
		return (
			<div className="rounded-xl border border-line bg-bg p-5">
				<div className="flex items-center justify-between gap-2 border-b border-line pb-3">
					<span className="text-xs font-medium text-ink-2">
						<Trans>Post-submission signals · Link Hub & read-only email</Trans>
					</span>
					<span className="font-mono text-[11px] text-ink-3">/u/ · Gmail / IMAP</span>
				</div>
				<div className="mt-3 space-y-2.5 text-xs">
					<div className="rounded-lg border border-line bg-raised p-3">
						<div className="flex items-center justify-between gap-2">
							<span className="font-medium text-ink">
								<Trans>Recruiter visit · Northwind Labs</Trans>
							</span>
							<span className="rounded-xs bg-accent-soft px-2 py-0.5 font-medium text-accent-text">
								<Trans>2 opens · 1 click</Trans>
							</span>
						</div>
						<p className="mt-1 text-ink-3">
							<Trans>Human visit recorded on /u/alex/k7m9x2p4 (automated link scanners ignored).</Trans>
						</p>
					</div>
					<div className="rounded-lg border border-line bg-raised p-3">
						<div className="flex items-center justify-between gap-2">
							<span className="font-medium text-ink">
								<Trans>Matched receipt · Northwind Labs</Trans>
							</span>
							<span className="rounded-xs bg-accent-soft px-2 py-0.5 font-medium text-accent-text">
								<Trans>Draft → Applied</Trans>
							</span>
						</div>
						<p className="mt-1 text-ink-3">
							<Trans>Moved to Applied automatically and linked to the source message.</Trans>
						</p>
					</div>
					<div className="rounded-lg border border-line bg-surface p-3">
						<div className="flex flex-wrap items-center justify-between gap-2">
							<span className="font-medium text-ink">
								<Trans>Technical exercise · Fieldnote</Trans>
							</span>
							<span className="rounded-xs bg-accent-soft px-2 py-0.5 font-medium text-accent-text">
								<Trans>Today → Needs you</Trans>
							</span>
						</div>
					</div>
				</div>
			</div>
		);
	}

	return (
		<div className="rounded-xl border border-line bg-bg p-5">
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
				<span className="text-xs font-medium text-ink-2">
					<Trans>Applications · Active stages</Trans>
				</span>
				<div className="flex items-center gap-1.5 text-[11px]">
					<span className="rounded-xs bg-accent-soft px-2 py-0.5 font-medium text-accent-text">
						<Trans>Active (4)</Trans>
					</span>
					<span className="rounded-xs bg-surface px-2 py-0.5 text-ink-3">
						<Trans>Drafts (2)</Trans>
					</span>
				</div>
			</div>
			<div className="mt-3 space-y-2.5 text-xs">
				<div className="flex items-center justify-between gap-2 rounded-lg border border-line bg-raised p-3">
					<div>
						<p className="font-medium text-ink">
							<span>Northwind Labs</span> · <Trans>Staff Systems Engineer</Trans>
						</p>
						<p className="text-ink-3">
							<Trans>Interview scheduled · 2 Link Hub opens · Briefing ready</Trans>
						</p>
					</div>
					<span className="rounded-xs bg-accent-soft px-2 py-0.5 font-medium text-accent-text">
						<Trans>Prepare</Trans>
					</span>
				</div>
				<div className="flex items-center justify-between gap-2 rounded-lg border border-line bg-raised p-3">
					<div>
						<p className="font-medium text-ink">
							<span>Fieldnote</span> · <Trans>Senior Backend Engineer</Trans>
						</p>
						<p className="text-ink-3">
							<Trans>Offer received · Compare base, equity, and remote terms</Trans>
						</p>
					</div>
					<span className="rounded-xs bg-surface px-2 py-0.5 font-medium text-ink-2">
						<Trans>Offers</Trans>
					</span>
				</div>
			</div>
		</div>
	);
}
