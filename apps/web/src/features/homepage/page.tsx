import type { IconName } from "@reactive-resume/ui/components/icon";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Icon } from "@reactive-resume/ui/components/icon";
import { cn } from "@reactive-resume/utils/style";
import { LandingFooter } from "./footer";
import { LandingHeader } from "./header";
import { Languages } from "./sections";
import { CtaLink } from "./ui";

type TutorialStepId = "discover" | "excerpts" | "packet" | "inbox" | "pipeline";

type TutorialStep = {
	id: TutorialStepId;
	stepNumber: string;
	icon: IconName;
	navTitle: () => string;
	whereInApp: () => string;
	heading: () => string;
	summary: () => string;
	bullets: Array<() => string>;
};

const TUTORIAL_STEPS: TutorialStep[] = [
	{
		id: "discover",
		stepNumber: "01",
		icon: "compass",
		navTitle: () => t`Discover & clip roles`,
		whereInApp: () => t`Today → Matched jobs · Browser extension · Mobile Share Sheet`,
		heading: () => t`Pull structured postings from employer ATS boards or clip any role in one click`,
		summary: () =>
			t`A background daemon polls Greenhouse, Lever, Ashby, and Remotive every four hours (with an optional JobSpy worker for LinkedIn, Indeed, Glassdoor, and ZipRecruiter) and ranks postings with PostgreSQL full-text search against your target roles, salary floor, and excluded keywords.`,
		bullets: [
			() =>
				t`Works out of the box with zero paid web-search API keys or LLM credits required to populate your daily feed.`,
			() =>
				t`Clip external roles from LinkedIn, Indeed, Workday, Greenhouse, Lever, or Ashby using the Manifest V3 browser extension, paste an ATS URL to resolve its JSON API directly, or share a link from your phone.`,
			() =>
				t`Click Tailor & draft on any posting to create a pre-filled Draft application with the full job description attached.`,
		],
	},
	{
		id: "excerpts",
		stepNumber: "02",
		icon: "sliders-horizontal",
		navTitle: () => t`Fit a 1-page resume`,
		whereInApp: () => t`Documents → Resume editor · Application → Apply`,
		heading: () => t`Keep one master resume and automatically pack the best-matching excerpts onto a single page`,
		summary: () =>
			t`Instead of duplicating and hand-trimming separate resume files for every employer, mark core entries as required and tag optional bullets, roles, and projects with skill keywords.`,
		bullets: [
			() =>
				t`The Forme WebAssembly layout engine measures real rendered page height, locks required sections, and greedily enables your highest-scoring optional excerpts while keeping the output strictly on one page.`,
			() =>
				t`Switch any resume to Whole-resume header-only mode whenever you want all entries kept intact while still tailoring your headline and header links for the target role.`,
			() => t`Import an existing PDF, Word (.docx), or JSON resume to populate your master sections without retyping.`,
		],
	},
	{
		id: "packet",
		stepNumber: "03",
		icon: "files",
		navTitle: () => t`Export 2-page packet & Link Hub`,
		whereInApp: () => t`Application → Apply · Settings → Preferences → Hosted Link Hub`,
		heading: () => t`Generate an editable cover letter, inject a tracked Link Hub URL, and export a unified PDF`,
		summary: () =>
			t`Draft a tailored cover letter using your own AI provider key (stored encrypted on your account or kept strictly in your browser), edit every paragraph freely, and export a submission-ready PDF.`,
		bullets: [
			() =>
				t`Export a combined 2-page PDF (Page 1 Cover Letter + Page 2 fitted 1-page Resume with matching typography and header styling) or download either document individually as a 1-page PDF.`,
			() =>
				t`When Hosted Link Hub is enabled, Reactive Apply mints an opaque per-application URL (/u/handle/token) and places it in your PDF headers—either consolidating your profile links or sitting alongside them.`,
			() =>
				t`Opening that referral link shows your curated portfolio links while recording employer opens and outbound clicks with bot, scanner, and self-view filtering (and zero visitor IP logging).`,
		],
	},
	{
		id: "inbox",
		stepNumber: "04",
		icon: "envelope-simple",
		navTitle: () => t`Automate inbox updates`,
		whereInApp: () => t`Settings → Preferences → Mail sync · Today → Needs you & Coming up`,
		heading: () => t`Connect read-only Gmail or IMAP so receipts, rejections, and interview invites update themselves`,
		summary: () =>
			t`Incremental Gmail OAuth (gmail.readonly, gated separately from Sign in with Google) and TLS IMAP connectors scan new messages in memory every ten minutes without storing raw email bodies, while saving a direct link back to each email in your inbox.`,
		bullets: [
			() =>
				t`When an employer sends an application confirmation email, Reactive Apply matches it to your saved Draft and promotes it to Applied (Under Consideration) automatically.`,
			() =>
				t`Submitted a quick application on an external board without creating a draft first? Unmatched receipts appear in Today → Needs you so you can add or dismiss them in one click, or jump straight to the email in your inbox.`,
			() =>
				t`Rejection emails update application status automatically, calendar-backed invites appear in Coming up, and pre-screens or coding challenges surface in Needs you with optional Browser Web Push alerts.`,
		],
	},
	{
		id: "pipeline",
		stepNumber: "05",
		icon: "kanban",
		navTitle: () => t`Focus & prep interviews`,
		whereInApp: () => t`Applications · Application workspace → Fit, Prepare, Practise & Offers`,
		heading: () => t`Keep your board focused on active applications and prepare for every interview round`,
		summary: () =>
			t`Your Applications tracker defaults to roles currently Under Consideration (Applied, Screening, Interview, Offer), tucking unsubmitted drafts and closed roles behind quick filter chips.`,
		bullets: [
			() =>
				t`Monitor long-term funnel conversion, stage progression, and per-application Link Hub engagement signals in one place.`,
			() =>
				t`Open any application workspace to run Reactive Resume's Fit analysis, generate interview briefings from your Knowledge facts and STAR stories, practise Q&A, log debrief notes, and compare offers side by side.`,
			() =>
				t`Export your complete account archive as JSON or delete your account and stored tokens permanently at any time.`,
		],
	},
];

