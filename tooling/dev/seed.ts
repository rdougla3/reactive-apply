import type {
	ApplicationClosedReason,
	ApplicationStatus,
	ApplicationTimelineEntry,
	Contact,
} from "@reactive-resume/schema/applications/data";
import type { CareerProfileData, CareerSource, CareerStoryData, FactCategory } from "@reactive-resume/schema/career";
import type { CoverLetterLayout, CoverLetterStyle } from "@reactive-resume/schema/cover-letter/data";
import type { ResumeData } from "@reactive-resume/schema/resume/data";
import { fileURLToPath } from "node:url";
import { compare, hash } from "bcryptjs";
import { Pool } from "pg";
import { applicationTimelineEntrySchema, contactSchema } from "@reactive-resume/schema/applications/data";
import { careerProfileDataSchema, careerSourceSchema, careerStoryInputSchema } from "@reactive-resume/schema/career";
import { coverLetterStyleSchema } from "@reactive-resume/schema/cover-letter/data";
import { normalizedJobPostingSchema } from "@reactive-resume/schema/job-feed";
import { resumeDataSchema } from "@reactive-resume/schema/resume/data";
import { sampleResumeData } from "@reactive-resume/schema/resume/sample";
import { generateId } from "@reactive-resume/utils/string";

const DEFAULT_DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/postgres";
const LOCAL_DATABASE_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

// Matches packages/auth/src/config.ts (bcryptjs, 10 rounds) so seeded accounts sign in directly.
const BCRYPT_ROUNDS = 10;

export const DEV_SEED_JOB_PREFIX = "dev-seed:";

export type SeedResumeSpec = {
	key: string;
	name: string;
	slug: string;
	isPrimary: boolean;
	tags: string[];
	applicationKey?: string;
	data: ResumeData;
};

export type SeedCoverLetterSpec = {
	key: string;
	name: string;
	layout: CoverLetterLayout;
	recipientName: string;
	recipientCompany: string;
	letterDate: string;
	greeting: string | null;
	signOff: string | null;
	content: string;
	style: CoverLetterStyle;
	sourceResumeKey?: string;
	sourceApplicationKey?: string;
};

export type SeedApplicationSpec = {
	key: string;
	company: string;
	role: string;
	location: string;
	salary: string;
	status: ApplicationStatus;
	closedReason?: ApplicationClosedReason;
	resumeKey?: string;
	coverLetterKey?: string;
	source: string;
	sourceUrl: string;
	jobDescription: string;
	requirements: string[];
	notes: string;
	contacts: Contact[];
	activity: ApplicationTimelineEntry[];
	appliedAt: Date;
	submittedAt: Date | null;
	followUpAt: Date | null;
	followUpNote: string | null;
};

export type SeedFactSpec = {
	sourceKey: string;
	text: string;
	category: FactCategory;
	source: CareerSource;
};

export type SeedScheduleSpec = {
	kind: string;
	discoveryPolicy: string | null;
	query: string;
	locale: string;
	timezone: string;
	enabled: boolean;
	email: boolean;
	nextRunAt: Date;
	intervalDays: number | null;
};

export type SeedAccountSpec = {
	email: string;
	password: string;
	username: string;
	name: string;
	timezone: string;
	summary: string;
	profile: CareerProfileData | null;
	resumes: SeedResumeSpec[];
	coverLetters: SeedCoverLetterSpec[];
	applications: SeedApplicationSpec[];
	facts: SeedFactSpec[];
	stories: CareerStoryData[];
	schedules: SeedScheduleSpec[];
};

export type SeedJobPostingSpec = {
	externalKey: string;
	source: "greenhouse" | "lever" | "ashby" | "remotive";
	company: string;
	title: string;
	location: string;
	isRemote: boolean;
	experienceLevel: "senior" | "staff";
	salaryMin: number;
	salaryMax: number;
	currency: string;
	applyUrl: string;
	description: string;
	postedAt: Date;
	expiresAt: Date;
	workplace: "remote" | "hybrid";
	allowedCountries: string[];
};

export type SeedBundle = {
	accounts: SeedAccountSpec[];
	jobPostings: SeedJobPostingSpec[];
};

export type SeedRunOptions = {
	databaseUrl?: string;
	reset?: boolean;
	allowNonLocal?: boolean;
};

export type SeedAccountResult = {
	email: string;
	password: string;
	name: string;
	summary: string;
	status: "created" | "reset" | "skipped";
};

export type SeedRunResult = {
	accounts: SeedAccountResult[];
	jobPostingsUpserted: number;
};

export function assertLocalDatabaseUrl(rawUrl: string, options: { allowNonLocal?: boolean | undefined } = {}): URL {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		throw new Error(`Invalid DATABASE_URL: ${rawUrl}`);
	}

	if (!options.allowNonLocal && !LOCAL_DATABASE_HOSTS.has(parsed.hostname)) {
		throw new Error(
			`Refusing to seed non-local database (${parsed.hostname}). Pass --allow-non-local only if you intentionally want to seed a non-local database.`,
		);
	}

	return parsed;
}

export function hashBetterAuthPassword(password: string): Promise<string> {
	return hash(password, BCRYPT_ROUNDS);
}