export function Homepage() {
	const [activeStepIndex, setActiveStepIndex] = useState(0);
	const activeStep = TUTORIAL_STEPS[activeStepIndex] ?? TUTORIAL_STEPS[0];

	return (
		<div className="min-h-svh bg-bg font-ui text-ink">
			<a
				href="#main-content"
				className="sr-only focus-visible:not-sr-only focus-visible:fixed focus-visible:inset-s-4 focus-visible:top-4 focus-visible:z-100 focus-visible:rounded-md focus-visible:bg-bg focus-visible:px-4 focus-visible:py-2 focus-visible:text-ink focus-visible:shadow-lg focus-visible:ring-2 focus-visible:ring-accent"
			>
				<Trans>Skip to main content</Trans>
			</a>

			<LandingHeader />

			<main id="main-content">
				{/* Hero: Clear product statement + live architectural packet preview */}
				<section className="border-b border-line bg-bg px-5 pt-12 pb-16 sm:px-8 sm:pt-16 sm:pb-20">
					<div className="mx-auto grid max-w-7xl items-center gap-12 lg:grid-cols-[1.08fr_0.92fr]">
						<div>
							<div className="inline-flex flex-wrap items-center gap-2 rounded-full border border-line bg-surface px-3.5 py-1.5 text-xs font-medium text-ink-2">
								<span className="inline-block size-2 rounded-full bg-accent" />
								<Trans>Open-source job application workstation · Built on Reactive Resume</Trans>
							</div>

							<h1 className="mt-5 font-display text-4xl leading-[1.12] font-semibold tracking-tight text-balance sm:text-5xl lg:text-[52px]">
								<Trans>Find roles, tailor one-page application packets, and track replies automatically</Trans>
							</h1>

							<p className="mt-5 max-w-2xl text-base leading-7 text-ink-2 sm:text-lg">
								<Trans>
									Reactive Apply combines Reactive Resume’s document builder and career workspace with automated ATS job
									discovery, Forme WebAssembly one-page resume fitting, combined two-page Cover Letter + Resume PDFs,
									per-application referral link tracking, and read-only Gmail or IMAP pipeline updates.
								</Trans>
							</p>

							<div className="mt-8 flex flex-wrap items-center gap-3.5">
								<CtaLink size="hero" />
								<a
									href="#how-it-works"
									className="inline-flex h-[54px] items-center gap-2 rounded-lg border border-line-2 bg-surface px-5 text-sm font-semibold text-ink transition-colors hover:bg-hover"
								>
									<Icon name="list-numbers" size={18} />
									<Trans>Walk through the 5-step tutorial</Trans>
								</a>
							</div>

							<div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-ink-3 sm:text-sm">
								<Link
									to="/resume-templates"
									className="inline-flex items-center gap-1.5 font-medium text-ink-2 hover:text-accent-text hover:underline"
								>
									<Icon name="layout" size={16} />
									<Trans>Browse resume templates</Trans>
								</Link>
								<Link
									to="/ats-checker"
									className="inline-flex items-center gap-1.5 font-medium text-ink-2 hover:text-accent-text hover:underline"
								>
									<Icon name="magnifying-glass" size={16} />
									<Trans>Run free browser ATS checker</Trans>
								</Link>
								<span className="inline-flex items-center gap-1.5">
									<Icon name="lock-simple" size={16} />
									<Trans>MIT licensed · AES-256-GCM encrypted credentials</Trans>
								</span>
							</div>
						</div>

						{/* Right-side Architectural Snapshot */}
						<HeroApplicationPacketCard />
					</div>
				</section>

				{/* Interactive 5-Step Workflow Tutorial */}
				<section id="how-it-works" className="scroll-mt-20 border-b border-line bg-sunken px-5 py-16 sm:px-8 sm:py-20">
					<div className="mx-auto max-w-7xl">
						<div className="max-w-3xl">
							<p className="font-mono text-xs font-semibold tracking-wider text-accent-text uppercase">
								<Trans>Interactive workflow tutorial</Trans>
							</p>
							<h2 className="mt-2 font-display text-3xl leading-tight font-semibold sm:text-4xl">
								<Trans>How an application moves from job posting to interview</Trans>
							</h2>
							<p className="mt-3 text-base leading-7 text-ink-2">
								<Trans>
									Select each stage below to see how Reactive Apply connects job intake, document fitting, referral link
									tracking, and inbox automation—and exactly where each tool lives once you sign in.
								</Trans>
							</p>
						</div>

						{/* Step selector bar */}
						<div
							role="tablist"
							aria-label={t`Application workflow tutorial steps`}
							className="mt-8 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5"
						>
							{TUTORIAL_STEPS.map((step, index) => {
								const selected = index === activeStepIndex;
								return (
									<button
										key={step.id}
										id={`tutorial-tab-${step.id}`}
										type="button"
										role="tab"
										aria-selected={selected}
										aria-controls={`tutorial-panel-${step.id}`}
										onClick={() => setActiveStepIndex(index)}
										className={cn(
											"flex flex-col items-start gap-2 rounded-xl border p-4 text-start transition-colors",
											selected
												? "border-accent bg-raised text-ink shadow-sm"
												: "border-line bg-surface text-ink-2 hover:border-line-2 hover:bg-hover hover:text-ink",
										)}
									>
										<div className="flex w-full items-center justify-between">
											<span
												className={cn("font-mono text-xs font-semibold", selected ? "text-accent-text" : "text-ink-3")}
											>
												{step.stepNumber}
											</span>
											<Icon name={step.icon} size={18} className={selected ? "text-accent-text" : "text-ink-3"} />
										</div>
										<span className="text-sm leading-5 font-semibold">{step.navTitle()}</span>
									</button>
								);
							})}
						</div>

						{/* Active step detail + visual workbench */}
						{activeStep && (
							<div
								id={`tutorial-panel-${activeStep.id}`}
								role="tabpanel"
								aria-labelledby={`tutorial-tab-${activeStep.id}`}
								className="mt-6 grid gap-8 rounded-2xl border border-line bg-raised p-6 shadow-sm sm:p-8 lg:grid-cols-[1.05fr_0.95fr]"
							>
								<div className="flex flex-col justify-between">
									<div>
										<div className="inline-flex items-center gap-2 rounded-md bg-accent-soft px-3 py-1 font-mono text-xs font-medium text-accent-text">
											<Icon name="map-pin" size={14} />
											{activeStep.whereInApp()}
										</div>

										<h3 className="mt-4 font-display text-2xl leading-snug font-semibold sm:text-[28px]">
											{activeStep.heading()}
										</h3>

										<p className="mt-3 text-sm leading-6 text-ink-2 sm:text-base sm:leading-7">
											{activeStep.summary()}
										</p>

										<ul className="mt-5 space-y-3 text-sm leading-6 text-ink-2">
											{activeStep.bullets.map((getBullet, idx) => (
												<li key={idx} className="flex items-start gap-2.5">
													<Icon name="check-circle" size={18} className="mt-1 shrink-0 text-accent-text" />
													<span>{getBullet()}</span>
												</li>
											))}
										</ul>
									</div>

									<div className="mt-8 flex items-center justify-between border-t border-line pt-4">
										<button
											type="button"
											disabled={activeStepIndex === 0}
											onClick={() => setActiveStepIndex((i) => Math.max(0, i - 1))}
											className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium text-ink-2 transition-colors hover:bg-hover hover:text-ink disabled:opacity-40"
										>
											<Icon name="arrow-left" size={16} />
											<Trans>Previous step</Trans>
										</button>
										<span className="font-mono text-xs text-ink-3">
											{activeStepIndex + 1} / {TUTORIAL_STEPS.length}
										</span>
										<button
											type="button"
											disabled={activeStepIndex === TUTORIAL_STEPS.length - 1}
											onClick={() => setActiveStepIndex((i) => Math.min(TUTORIAL_STEPS.length - 1, i + 1))}
											className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium text-accent-text transition-colors hover:bg-accent-soft disabled:opacity-40"
										>
											<Trans>Next step</Trans>
											<Icon name="arrow-right" size={16} />
										</button>
									</div>
								</div>

								{/* Step-specific UI Preview */}
								<div className="flex flex-col justify-center">
									<TutorialStepVisual stepId={activeStep.id} />
								</div>
							</div>
						)}
					</div>
				</section>

				{/* Reactive Apply Enhancements Grid */}
				<section id="enhancements" className="scroll-mt-20 border-b border-line bg-bg px-5 py-16 sm:px-8 sm:py-20">
					<div className="mx-auto max-w-7xl">
						<div className="max-w-3xl">
							<p className="font-mono text-xs font-semibold tracking-wider text-accent-text uppercase">
								<Trans>Reactive Apply enhancements</Trans>
							</p>
							<h2 className="mt-2 font-display text-3xl leading-tight font-semibold sm:text-4xl">
								<Trans>What Reactive Apply adds on top of Reactive Resume</Trans>
							</h2>
							<p className="mt-3 text-base leading-7 text-ink-2">
								<Trans>
									Reactive Resume handles document design and interview preparation; Reactive Apply closes the
									operational gaps around finding postings, fitting strict page budgets, bundling cover letters, and
									keeping your tracker accurate without manual data entry.
								</Trans>
							</p>
						</div>

						<div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
							<EnhancementCard
								icon="RSS"
								fallbackIcon="magnifying-glass"
								badge={t`Discovery`}
								title={t`Direct ATS & JobSpy Feed`}
								description={t`Polls Greenhouse, Lever, Ashby, and Remotive JSON boards (plus optional JobSpy multi-board scraping) into a weighted PostgreSQL GIN full-text index.`}
							/>
							<EnhancementCard
								icon="scissors"
								badge={t`1-Page Fit`}
								title={t`Modular Excerpt Budget Fitter`}
								description={t`Scores skill-tagged bullets and projects against the job description and packs optional items greedily via Forme WASM so your resume never spills onto page two.`}
							/>
							<EnhancementCard
								icon="file-pdf"
								badge={t`Export`}
								title={t`2-Page Cover Letter + Resume PDF`}
								description={t`Merges your edited 1-page cover letter and fitted 1-page resume losslessly with pdf-lib, preserving vector text, embedded fonts, and clickable links.`}
							/>
							<EnhancementCard
								icon="link"
								badge={t`Engagement`}
								title={t`Hosted Link Hub & Open Signals`}
								description={t`Mints an opaque /u/handle/token referral URL per application, injects it into your PDF headers, and counts human opens and clicks while filtering bots.`}
							/>
							<EnhancementCard
								icon="puzzle-piece"
								badge={t`Intake`}
								title={t`MV3 Extension, ATS URLs & Share Sheet`}
								description={t`Clips clean job descriptions from LinkedIn, Indeed, Workday, Greenhouse, Lever, and Ashby in a browser side panel, or resolves pasted ATS URLs and mobile shares.`}
							/>
							<EnhancementCard
								icon="envelope-open"
								badge={t`Email Sync`}
								title={t`Read-Only Gmail & IMAP Automation`}
								description={t`Classifies receipts, rejections, pre-screens, coding challenges, and interview invites in memory using ATS rules + local CPU scoring without storing raw email bodies.`}
							/>
							<EnhancementCard
								icon="funnel"
								badge={t`Tracker`}
								title={t`Under Consideration Default View`}
								description={t`Displays active applications (Applied, Screening, Interview, Offer) by default while keeping unsubmitted drafts and closed roles behind one-click filter chips.`}
							/>
							<EnhancementCard
								icon="shield-check"
								badge={t`Privacy & Push`}
								title={t`AES-256-GCM Crypto & Web Push`}
								description={t`Protects mailbox credentials and push endpoints with HKDF-derived per-user AES-256-GCM keys and delivers VAPID Browser Web Push alerts on recruiter replies.`}
							/>
						</div>
					</div>
				</section>

				{/* Base Reactive Resume Capabilities */}
				<section id="foundation" className="scroll-mt-20 border-b border-line bg-sunken px-5 py-16 sm:px-8 sm:py-20">
					<div className="mx-auto max-w-7xl">
						<div className="grid gap-10 lg:grid-cols-[0.9fr_1.1fr] lg:items-start">
							<div>
								<p className="font-mono text-xs font-semibold tracking-wider text-accent-text uppercase">
									<Trans>Base platform included</Trans>
								</p>
								<h2 className="mt-2 font-display text-3xl leading-tight font-semibold sm:text-4xl">
									<Trans>Every core Reactive Resume capability</Trans>
								</h2>
								<p className="mt-3 text-base leading-7 text-ink-2">
									<Trans>
										Reactive Apply is built directly on Reactive Resume v6, preserving its full resume studio, template
										library, career knowledge vault, interview coaching tools, and native mobile support.
									</Trans>
								</p>
								<div className="mt-6 flex flex-wrap gap-3">
									<Link
										to="/resume-templates"
										className="inline-flex h-10 items-center gap-2 rounded-md border border-line-2 bg-raised px-4 text-sm font-medium text-ink transition-colors hover:bg-hover"
									>
										<Icon name="layout" size={16} />
										<Trans>Explore templates</Trans>
									</Link>
									<Link
										to="/ats-checker"
										className="inline-flex h-10 items-center gap-2 rounded-md border border-line-2 bg-raised px-4 text-sm font-medium text-ink transition-colors hover:bg-hover"
									>
										<Icon name="check-square-offset" size={16} />
										<Trans>Test a PDF in ATS checker</Trans>
									</Link>
								</div>
							</div>

							<div className="grid gap-4 sm:grid-cols-2">
								<FoundationCard
									icon="pencil-simple-line"
									title={t`Structured Editor & Print Templates`}
									description={t`Design single-column and two-column resumes and cover letters with live PDF preview, custom typography, color palettes, PDF/DOCX import, and Word or JSON export.`}
								/>
								<FoundationCard
									icon="books"
									title={t`Career Knowledge Vault`}
									description={t`Store verified career facts, quantified accomplishments, STAR interview stories, and reusable application answers once so tailoring never invents unsupported claims.`}
								/>
								<FoundationCard
									icon="chats-circle"
									title={t`Interview Briefings, Practice & Offers`}
									description={t`Prepare for upcoming rounds with role-specific briefings, interactive Q&A practice, post-interview debrief transcripts, and structured multi-currency offer comparisons.`}
								/>
								<FoundationCard
									icon="key"
									title={t`Bring Your Own AI & Open Data`}
									description={t`Connect OpenAI, Anthropic, Gemini, Groq, Mistral, Ollama, or any compatible endpoint with explicit disclosure controls—or use every manual builder and sync tool without AI.`}
								/>
							</div>
						</div>
					</div>
				</section>

				{/* 56-Locale Language Directory (preserves SEO & locale-switching contract) */}
				<Languages />

				{/* Quick-Start Checklist & Closing CTA */}
				<section className="border-t border-line bg-sunken px-5 py-16 sm:px-8 sm:py-20">
					<div className="mx-auto max-w-5xl rounded-2xl border border-line bg-raised p-8 shadow-sm sm:p-10">
						<div className="grid gap-8 lg:grid-cols-[1.2fr_0.8fr] lg:items-center">
							<div>
								<p className="font-mono text-xs font-semibold tracking-wider text-accent-text uppercase">
									<Trans>First five minutes after sign-in</Trans>
								</p>
								<h2 className="mt-2 font-display text-2xl leading-tight font-semibold sm:text-3xl">
									<Trans>Three steps to set up your workspace</Trans>
								</h2>
								<ol className="mt-5 space-y-3 text-sm leading-6 text-ink-2">
									<li className="flex items-start gap-3">
										<span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-accent-soft font-mono text-xs font-semibold text-accent-text">
											1
										</span>
										<span>
											<Trans>
												Import your current resume PDF or DOCX (and tag optional bullets with skill keywords if you want
												automatic 1-page fitting).
											</Trans>
										</span>
									</li>
									<li className="flex items-start gap-3">
										<span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-accent-soft font-mono text-xs font-semibold text-accent-text">
											2
										</span>
										<span>
											<Trans>
												Set target roles and salary/remote requirements in Career → Preferences, and optionally enable
												Gmail, IMAP, or Hosted Link Hub in Settings → Preferences.
											</Trans>
										</span>
									</li>
									<li className="flex items-start gap-3">
										<span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-accent-soft font-mono text-xs font-semibold text-accent-text">
											3
										</span>
										<span>
											<Trans>
												Pick a role from Today → Matched jobs (or clip one with the browser extension) and export your
												combined 2-page Cover Letter + Resume PDF.
											</Trans>
										</span>
									</li>
								</ol>
							</div>

							<div className="flex flex-col items-start gap-3 lg:items-end">
								<CtaLink size="closing" />
								<p className="text-xs leading-5 text-ink-3 lg:text-end">
									<Trans>Free and open-source · No credit card or AI key required to start</Trans>
								</p>
							</div>
						</div>
					</div>
				</section>
			</main>

			<LandingFooter />
		</div>
	);
}

function HeroApplicationPacketCard() {
	return (
		<div className="overflow-hidden rounded-2xl border border-line bg-raised shadow-e2">
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface px-5 py-3.5">
				<div className="flex items-center gap-2">
					<span className="inline-flex size-7 items-center justify-center rounded-md bg-accent-soft font-mono text-xs font-semibold text-accent-text">
						CL
					</span>
					<div>
						<p className="text-sm font-semibold">
							<Trans>Staff Systems Engineer</Trans>
						</p>
						<p className="text-xs text-ink-3">
							<Trans>Fictional Cedar Labs · Remote (US) · Ashby ATS</Trans>
						</p>
					</div>
				</div>
				<span className="rounded-full bg-accent-soft px-3 py-1 text-xs font-semibold text-accent-text">
					<Trans>Under Consideration · Applied</Trans>
				</span>
			</div>

			<div className="divide-y divide-line px-5">
				<div className="flex items-start gap-3.5 py-4">
					<span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface text-accent-text">
						<Icon name="compass" size={18} />
					</span>
					<div className="min-w-0 flex-1">
						<div className="flex items-center justify-between gap-2">
							<p className="text-xs font-semibold tracking-wide text-ink-3 uppercase">
								<Trans>1. Matched in Discovery Feed</Trans>
							</p>
							<span className="font-mono text-xs text-ink-3">
								<Trans>USD 175k–205k / yr</Trans>
							</span>
						</div>
						<p className="mt-1 text-sm text-ink-2">
							<Trans>Matched target role “Systems Engineer”, Remote preference, and Distributed Systems tags.</Trans>
						</p>
					</div>
				</div>

				<div className="flex items-start gap-3.5 py-4">
					<span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface text-accent-text">
						<Icon name="file-pdf" size={18} />
					</span>
					<div className="min-w-0 flex-1">
						<div className="flex items-center justify-between gap-2">
							<p className="text-xs font-semibold tracking-wide text-ink-3 uppercase">
								<Trans>2. Submission Packet Exported</Trans>
							</p>
							<span className="rounded bg-surface px-2 py-0.5 font-mono text-xs text-ink-2">
								<Trans>2 pages · Forme WASM</Trans>
							</span>
						</div>
						<p className="mt-1 text-sm text-ink-2">
							<Trans>
								Page 1 tailored cover letter + Page 2 one-page resume (6 of 9 modular excerpts fitted cleanly).
							</Trans>
						</p>
					</div>
				</div>

				<div className="flex items-start gap-3.5 py-4">
					<span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface text-accent-text">
						<Icon name="link" size={18} />
					</span>
					<div className="min-w-0 flex-1">
						<div className="flex items-center justify-between gap-2">
							<p className="text-xs font-semibold tracking-wide text-ink-3 uppercase">
								<Trans>3. Per-Application Link Hub</Trans>
							</p>
							<span className="font-mono text-xs text-accent-text">/u/alex/k7m9x2p4</span>
						</div>
						<p className="mt-1 text-sm text-ink-2">
							<Trans>2 verified human opens · 1 GitHub repository click (automated link scanners ignored).</Trans>
						</p>
					</div>
				</div>

				<div className="flex items-start gap-3.5 py-4">
					<span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface text-accent-text">
						<Icon name="envelope-simple" size={18} />
					</span>
					<div className="min-w-0 flex-1">
						<div className="flex items-center justify-between gap-2">
							<p className="text-xs font-semibold tracking-wide text-ink-3 uppercase">
								<Trans>4. Read-Only Inbox Sync</Trans>
							</p>
							<span className="font-mono text-xs text-ink-3">
								<Trans>Auto-promoted</Trans>
							</span>
						</div>
						<p className="mt-1 text-sm text-ink-2">
							<Trans>
								“Thank you for applying to Cedar Labs” receipt detected via Gmail sync; promoted Draft → Applied.
							</Trans>
						</p>
					</div>
				</div>
			</div>
		</div>
	);
}