export function verifyBetterAuthPassword(passwordHash: string, password: string): Promise<boolean> {
	return compare(password, passwordHash);
}

function addDays(base: Date, days: number): Date {
	return new Date(base.getTime() + days * 86_400_000);
}

function formatIsoDate(date: Date): string {
	return date.toISOString().slice(0, 10);
}

function createResumeData(overrides: {
	name: string;
	headline: string;
	email: string;
	location: string;
	summaryHtml?: string;
}): ResumeData {
	const clone = structuredClone(sampleResumeData);
	clone.basics.name = overrides.name;
	clone.basics.headline = overrides.headline;
	clone.basics.email = overrides.email;
	clone.basics.phone = "+1 (555) 010-4200";
	clone.basics.location = overrides.location;
	clone.basics.website = {
		url: `https://example.com/${overrides.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
		label: `${overrides.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.example.com`,
	};
	if (overrides.summaryHtml) {
		clone.summary.content = overrides.summaryHtml;
	}
	return resumeDataSchema.parse(clone);
}

function createCoverLetterStyle(resumeData: ResumeData): CoverLetterStyle {
	const { notes: _notes, layout: _layout, ...metadata } = resumeData.metadata;
	return coverLetterStyleSchema.parse({
		basics: structuredClone(resumeData.basics),
		picture: structuredClone(resumeData.picture),
		metadata: structuredClone(metadata),
		sectionId: "cover-letter",
		itemId: "body",
	});
}

function parseActivity(entries: ApplicationTimelineEntry[]): ApplicationTimelineEntry[] {
	return entries.map((entry) => applicationTimelineEntrySchema.parse(entry));
}

function parseContacts(contacts: Contact[]): Contact[] {
	return contacts.map((contact) => contactSchema.parse(contact));
}

export function buildSeedData(now = new Date()): SeedBundle {
	const todayIso = formatIsoDate(now);

	const draftsResumeData = createResumeData({
		name: "Sam Drafts",
		headline: "Senior Full-Stack Engineer | TypeScript, React & PostgreSQL",
		email: "drafts@example.com",
		location: "Chicago, IL",
		summaryHtml:
			"<p>Full-stack product engineer with 7+ years shipping customer-facing web applications, design systems, and PostgreSQL-backed APIs.</p>",
	});

	const activeMasterResumeData = createResumeData({
		name: "Jordan Active",
		headline: "Staff Software Engineer | Distributed Systems & Developer Platforms",
		email: "active@example.com",
		location: "San Francisco, CA",
		summaryHtml:
			"<p>Staff software engineer with 9+ years leading high-throughput API platforms, developer tooling, and resilient cloud infrastructure.</p>",
	});

	const activeStripeResumeData = createResumeData({
		name: "Jordan Active",
		headline: "Staff Platform Engineer | Payments Reliability & API Infrastructure",
		email: "active@example.com",
		location: "San Francisco, CA",
		summaryHtml:
			"<p>Platform architect focused on idempotent financial workflows, low-latency service meshes, and zero-downtime PostgreSQL migrations at global scale.</p>",
	});

	const draftsProfile = careerProfileDataSchema.parse({
		targetRoles: ["Senior Software Engineer", "Full-Stack Engineer", "Product Engineer"],
		excludedKeywords: ["unpaid", "commission only"],
		experienceLevels: ["senior"],
		trackedAtsBoards: [{ provider: "ashby", slug: "linear" }],
		locations: ["Remote", "Chicago, IL"],
		priorities: "Product-minded engineering teams with strong craft and clear ownership.",
		minBase: { amount: 160_000, currency: "USD", period: "year" },
		maxOfficeDays: 2,
		noticeWeeks: 2,
		memoryMode: "ask",
		searchRegions: ["US"],
	});

	const activeProfile = careerProfileDataSchema.parse({
		targetRoles: ["Staff Software Engineer", "Senior Backend Engineer", "Platform Engineer"],
		excludedKeywords: ["crypto", "gambling"],
		experienceLevels: ["senior", "staff"],
		trackedAtsBoards: [
			{ provider: "greenhouse", slug: "stripe" },
			{ provider: "ashby", slug: "linear" },
		],
		locations: ["Remote", "San Francisco, CA", "Seattle, WA"],
		priorities: "High-autonomy platform teams, strong reliability culture, and sustainable pace.",
		minBase: { amount: 185_000, currency: "USD", period: "year" },
		maxOfficeDays: 2,
		noticeWeeks: 2,
		memoryMode: "ask",
		searchRegions: ["US"],
	});

	const activeFacts: SeedFactSpec[] = [
		{
			sourceKey: "dev-seed:fact-latency",
			text: "Led an API gateway migration that cut p99 checkout latency from 420ms to 115ms across 18M daily requests.",
			category: "accomplishment",
			source: careerSourceSchema.parse({
				kind: "manual",
				id: "dev-seed-fact-1",
				quote: "Cut p99 checkout latency from 420ms to 115ms across 18M daily requests.",
			}),
		},
		{
			sourceKey: "dev-seed:fact-postgres",
			text: "Operated multi-terabyte PostgreSQL clusters with zero-downtime logical replication upgrades and automated failover drills.",
			category: "experience",
			source: careerSourceSchema.parse({
				kind: "manual",
				id: "dev-seed-fact-2",
				quote: "Zero-downtime logical replication upgrades on multi-terabyte PostgreSQL clusters.",
			}),
		},
		{
			sourceKey: "dev-seed:fact-stack",
			text: "Production expertise in TypeScript, Go, PostgreSQL, Redis, Kubernetes, and OpenTelemetry observability.",
			category: "skill",
			source: careerSourceSchema.parse({
				kind: "manual",
				id: "dev-seed-fact-3",
				quote: "TypeScript, Go, PostgreSQL, Redis, Kubernetes, and OpenTelemetry.",
			}),
		},
	];

	const activeStories: CareerStoryData[] = [
		careerStoryInputSchema.parse({
			applicationId: null,
			title: "Zero-downtime billing ledger migration",
			situation:
				"Our legacy billing service hit write-lock contention during end-of-month invoicing, delaying customer receipts by up to 40 minutes.",
			task: "Design and execute a migration to a partitioned ledger schema without pausing live payment webhooks or losing auditability.",
			action:
				"Built a dual-write shadow pipeline with deterministic parity checks, rolled out read traffic incrementally behind feature flags, and ran load rehearsals against anonymized production replays.",
			result:
				"Completed the cutover with zero dropped webhooks, reduced end-of-month invoice processing from 40 minutes to 3 minutes, and cut database CPU utilization by 55%.",
			reflection:
				"Investing early in automated shadow-diff tooling made the final cutover boring and gave finance and support full confidence.",
			factIds: [],
			tags: ["architecture", "reliability", "leadership"],
		}),
	];

	const accounts: SeedAccountSpec[] = [
		{
			email: "empty@example.com",
			password: "EmptyPass123!",
			username: "devempty",
			name: "Alex Empty",
			timezone: "America/New_York",
			summary: "Clean first-run state (0 docs, 0 apps, no preferences)",
			profile: null,
			resumes: [],
			coverLetters: [],
			applications: [],
			facts: [],
			stories: [],
			schedules: [],
		},
		{
			email: "drafts@example.com",
			password: "DraftsPass123!",
			username: "devdrafts",
			name: "Sam Drafts",
			timezone: "America/Chicago",
			summary: "Early search (1 resume, 1 letter, 2 saved drafts, preferences)",
			profile: draftsProfile,
			resumes: [
				{
					key: "base",
					name: "Full-Stack Engineer Base",
					slug: "full-stack-engineer-base",
					isPrimary: true,
					tags: ["base", "full-stack"],
					data: draftsResumeData,
				},
			],
			coverLetters: [
				{
					key: "general",
					name: "General Software Engineer Letter",
					layout: "structured",
					recipientName: "Hiring Team",
					recipientCompany: "",
					letterDate: todayIso,
					greeting: null,
					signOff: null,
					content:
						"<p>I enjoy building fast, reliable web applications where thoughtful engineering directly improves day-to-day workflows.</p><p>Across seven years of full-stack product work, I have partnered closely with design and customers to take complex features from prototype to resilient production systems.</p>",
					style: createCoverLetterStyle(draftsResumeData),
					sourceResumeKey: "base",
				},
			],
			applications: [
				{
					key: "linear",
					company: "Linear",
					role: "Senior Product Engineer",
					location: "Remote (US)",
					salary: "$180k - $210k",
					status: "saved",
					resumeKey: "base",
					source: "Ashby",
					sourceUrl: "https://jobs.ashbyhq.com/linear/senior-product-engineer",
					jobDescription:
						"Build high-craft web workflows with local-first sync, crisp keyboard interactions, and sub-50ms UI responsiveness.",
					requirements: [
						"5+ years building complex TypeScript and React applications",
						"Strong eye for interaction design and performance",
						"Experience with real-time sync or state management at scale",
					],
					notes: "Need to draft a tailored cover letter highlighting keyboard UX and performance work.",
					contacts: [],
					activity: parseActivity([
						{
							id: "seed-drafts-linear-saved",
							type: "stage",
							stage: "saved",
							at: addDays(now, -2),
							canonicalTransition: true,
							writeSequence: 1,
						},
					]),
					appliedAt: addDays(now, -2),
					submittedAt: null,
					followUpAt: null,
					followUpNote: null,
				},
				{
					key: "vercel",
					company: "Vercel",
					role: "Staff Frontend Engineer",
					location: "Remote (US)",
					salary: "$195k - $230k",
					status: "saved",
					resumeKey: "base",
					coverLetterKey: "general",
					source: "Greenhouse",
					sourceUrl: "https://boards.greenhouse.io/vercel/jobs/staff-frontend",
					jobDescription:
						"Lead developer dashboard architecture, build observability UX, and collaborate across design systems and runtime teams.",
					requirements: [
						"Deep TypeScript, React, and modern web performance expertise",
						"Track record of leading multi-team frontend architecture",
					],
					notes: "Ready for final review before submitting.",
					contacts: [],
					activity: parseActivity([
						{
							id: "seed-drafts-vercel-saved",
							type: "stage",
							stage: "saved",
							at: addDays(now, -1),
							canonicalTransition: true,
							writeSequence: 1,
						},
					]),
					appliedAt: addDays(now, -1),
					submittedAt: null,
					followUpAt: null,
					followUpNote: null,
				},
			],
			facts: [],
			stories: [],
			schedules: [],
		},
		{
			email: "active@example.com",
			password: "ActivePass123!",
			username: "devactive",
			name: "Jordan Active",
			timezone: "America/Los_Angeles",
			summary: "Active search (2 resumes, 2 letters, 6 apps across all stages, interview, facts & story)",
			profile: activeProfile,
			resumes: [
				{
					key: "master",
					name: "Master Software Engineer",
					slug: "master-software-engineer",
					isPrimary: true,
					tags: ["master", "platform"],
					data: activeMasterResumeData,
				},
				{
					key: "stripe",
					name: "Stripe Staff Platform Engineer",
					slug: "stripe-staff-platform-engineer",
					isPrimary: false,
					tags: ["tailored", "stripe"],
					applicationKey: "stripe",
					data: activeStripeResumeData,
				},
			],
			coverLetters: [
				{
					key: "general",
					name: "General Engineering Letter",
					layout: "structured",
					recipientName: "Engineering Hiring Team",
					recipientCompany: "",
					letterDate: todayIso,
					greeting: null,
					signOff: null,
					content:
						"<p>I specialize in building reliable developer platforms and high-throughput backend systems that teams love to operate.</p><p>Over the last nine years, I have led platform migrations, mentored senior engineers, and improved reliability metrics across critical customer workflows.</p>",
					style: createCoverLetterStyle(activeMasterResumeData),
					sourceResumeKey: "master",
				},
				{
					key: "stripe",
					name: "Stripe Platform Letter",
					layout: "structured",
					recipientName: "Platform Infrastructure Team",
					recipientCompany: "Stripe",
					letterDate: todayIso,
					greeting: null,
					signOff: null,
					content:
						"<p>Stripe's focus on API reliability and developer ergonomics aligns closely with the platform infrastructure work I have led for the past nine years.</p><p>Most recently, I led a zero-downtime billing ledger migration and cut p99 checkout latency from 420ms to 115ms across 18M daily requests. I would be thrilled to bring that rigor to Stripe's Platform Infrastructure team.</p>",
					style: createCoverLetterStyle(activeStripeResumeData),
					sourceResumeKey: "stripe",
					sourceApplicationKey: "stripe",
				},
			],
			applications: [
				{
					key: "stripe",
					company: "Stripe",
					role: "Staff Platform Engineer",
					location: "San Francisco, CA (Hybrid)",
					salary: "$225k - $265k",
					status: "interview",
					resumeKey: "stripe",
					coverLetterKey: "stripe",
					source: "Greenhouse",
					sourceUrl: "https://boards.greenhouse.io/stripe/jobs/staff-platform-engineer",
					jobDescription:
						"Architect reliable internal platforms, high-throughput API gateways, and resilient database infrastructure powering global payment flows.",
					requirements: [
						"8+ years designing distributed backend systems",
						"Deep experience with PostgreSQL, observability, and incident response",
						"Track record mentoring staff and senior engineers across teams",
					],
					notes: "System design round scheduled; review ledger migration story and idempotency tradeoffs.",
					contacts: parseContacts([
						{
							name: "Maya Chen",
							role: "Staff Technical Recruiter",
							type: "Recruiter",
							email: "maya.chen@example.com",
							phone: "",
						},
					]),
					activity: parseActivity([
						{
							id: "seed-active-stripe-applied",
							type: "stage",
							stage: "applied",
							at: addDays(now, -12),
							canonicalTransition: true,
							writeSequence: 1,
						},
						{
							id: "seed-active-stripe-screening",
							type: "stage",
							stage: "screening",
							at: addDays(now, -7),
							canonicalTransition: true,
							writeSequence: 2,
						},
						{
							id: "seed-active-stripe-interview",
							type: "stage",
							stage: "interview",
							at: addDays(now, -3),
							canonicalTransition: true,
							writeSequence: 3,
						},
						{
							id: "seed-active-stripe-round",
							type: "interview",
							at: addDays(now, 2),
							kind: "technical",
							durationMinutes: 60,
							location: "Zoom",
							notes: "Distributed systems architecture deep dive with platform staff engineers.",
							participants: [{ name: "Priya Nair", role: "Principal Engineer" }],
							audience: "practitioner",
							timezone: "America/Los_Angeles",
						},
					]),
					appliedAt: addDays(now, -12),
					submittedAt: addDays(now, -12),
					followUpAt: addDays(now, 3),
					followUpNote: "Send thank-you note to Priya and Maya after technical loop.",
				},
				{
					key: "datadog",
					company: "Datadog",
					role: "Senior Distributed Systems Engineer",
					location: "Remote (US)",
					salary: "$205k - $240k",
					status: "offer",
					resumeKey: "master",
					coverLetterKey: "general",
					source: "Greenhouse",
					sourceUrl: "https://boards.greenhouse.io/datadog/jobs/senior-distributed-systems",
					jobDescription:
						"Build high-volume telemetry ingestion pipelines and low-latency query engines for observability workloads.",
					requirements: [
						"Experience operating high-throughput streaming pipelines",
						"Strong Go or Rust systems programming fundamentals",
					],
					notes: "Verbal offer received; comparing equity refresh and start date options.",
					contacts: parseContacts([
						{
							name: "Devon Brooks",
							role: "Engineering Manager",
							type: "Hiring Manager",
							email: "devon.brooks@example.com",
							phone: "",
						},
					]),
					activity: parseActivity([
						{
							id: "seed-active-datadog-applied",
							type: "stage",
							stage: "applied",
							at: addDays(now, -21),
							canonicalTransition: true,
							writeSequence: 1,
						},
						{
							id: "seed-active-datadog-interview",
							type: "stage",
							stage: "interview",
							at: addDays(now, -10),
							canonicalTransition: true,
							writeSequence: 2,
						},
						{
							id: "seed-active-datadog-offer",
							type: "stage",
							stage: "offer",
							at: addDays(now, -1),
							canonicalTransition: true,
							writeSequence: 3,
						},
					]),
					appliedAt: addDays(now, -21),
					submittedAt: addDays(now, -21),
					followUpAt: addDays(now, 4),
					followUpNote: "Respond with compensation questions before written packet expires.",
				},
				{
					key: "figma",
					company: "Figma",
					role: "Senior Infrastructure Engineer",
					location: "San Francisco, CA (Hybrid)",
					salary: "$210k - $250k",
					status: "screening",
					resumeKey: "master",
					source: "Lever",
					sourceUrl: "https://jobs.lever.co/figma/senior-infrastructure-engineer",
					jobDescription: "Scale multiplayer backend infrastructure, database sharding, and deployment automation.",
					requirements: [
						"Production Kubernetes and Terraform experience",
						"Deep debugging skills in distributed Linux environments",
					],
					notes: "Recruiter screen went smoothly; waiting on hiring manager availability.",
					contacts: [],
					activity: parseActivity([
						{
							id: "seed-active-figma-applied",
							type: "stage",
							stage: "applied",
							at: addDays(now, -9),
							canonicalTransition: true,
							writeSequence: 1,
						},
						{
							id: "seed-active-figma-screening",
							type: "stage",
							stage: "screening",
							at: addDays(now, -4),
							canonicalTransition: true,
							writeSequence: 2,
						},
					]),
					appliedAt: addDays(now, -9),
					submittedAt: addDays(now, -9),
					followUpAt: addDays(now, 2),
					followUpNote: "Check in on hiring manager chat scheduling.",
				},
				{
					key: "cloudflare",
					company: "Cloudflare",
					role: "Systems Engineer, Workers Platform",
					location: "Remote (US)",
					salary: "$190k - $230k",
					status: "applied",
					resumeKey: "master",
					source: "Greenhouse",
					sourceUrl: "https://boards.greenhouse.io/cloudflare/jobs/systems-engineer-workers",
					jobDescription:
						"Build edge compute control-plane APIs, developer CLI workflows, and global deployment orchestration.",
					requirements: [
						"Strong TypeScript or Rust backend systems experience",
						"Familiarity with multi-region edge networking",
					],
					notes: "Submitted directly via careers page.",
					contacts: [],
					activity: parseActivity([
						{
							id: "seed-active-cloudflare-applied",
							type: "stage",
							stage: "applied",
							at: addDays(now, -5),
							canonicalTransition: true,
							writeSequence: 1,
						},
					]),
					appliedAt: addDays(now, -5),
					submittedAt: addDays(now, -5),
					followUpAt: null,
					followUpNote: null,
				},
				{
					key: "notion",
					company: "Notion",
					role: "Senior Product Infrastructure Engineer",
					location: "San Francisco, CA (Hybrid)",
					salary: "$200k - $245k",
					status: "saved",
					source: "Ashby",
					sourceUrl: "https://jobs.ashbyhq.com/notion/senior-product-infrastructure",
					jobDescription:
						"Design low-latency caching layers, data modeling APIs, and reliability guardrails for collaborative workspaces.",
					requirements: [
						"Experience scaling PostgreSQL and TypeScript services",
						"Strong cross-functional communication with product teams",
					],
					notes: "Saved from Roles feed; select a resume and draft cover letter when ready.",
					contacts: [],
					activity: parseActivity([
						{
							id: "seed-active-notion-saved",
							type: "stage",
							stage: "saved",
							at: addDays(now, -1),
							canonicalTransition: true,
							writeSequence: 1,
						},
					]),
					appliedAt: addDays(now, -1),
					submittedAt: null,
					followUpAt: null,
					followUpNote: null,
				},
				{
					key: "acme",
					company: "Acme Cloud",
					role: "Backend Platform Engineer",
					location: "Seattle, WA",
					salary: "$175k - $200k",
					status: "closed",
					closedReason: "not-selected",
					resumeKey: "master",
					source: "LinkedIn",
					sourceUrl: "https://example.com/jobs/acme-cloud-backend",
					jobDescription: "Maintain internal developer tooling and CI/CD build infrastructure.",
					requirements: ["Experience with Go, Docker, and cloud build pipelines"],
					notes: "Role filled internally after initial phone screen.",
					contacts: [],
					activity: parseActivity([
						{
							id: "seed-active-acme-applied",
							type: "stage",
							stage: "applied",
							at: addDays(now, -25),
							canonicalTransition: true,
							writeSequence: 1,
						},
						{
							id: "seed-active-acme-closed",
							type: "stage",
							stage: "closed",
							closedReason: "not-selected",
							at: addDays(now, -16),
							canonicalTransition: true,
							writeSequence: 2,
						},
					]),
					appliedAt: addDays(now, -25),
					submittedAt: addDays(now, -25),
					followUpAt: null,
					followUpNote: null,
				},
			],
			facts: activeFacts,
			stories: activeStories,
			schedules: [
				{
					kind: "discover",
					discoveryPolicy: "balanced",
					query: "Staff Software Engineer OR Platform Engineer remote",
					locale: "en-US",
					timezone: "America/Los_Angeles",
					enabled: false,
					email: false,
					nextRunAt: addDays(now, 7),
					intervalDays: 7,
				},
			],
		},
	];

	const rawJobPostings: SeedJobPostingSpec[] = [
		{
			externalKey: `${DEV_SEED_JOB_PREFIX}supabase-staff-platform`,
			source: "ashby",
			company: "Supabase",
			title: "Staff Platform Engineer",
			location: "Remote (US)",
			isRemote: true,
			experienceLevel: "staff",
			salaryMin: 195_000,
			salaryMax: 235_000,
			currency: "USD",
			applyUrl: "https://jobs.ashbyhq.com/supabase/staff-platform-engineer",
			description:
				"Lead PostgreSQL fleet automation, multi-tenant control plane APIs, and zero-downtime upgrade tooling for developers worldwide.",
			postedAt: addDays(now, -2),
			expiresAt: addDays(now, 30),
			workplace: "remote",
			allowedCountries: ["US"],
		},
		{
			externalKey: `${DEV_SEED_JOB_PREFIX}anthropic-senior-fullstack`,
			source: "greenhouse",
			company: "Anthropic",
			title: "Senior Full-Stack Engineer, Developer Console",
			location: "San Francisco, CA",
			isRemote: false,
			experienceLevel: "senior",
			salaryMin: 210_000,
			salaryMax: 275_000,
			currency: "USD",
			applyUrl: "https://boards.greenhouse.io/anthropic/jobs/senior-fullstack-console",
			description:
				"Build fast, accessible TypeScript and React interfaces for API observability, evaluations, and enterprise billing workflows.",
			postedAt: addDays(now, -1),
			expiresAt: addDays(now, 30),
			workplace: "hybrid",
			allowedCountries: ["US"],
		},
		{
			externalKey: `${DEV_SEED_JOB_PREFIX}planetscale-senior-backend`,
			source: "lever",
			company: "PlanetScale",
			title: "Senior Distributed Systems Engineer",
			location: "Remote (US)",
			isRemote: true,
			experienceLevel: "senior",
			salaryMin: 185_000,
			salaryMax: 220_000,
			currency: "USD",
			applyUrl: "https://jobs.lever.co/planetscale/senior-distributed-systems",
			description:
				"Design high-availability database routing, automated backups, and observability pipelines powering mission-critical workloads.",
			postedAt: addDays(now, -3),
			expiresAt: addDays(now, 30),
			workplace: "remote",
			allowedCountries: ["US"],
		},
		{
			externalKey: `${DEV_SEED_JOB_PREFIX}raycast-product-engineer`,
			source: "remotive",
			company: "Raycast",
			title: "Senior Product Engineer",
			location: "Remote",
			isRemote: true,
			experienceLevel: "senior",
			salaryMin: 170_000,
			salaryMax: 205_000,
			currency: "USD",
			applyUrl: "https://remotive.com/remote-jobs/software-dev/raycast-senior-product-engineer",
			description:
				"Craft fast developer productivity workflows, extensions platform APIs, and cross-device sync services in TypeScript.",
			postedAt: addDays(now, -4),
			expiresAt: addDays(now, 30),
			workplace: "remote",
			allowedCountries: ["US"],
		},
	];

	for (const posting of rawJobPostings) {
		normalizedJobPostingSchema.parse({
			externalKey: posting.externalKey,
			source: posting.source,
			company: posting.company,
			title: posting.title,
			location: posting.location,
			isRemote: posting.isRemote,
			experienceLevel: posting.experienceLevel,
			salaryMin: posting.salaryMin,
			salaryMax: posting.salaryMax,
			currency: posting.currency,
			applyUrl: posting.applyUrl,
			description: posting.description,
			postedAt: posting.postedAt,
			publicationKnown: true,
			expiresAt: posting.expiresAt,
		});
	}

	return { accounts, jobPostings: rawJobPostings };
}

export async function seedDevAccounts(options: SeedRunOptions = {}): Promise<SeedRunResult> {
	const rawDatabaseUrl = options.databaseUrl ?? process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL;
	const parsedUrl = assertLocalDatabaseUrl(rawDatabaseUrl, { allowNonLocal: options.allowNonLocal });
	const bundle = buildSeedData();

	const pool = new Pool({ connectionString: parsedUrl.href, max: 1 });
	try {
		const client = await pool.connect();
		try {
			const schemaCheck = await client.query<{ tbl: string | null }>(`SELECT to_regclass('public."user"') AS tbl`);
			if (!schemaCheck.rows[0]?.tbl) {
				throw new Error(
					'Database tables are missing. Run "pnpm db:migrate" (or start "pnpm dev" once) before running "pnpm dev:seed".',
				);
			}

			await client.query("BEGIN");

			const seededEmails = bundle.accounts.map((account) => account.email.toLowerCase());
			const seededUsernames = bundle.accounts.map((account) => account.username.toLowerCase());

			if (options.reset) {
				await client.query(`DELETE FROM "user" WHERE lower(email) = ANY($1::text[])`, [seededEmails]);
				await client.query(`DELETE FROM released_username WHERE lower(username) = ANY($1::text[])`, [seededUsernames]);
				await client.query(`DELETE FROM job_posting WHERE external_key LIKE $1`, [`${DEV_SEED_JOB_PREFIX}%`]);
			}

			const results: SeedAccountResult[] = [];

			for (const spec of bundle.accounts) {
				const existing = await client.query<{ id: string }>(
					`SELECT id FROM "user" WHERE lower(email) = lower($1) LIMIT 1`,
					[spec.email],
				);

				if (existing.rows.length > 0) {
					results.push({
						email: spec.email,
						password: spec.password,
						name: spec.name,
						summary: spec.summary,
						status: "skipped",
					});
					continue;
				}

				const userId = generateId();
				const accountId = generateId();
				const passwordHash = await hashBetterAuthPassword(spec.password);

				await client.query(
					`INSERT INTO "user" (id, name, email, email_verified, username, display_username, timezone)
					 VALUES ($1, $2, $3, true, $4, $5, $6)`,
					[userId, spec.name, spec.email, spec.username, spec.username, spec.timezone],
				);

				await client.query(
					`INSERT INTO account (id, account_id, provider_id, user_id, password)
					 VALUES ($1, $2, 'credential', $3, $4)`,
					[accountId, userId, userId, passwordHash],
				);

				const resumeIds = new Map<string, string>();
				for (const item of spec.resumes) {
					const resumeId = generateId();
					resumeIds.set(item.key, resumeId);
					await client.query(
						`INSERT INTO resume (id, name, slug, tags, is_primary, data, user_id)
						 VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
						[resumeId, item.name, item.slug, item.tags, item.isPrimary, JSON.stringify(item.data), userId],
					);
				}

				const coverLetterIds = new Map<string, string>();
				for (const item of spec.coverLetters) {
					const coverLetterId = generateId();
					coverLetterIds.set(item.key, coverLetterId);
					const sourceResumeId = item.sourceResumeKey ? (resumeIds.get(item.sourceResumeKey) ?? null) : null;
					await client.query(
						`INSERT INTO cover_letter (
							id, user_id, name, recipient, content, greeting, sign_off, style, layout,
							recipient_name, recipient_company, letter_date, source_resume_id
						) VALUES ($1, $2, $3, '', $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12)`,
						[
							coverLetterId,
							userId,
							item.name,
							item.content,
							item.greeting,
							item.signOff,
							JSON.stringify(item.style),
							item.layout,
							item.recipientName,
							item.recipientCompany,
							item.letterDate,
							sourceResumeId,
						],
					);
				}

				const applicationIds = new Map<string, string>();
				for (const item of spec.applications) {
					const appId = generateId();
					applicationIds.set(item.key, appId);
					const resumeId = item.resumeKey ? (resumeIds.get(item.resumeKey) ?? null) : null;
					const coverLetterId = item.coverLetterKey ? (coverLetterIds.get(item.coverLetterKey) ?? null) : null;

					await client.query(
						`INSERT INTO application (
							id, user_id, company, role, location, salary, status, closed_reason,
							resume_id, cover_letter_id, source, source_url, job_description,
							requirements, notes, contacts, activity, applied_at, submitted_at,
							follow_up_at, follow_up_note
						) VALUES (
							$1, $2, $3, $4, $5, $6, $7, $8,
							$9, $10, $11, $12, $13,
							$14::jsonb, $15, $16::jsonb, $17::jsonb, $18, $19,
							$20, $21
						)`,
						[
							appId,
							userId,
							item.company,
							item.role,
							item.location,
							item.salary,
							item.status,
							item.closedReason ?? null,
							resumeId,
							coverLetterId,
							item.source,
							item.sourceUrl,
							item.jobDescription,
							JSON.stringify(item.requirements),
							item.notes,
							JSON.stringify(item.contacts),
							JSON.stringify(item.activity),
							item.appliedAt,
							item.submittedAt,
							item.followUpAt,
							item.followUpNote,
						],
					);
				}

				for (const item of spec.resumes) {
					if (!item.applicationKey) continue;
					const resumeId = resumeIds.get(item.key);
					const applicationId = applicationIds.get(item.applicationKey);
					if (resumeId && applicationId) {
						await client.query(`UPDATE resume SET application_id = $1 WHERE id = $2`, [applicationId, resumeId]);
					}
				}

				for (const item of spec.coverLetters) {
					if (!item.sourceApplicationKey) continue;
					const coverLetterId = coverLetterIds.get(item.key);
					const applicationId = applicationIds.get(item.sourceApplicationKey);
					if (coverLetterId && applicationId) {
						await client.query(`UPDATE cover_letter SET source_application_id = $1 WHERE id = $2`, [
							applicationId,
							coverLetterId,
						]);
					}
				}

				if (spec.profile) {
					await client.query(
						`INSERT INTO career_profile (user_id, data) VALUES ($1, $2::jsonb)
						 ON CONFLICT (user_id) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`,
						[userId, JSON.stringify(spec.profile)],
					);
				}

				for (const fact of spec.facts) {
					await client.query(
						`INSERT INTO career_fact (id, user_id, text, category, source, source_key, status)
						 VALUES ($1, $2, $3, $4, $5::jsonb, $6, 'active')`,
						[generateId(), userId, fact.text, fact.category, JSON.stringify(fact.source), fact.sourceKey],
					);
				}

				for (const story of spec.stories) {
					await client.query(
						`INSERT INTO career_story (id, user_id, data)
						 VALUES ($1, $2, $3::jsonb)`,
						[generateId(), userId, JSON.stringify(story)],
					);
				}

				for (const schedule of spec.schedules) {
					await client.query(
						`INSERT INTO career_schedule (
							id, user_id, kind, discovery_policy, query, locale, timezone,
							enabled, email, next_run_at, interval_days
						) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
						[
							generateId(),
							userId,
							schedule.kind,
							schedule.discoveryPolicy,
							schedule.query,
							schedule.locale,
							schedule.timezone,
							schedule.enabled,
							schedule.email,
							schedule.nextRunAt,
							schedule.intervalDays,
						],
					);
				}

				results.push({
					email: spec.email,
					password: spec.password,
					name: spec.name,
					summary: spec.summary,
					status: options.reset ? "reset" : "created",
				});
			}

			for (const posting of bundle.jobPostings) {
				await client.query(
					`INSERT INTO job_posting (
						id, external_key, source, company, title, location, is_remote,
						experience_level, salary_min, salary_max, currency, apply_url,
						description, posted_at, last_checked_at, availability, workplace,
						allowed_countries, excluded_countries, publication_known,
						discovered_via, expires_at
					) VALUES (
						$1, $2, $3, $4, $5, $6, $7,
						$8, $9, $10, $11, $12,
						$13, $14, NOW(), 'active', $15,
						$16::jsonb, '[]'::jsonb, true,
						'dev-seed', $17
					)
					ON CONFLICT (external_key) DO UPDATE SET
						posted_at = EXCLUDED.posted_at,
						last_checked_at = NOW(),
						availability = 'active',
						expires_at = EXCLUDED.expires_at`,
					[
						generateId(),
						posting.externalKey,
						posting.source,
						posting.company,
						posting.title,
						posting.location,
						posting.isRemote,
						posting.experienceLevel,
						posting.salaryMin,
						posting.salaryMax,
						posting.currency,
						posting.applyUrl,
						posting.description,
						posting.postedAt,
						posting.workplace,
						JSON.stringify(posting.allowedCountries),
						posting.expiresAt,
					],
				);
			}

			await client.query("COMMIT");
			return { accounts: results, jobPostingsUpserted: bundle.jobPostings.length };
		} catch (error) {
			await client.query("ROLLBACK").catch(() => undefined);
			throw error;
		} finally {
			client.release();
		}
	} finally {
		await pool.end();
	}
}

export function parseSeedCliArgs(args: readonly string[]): { reset: boolean; allowNonLocal: boolean; help: boolean } {
	let reset = false;
	let allowNonLocal = false;
	let help = false;

	for (const arg of args) {
		if (arg === "--") continue;
		if (arg === "--reset") reset = true;
		else if (arg === "--allow-non-local") allowNonLocal = true;
		else if (arg === "--help" || arg === "-h") help = true;
		else throw new Error(`Unknown flag: ${arg}. Supported flags: --reset, --allow-non-local, --help`);
	}

	return { reset, allowNonLocal, help };
}

function printSummary(result: SeedRunResult): void {
	console.log("\nLocal development seed complete:\n");
	console.table(
		result.accounts.map((account) => ({
			Email: account.email,
			Password: account.password,
			Status: account.status,
			Profile: account.summary,
		})),
	);
	console.log(`Shared job_posting pool: ${result.jobPostingsUpserted} roles upserted (${DEV_SEED_JOB_PREFIX}*).`);
	console.log("Re-run with `pnpm dev:seed --reset` to wipe and recreate only the seeded accounts and roles.\n");
}

async function main(): Promise<number> {
	const flags = parseSeedCliArgs(process.argv.slice(2));
	if (flags.help) {
		console.log("Usage: pnpm dev:seed [--reset] [--allow-non-local]");
		console.log("  --reset            Delete and recreate the seeded test accounts and dev-seed job postings.");
		console.log("  --allow-non-local  Allow seeding a DATABASE_URL whose host is not localhost/127.0.0.1/::1.");
		return 0;
	}

	const result = await seedDevAccounts({
		reset: flags.reset,
		allowNonLocal: flags.allowNonLocal,
	});
	printSummary(result);
	return 0;
}

const isDirectEntry = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isDirectEntry) {
	main()
		.then((code) => {
			process.exitCode = code;
		})
		.catch((error: unknown) => {
			console.error(error instanceof Error ? error.message : error);
			process.exitCode = 1;
		});
}