function TutorialStepVisual({ stepId }: { stepId: TutorialStepId }) {
	if (stepId === "discover") {
		return (
			<div className="rounded-xl border border-line bg-bg p-5">
				<div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
					<span className="text-xs font-semibold text-ink-2">
						<Trans>Today → Matched jobs (PostgreSQL GIN ranked)</Trans>
					</span>
					<div className="flex items-center gap-1.5 font-mono text-[11px] text-ink-3">
						<span className="rounded bg-surface px-2 py-0.5">
							<Trans>Remote only</Trans>
						</span>
						<span className="rounded bg-surface px-2 py-0.5">
							<Trans>Senior</Trans>
						</span>
					</div>
				</div>
				<div className="mt-3 space-y-2.5">
					<div className="rounded-lg border border-line bg-raised p-3.5">
						<div className="flex items-start justify-between gap-2">
							<div>
								<p className="text-sm font-semibold">
									<Trans>Senior Backend Engineer</Trans>
								</p>
								<p className="text-xs text-ink-3">
									<Trans>Fictional Pine Systems · Remote · USD 165,000–190,000 / year · greenhouse</Trans>
								</p>
							</div>
							<span className="rounded bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-text">
								<Trans>Tailor & draft</Trans>
							</span>
						</div>
						<p className="mt-2 text-xs text-accent-text">
							<Trans>Matches: Backend Engineer · Remote · Go · PostgreSQL</Trans>
						</p>
					</div>
					<div className="rounded-lg border border-line bg-surface p-3 text-xs text-ink-2">
						<p className="font-medium text-ink">
							<Trans>Also works on external job boards:</Trans>
						</p>
						<p className="mt-1 text-ink-3">
							<Trans>
								Click the Companion MV3 Extension on LinkedIn, Indeed, or Workday to clip the clean job description
								straight into a new Draft without copying navigation clutter.
							</Trans>
						</p>
					</div>
				</div>
			</div>
		);
	}

	if (stepId === "excerpts") {
		return (
			<div className="rounded-xl border border-line bg-bg p-5">
				<div className="flex items-center justify-between border-b border-line pb-3">
					<span className="text-xs font-semibold text-ink-2">
						<Trans>Modular Excerpt 1-Page Budget Fitter</Trans>
					</span>
					<span className="rounded-full bg-accent-soft px-2.5 py-0.5 font-mono text-xs font-semibold text-accent-text">
						<Trans>Page budget: 1.0 / 1 page</Trans>
					</span>
				</div>
				<div className="mt-3 space-y-2 text-xs">
					<div className="flex items-center justify-between rounded-lg border border-line bg-raised px-3 py-2.5">
						<div>
							<p className="font-semibold text-ink">
								<Trans>Core Experience — Distributed Queue Migration</Trans>
							</p>
							<p className="text-ink-3">
								<Trans>Required item · Always included</Trans>
							</p>
						</div>
						<span className="rounded bg-surface px-2 py-0.5 font-mono text-ink-2">
							<Trans>Locked</Trans>
						</span>
					</div>
					<div className="flex items-center justify-between rounded-lg border border-accent/40 bg-raised px-3 py-2.5">
						<div>
							<p className="font-semibold text-ink">
								<Trans>Optional Excerpt — PostgreSQL Query Planner Tuning</Trans>
							</p>
							<p className="text-accent-text">
								<Trans>Skill tags matched: postgresql, indexing, latency (+94 fit)</Trans>
							</p>
						</div>
						<span className="rounded bg-accent-soft px-2 py-0.5 font-mono font-medium text-accent-text">
							<Trans>Included</Trans>
						</span>
					</div>
					<div className="flex items-center justify-between rounded-lg border border-line bg-surface px-3 py-2.5 opacity-75">
						<div>
							<p className="font-medium text-ink-2">
								<Trans>Optional Excerpt — Legacy iOS Prototype (2021)</Trans>
							</p>
							<p className="text-ink-3">
								<Trans>0 matching tags · Omitted to prevent 2-page overflow</Trans>
							</p>
						</div>
						<span className="rounded bg-bg px-2 py-0.5 font-mono text-ink-3">
							<Trans>Trimmed</Trans>
						</span>
					</div>
				</div>
			</div>
		);
	}

	if (stepId === "packet") {
		return (
			<div className="rounded-xl border border-line bg-bg p-5">
				<div className="flex items-center justify-between border-b border-line pb-3">
					<span className="text-xs font-semibold text-ink-2">
						<Trans>Combined 2-Page PDF + Injected Link Hub Header</Trans>
					</span>
					<span className="font-mono text-xs text-accent-text">submission-packet.pdf</span>
				</div>
				<div className="mt-3 grid gap-3 sm:grid-cols-2">
					<div className="rounded-lg border border-line bg-raised p-3.5">
						<p className="font-mono text-[11px] text-ink-3">
							<Trans>PAGE 1 · COVER LETTER</Trans>
						</p>
						<p className="mt-1.5 text-xs font-semibold">Alex Rivera</p>
						<p className="font-mono text-[11px] [overflow-wrap:anywhere] text-accent-text">
							applicant.observalabs.link/u/alex/k7m9x2p4
						</p>
						<div className="mt-2.5 space-y-1.5 text-[11px] leading-4 text-ink-2">
							<p>
								<Trans>Editable cover letter body grounded in your verified Knowledge facts and role prompt…</Trans>
							</p>
						</div>
					</div>
					<div className="rounded-lg border border-line bg-raised p-3.5">
						<p className="font-mono text-[11px] text-ink-3">
							<Trans>PAGE 2 · 1-PAGE RESUME</Trans>
						</p>
						<p className="mt-1.5 text-xs font-semibold">Alex Rivera</p>
						<p className="font-mono text-[11px] [overflow-wrap:anywhere] text-accent-text">
							applicant.observalabs.link/u/alex/k7m9x2p4
						</p>
						<div className="mt-2.5 space-y-1.5 text-[11px] leading-4 text-ink-2">
							<p>
								<Trans>Matching template typography, vector links, and 1-page Forme-fitted excerpts…</Trans>
							</p>
						</div>
					</div>
				</div>
			</div>
		);
	}

	if (stepId === "inbox") {
		return (
			<div className="rounded-xl border border-line bg-bg p-5">
				<div className="flex items-center justify-between border-b border-line pb-3">
					<span className="text-xs font-semibold text-ink-2">
						<Trans>3-Stage In-Memory Email Triage (Zero Raw Bodies Stored)</Trans>
					</span>
					<span className="font-mono text-[11px] text-ink-3">Gmail / TLS IMAP</span>
				</div>
				<div className="mt-3 space-y-2.5 text-xs">
					<div className="rounded-lg border border-line bg-raised p-3">
						<div className="flex items-center justify-between">
							<span className="font-semibold text-ink">
								<Trans>Matched Receipt · Cedar Labs</Trans>
							</span>
							<span className="rounded bg-accent-soft px-2 py-0.5 font-medium text-accent-text">
								<Trans>Draft → Applied</Trans>
							</span>
						</div>
						<p className="mt-1 text-ink-3">
							<Trans>Promoted automatically to Under Consideration.</Trans>
						</p>
					</div>
					<div className="rounded-lg border border-line bg-raised p-3">
						<div className="flex items-center justify-between">
							<span className="font-semibold text-ink">
								<Trans>Coding Challenge · Harbor AI</Trans>
							</span>
							<span className="rounded bg-accent-soft px-2 py-0.5 font-medium text-accent-text">
								<Trans>Web Push sent</Trans>
							</span>
						</div>
						<p className="mt-1 text-ink-3">
							<Trans>Surfaced in Today → Needs you with direct links to the application and source email.</Trans>
						</p>
					</div>
					<div className="rounded-lg border border-line bg-surface p-3">
						<div className="flex items-center justify-between gap-2">
							<span className="font-medium text-ink">
								<Trans>Unmatched Quick-Apply Receipt · Northwind</Trans>
							</span>
							<span className="font-mono text-[11px] text-accent-text">
								<Trans>[Add as applied] [Dismiss]</Trans>
							</span>
						</div>
					</div>
				</div>
			</div>
		);
	}

	return (
		<div className="rounded-xl border border-line bg-bg p-5">
			<div className="flex items-center justify-between border-b border-line pb-3">
				<span className="text-xs font-semibold text-ink-2">
					<Trans>Applications Board · Default Filter: Under Consideration</Trans>
				</span>
				<div className="flex items-center gap-1.5 text-[11px]">
					<span className="rounded bg-accent-soft px-2 py-0.5 font-medium text-accent-text">
						<Trans>Active (4)</Trans>
					</span>
					<span className="rounded bg-surface px-2 py-0.5 text-ink-3">
						<Trans>Saved drafts (2)</Trans>
					</span>
				</div>
			</div>
			<div className="mt-3 space-y-2.5 text-xs">
				<div className="flex items-center justify-between rounded-lg border border-line bg-raised p-3">
					<div>
						<p className="font-semibold text-ink">
							<Trans>Cedar Labs · Staff Systems Engineer</Trans>
						</p>
						<p className="text-ink-3">
							<Trans>Interview round scheduled · 2 Link Hub opens · Briefing ready</Trans>
						</p>
					</div>
					<span className="rounded bg-accent-soft px-2 py-0.5 font-medium text-accent-text">
						<Trans>Prepare</Trans>
					</span>
				</div>
				<div className="flex items-center justify-between rounded-lg border border-line bg-raised p-3">
					<div>
						<p className="font-semibold text-ink">
							<Trans>Harbor AI · Principal Platform Engineer</Trans>
						</p>
						<p className="text-ink-3">
							<Trans>Screening · Technical assessment due Friday</Trans>
						</p>
					</div>
					<span className="rounded bg-surface px-2 py-0.5 font-medium text-ink-2">
						<Trans>Open workspace</Trans>
					</span>
				</div>
			</div>
		</div>
	);
}

function EnhancementCard({
	icon,
	fallbackIcon,
	badge,
	title,
	description,
}: {
	icon: string;
	fallbackIcon?: IconName;
	badge: string;
	title: string;
	description: string;
}) {
	const resolvedIcon = (fallbackIcon ?? icon) as IconName;
	return (
		<div className="flex flex-col rounded-xl border border-line bg-surface p-5 transition-colors hover:border-line-2">
			<div className="flex items-center justify-between gap-2">
				<span className="inline-flex size-9 items-center justify-center rounded-lg bg-raised text-accent-text shadow-2xs">
					<Icon name={resolvedIcon} size={18} />
				</span>
				<span className="rounded-full bg-raised px-2.5 py-0.5 font-mono text-[11px] font-medium text-ink-3">
					{badge}
				</span>
			</div>
			<h3 className="mt-4 text-base leading-snug font-semibold text-ink">{title}</h3>
			<p className="mt-2 text-sm leading-6 text-ink-2">{description}</p>
		</div>
	);
}

function FoundationCard({ icon, title, description }: { icon: IconName; title: string; description: string }) {
	return (
		<div className="rounded-xl border border-line bg-raised p-5">
			<span className="inline-flex size-9 items-center justify-center rounded-lg bg-accent-soft text-accent-text">
				<Icon name={icon} size={18} />
			</span>
			<h3 className="mt-3.5 text-base leading-snug font-semibold text-ink">{title}</h3>
			<p className="mt-1.5 text-sm leading-6 text-ink-2">{description}</p>
		</div>
	);
}
