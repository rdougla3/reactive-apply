import { type SQL, sql } from "drizzle-orm";
import * as pg from "drizzle-orm/pg-core";
import { generateId } from "@reactive-resume/utils/string";
import { application } from "./applications";
import { user } from "./auth";

export const MAIL_PROVIDERS = ["gmail", "imap"] as const;
export type MailProvider = (typeof MAIL_PROVIDERS)[number];

export const MAIL_CONNECTION_STATUSES = ["active", "reauth_required", "paused"] as const;
export type MailConnectionStatus = (typeof MAIL_CONNECTION_STATUSES)[number];

export const MAIL_CLASSIFICATIONS = [
	"application_received",
	"rejection",
	"pre_screen",
	"coding_challenge",
	"interview_invite",
	"unmatched_receipt",
] as const;
export type MailClassification = (typeof MAIL_CLASSIFICATIONS)[number];

export const MAIL_CLASSIFIER_STAGES = ["ats_rule", "heuristic", "workers_ai_tiebreak"] as const;
export type MailClassifierStage = (typeof MAIL_CLASSIFIER_STAGES)[number];

export type MailClassifierTrace = {
	senderDomain?: string | null;
	stage?: MailClassifierStage | null;
	ruleId?: string | null;
};

export const MAIL_CLASSIFICATION_REPORT_REASONS = [
	"false_positive",
	"wrong_classification",
	"wrong_extraction",
	"wrong_application_match",
] as const;
export type MailClassificationReportReason = (typeof MAIL_CLASSIFICATION_REPORT_REASONS)[number];

export const MAIL_EXPECTED_CLASSIFICATIONS = [...MAIL_CLASSIFICATIONS, "ignore"] as const;
export type MailExpectedClassification = (typeof MAIL_EXPECTED_CLASSIFICATIONS)[number];

export type MailClassificationEventSnapshot = {
	classification: MailClassification;
	detectedCompany: string | null;
	detectedRole: string | null;
	confidence: number;
	scheduledAt: string | null;
	durationMinutes: number | null;
	emailReceivedAt: string;
	applicationId: string | null;
	classifierTrace: MailClassifierTrace | null;
};

export const LINK_HUB_HEADER_MODES = ["consolidate", "alongside"] as const;
export type LinkHubHeaderMode = (typeof LINK_HUB_HEADER_MODES)[number];

export const LINK_HUB_EVENT_TYPES = ["open", "click"] as const;
export type LinkHubEventType = (typeof LINK_HUB_EVENT_TYPES)[number];

export const LINK_HUB_PROVIDER_TEST_STATUSES = ["success", "failure"] as const;
export type LinkHubProviderTestStatus = (typeof LINK_HUB_PROVIDER_TEST_STATUSES)[number];

/**
 * Connected Gmail (`gmail.readonly` incremental OAuth) or generic IMAP mailbox.
 * Email display value and OAuth refresh token / IMAP credentials are stored as
 * AES-256-GCM envelopes (`enc:v1:...`) bound to `mail_connection:<userId>` AAD.
 */
export const mailConnection = pg.pgTable(
	"mail_connection",
	{
		id: pg
			.text("id")
			.notNull()
			.primaryKey()
			.$defaultFn(() => generateId()),
		userId: pg
			.text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		provider: pg.text("provider", { enum: MAIL_PROVIDERS }).notNull(),
		emailBlindIndex: pg.text("email_blind_index").notNull(),
		encryptedEmail: pg.text("encrypted_email").notNull(),
		encryptedCredentials: pg.text("encrypted_credentials").notNull(),
		syncCursor: pg.text("sync_cursor"),
		lookbackDays: pg.integer("lookback_days").notNull().default(7),
		backfillRequestedDays: pg.integer("backfill_requested_days"),
		backfillCompletedAt: pg.timestamp("backfill_completed_at", { withTimezone: true }),
		status: pg.text("status", { enum: MAIL_CONNECTION_STATUSES }).notNull().default("active"),
		lastSyncedAt: pg.timestamp("last_synced_at", { withTimezone: true }),
		lastError: pg.text("last_error"),
		createdAt: pg.timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
		updatedAt: pg
			.timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow()
			.$onUpdate(() => /* @__PURE__ */ new Date()),
	},
	(t) => [
		pg.index().on(t.userId),
		pg.unique("mail_connection_user_email_unique").on(t.userId, t.provider, t.emailBlindIndex),
		pg.index().on(t.status, t.lastSyncedAt),
	],
);

/**
 * Idempotent record of classified recruitment emails. Raw email bodies and attachments
 * are never stored; only a SHA-256 message hash, structured classification, optional
 * AES-256-GCM encrypted short action summary, and encrypted inbox deep-link reference
 * are persisted.
 */
export const mailSyncEvent = pg.pgTable(
	"mail_sync_event",
	{
		id: pg
			.text("id")
			.notNull()
			.primaryKey()
			.$defaultFn(() => generateId()),
		userId: pg
			.text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		mailConnectionId: pg
			.text("mail_connection_id")
			.notNull()
			.references(() => mailConnection.id, { onDelete: "cascade" }),
		applicationId: pg.text("application_id").references(() => application.id, { onDelete: "set null" }),
		providerMessageHash: pg.text("provider_message_hash").notNull().unique(),
		classification: pg.text("classification", { enum: MAIL_CLASSIFICATIONS }).notNull(),
		detectedCompany: pg.text("detected_company"),
		detectedRole: pg.text("detected_role"),
		encryptedSummary: pg.text("encrypted_summary"),
		encryptedInboxRef: pg.text("encrypted_inbox_ref"),
		scheduledAt: pg.timestamp("scheduled_at", { withTimezone: true }),
		durationMinutes: pg.integer("duration_minutes"),
		confidence: pg.integer("confidence").notNull().default(100),
		classifierTrace: pg.jsonb("classifier_trace").$type<MailClassifierTrace>(),
		requiresConfirmation: pg.boolean("requires_confirmation").notNull().default(false),
		confirmedAt: pg.timestamp("confirmed_at", { withTimezone: true }),
		handledAt: pg.timestamp("handled_at", { withTimezone: true }),
		dismissedAt: pg.timestamp("dismissed_at", { withTimezone: true }),
		emailReceivedAt: pg.timestamp("email_received_at", { withTimezone: true }).notNull(),
		createdAt: pg.timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [
		pg.index().on(t.userId, t.createdAt.desc()),
		pg.index().on(t.mailConnectionId),
		pg.index().on(t.applicationId),
	],
);

/**
 * Operator-flagged email classification errors for holistic accuracy review and benchmark export.
 * Raw email bodies are never stored; optional on-demand diagnostic header/snippet previews are
 * AES-256-GCM encrypted at rest and deleted with the reporting account.
 */
export const mailClassificationReport = pg.pgTable(
	"mail_classification_report",
	{
		id: pg
			.text("id")
			.notNull()
			.primaryKey()
			.$defaultFn(() => generateId()),
		userId: pg
			.text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		mailSyncEventId: pg.text("mail_sync_event_id").references(() => mailSyncEvent.id, { onDelete: "set null" }),
		reason: pg.text("reason", { enum: MAIL_CLASSIFICATION_REPORT_REASONS }).notNull(),
		expectedClassification: pg.text("expected_classification", { enum: MAIL_EXPECTED_CLASSIFICATIONS }),
		correctedCompany: pg.text("corrected_company"),
		correctedRole: pg.text("corrected_role"),
		note: pg.text("note").notNull().default(""),
		eventSnapshot: pg.jsonb("event_snapshot").$type<MailClassificationEventSnapshot>().notNull(),
		encryptedSummary: pg.text("encrypted_summary"),
		encryptedInboxRef: pg.text("encrypted_inbox_ref"),
		encryptedDiagnosticSnapshot: pg.text("encrypted_diagnostic_snapshot"),
		resolvedAt: pg.timestamp("resolved_at", { withTimezone: true }),
		createdAt: pg.timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
		updatedAt: pg
			.timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow()
			.$onUpdate(() => /* @__PURE__ */ new Date()),
	},
	(t) => [
		pg.index().on(t.resolvedAt, t.createdAt.desc()),
		pg.index().on(t.userId, t.createdAt.desc()),
		pg.index().on(t.mailSyncEventId),
	],
);

/**
 * Encrypted Browser Web Push (VAPID) subscriptions for high-priority inquiry alerts.
 */
export const webPushSubscription = pg.pgTable(
	"web_push_subscription",
	{
		id: pg
			.text("id")
			.notNull()
			.primaryKey()
			.$defaultFn(() => generateId()),
		userId: pg
			.text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		endpointHash: pg.text("endpoint_hash").notNull().unique(),
		encryptedSubscription: pg.text("encrypted_subscription").notNull(),
		lastDeliveredAt: pg.timestamp("last_delivered_at", { withTimezone: true }),
		createdAt: pg.timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [pg.index().on(t.userId)],
);

/**
 * Optional Hosted Link Hub (`/u/:handle` & `/u/:handle/:token`) owned by a user,
 * consolidated directly into PostgreSQL so `user` and `application` cascades are atomic.
 */
export const linkHub = pg.pgTable(
	"link_hub",
	{
		userId: pg
			.text("user_id")
			.notNull()
			.primaryKey()
			.references(() => user.id, { onDelete: "cascade" }),
		handle: pg.text("handle").notNull().unique(),
		displayName: pg.text("display_name").notNull(),
		headline: pg.text("headline"),
		linkLabel: pg.text("link_label"),
		headerMode: pg.text("header_mode", { enum: LINK_HUB_HEADER_MODES }).notNull().default("alongside"),
		enabled: pg.boolean("enabled").notNull().default(true),
		createdAt: pg.timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
		updatedAt: pg
			.timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow()
			.$onUpdate(() => /* @__PURE__ */ new Date()),
	},
	(t) => [pg.uniqueIndex("link_hub_handle_lower_unique_idx").on(sql`lower(${t.handle})`)],
);

export const linkHubItem = pg.pgTable(
	"link_hub_item",
	{
		id: pg
			.text("id")
			.notNull()
			.primaryKey()
			.$defaultFn(() => generateId()),
		userId: pg
			.text("user_id")
			.notNull()
			.references(() => linkHub.userId, { onDelete: "cascade" }),
		label: pg.text("label").notNull(),
		url: pg.text("url").notNull(),
		icon: pg.text("icon"),
		skillTags: pg.text("skill_tags").array().notNull().default([]),
		sortOrder: pg.integer("sort_order").notNull().default(0),
	},
	(t) => [pg.index().on(t.userId, t.sortOrder)],
);

/**
 * Optional external pass-minting endpoint owned by a user (e.g. a personal portfolio Worker
 * that mints per-application recruiter passes and posts open/click callbacks back via OpenAPI).
 */
export const linkHubProvider = pg.pgTable("link_hub_provider", {
	userId: pg
		.text("user_id")
		.notNull()
		.primaryKey()
		.references(() => user.id, { onDelete: "cascade" }),
	enabled: pg.boolean("enabled").notNull().default(false),
	mintEndpoint: pg.text("mint_endpoint").notNull(),
	encryptedApiKey: pg.text("encrypted_api_key").notNull(),
	apiKeyPreview: pg.text("api_key_preview").notNull(),
	linkLabel: pg.text("link_label"),
	headerMode: pg.text("header_mode", { enum: LINK_HUB_HEADER_MODES }).notNull().default("alongside"),
	lastTestedAt: pg.timestamp("last_tested_at", { withTimezone: true }),
	lastTestStatus: pg.text("last_test_status", { enum: LINK_HUB_PROVIDER_TEST_STATUSES }),
	createdAt: pg.timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	updatedAt: pg
		.timestamp("updated_at", { withTimezone: true })
		.notNull()
		.defaultNow()
		.$onUpdate(() => /* @__PURE__ */ new Date()),
});

/**
 * Opaque per-application referral token (`/u/:handle/:token` or an external pass URL) embedded in
 * tailored Cover Letters & Resumes to detect when an employer views links for a specific application.
 */
export const applicationRef = pg.pgTable(
	"application_ref",
	{
		token: pg.text("token").notNull().primaryKey(),
		userId: pg
			.text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		applicationId: pg
			.text("application_id")
			.notNull()
			.references(() => application.id, { onDelete: "cascade" }),
		externalUrl: pg.text("external_url"),
		externalDisplayText: pg.text("external_display_text"),
		pinnedItemIds: pg.text("pinned_item_ids").array().notNull().default([]),
		openCount: pg.integer("open_count").notNull().default(0),
		clickCount: pg.integer("click_count").notNull().default(0),
		firstOpenedAt: pg.timestamp("first_opened_at", { withTimezone: true }),
		lastOpenedAt: pg.timestamp("last_opened_at", { withTimezone: true }),
		createdAt: pg.timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [pg.unique("application_ref_user_app_unique").on(t.userId, t.applicationId), pg.index().on(t.applicationId)],
);

export const linkHubEvent = pg.pgTable(
	"link_hub_event",
	{
		id: pg
			.text("id")
			.notNull()
			.primaryKey()
			.$defaultFn(() => generateId()),
		token: pg
			.text("token")
			.notNull()
			.references(() => applicationRef.token, { onDelete: "cascade" }),
		itemId: pg.text("item_id").references(() => linkHubItem.id, { onDelete: "set null" }),
		externalLabel: pg.text("external_label"),
		eventType: pg.text("event_type", { enum: LINK_HUB_EVENT_TYPES }).notNull(),
		createdAt: pg.timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [pg.index().on(t.token, t.createdAt.desc()), pg.index().on(t.itemId)],
);

const tsvector = pg.customType<{ data: string }>({
	dataType() {
		return "tsvector";
	},
});

/**
 * Shared job discovery pool populated by `python-jobspy` + direct ATS board fetchers
 * (Greenhouse, Lever, Ashby, Remotive), indexed with a stored PostgreSQL `tsvector` column
 * and GIN index for fast ranked keyword + preference matching on Today and Roles.
 */
export const jobPosting = pg.pgTable(
	"job_posting",
	{
		id: pg
			.text("id")
			.notNull()
			.primaryKey()
			.$defaultFn(() => generateId()),
		externalKey: pg.text("external_key").notNull().unique(),
		source: pg.text("source").notNull(),
		company: pg.text("company").notNull(),
		title: pg.text("title").notNull(),
		location: pg.text("location").notNull().default(""),
		isRemote: pg.boolean("is_remote").notNull().default(false),
		experienceLevel: pg.text("experience_level"),
		salaryMin: pg.integer("salary_min"),
		salaryMax: pg.integer("salary_max"),
		currency: pg.text("currency").default("USD"),
		applyUrl: pg.text("apply_url").notNull(),
		description: pg.text("description").notNull(),
		postedAt: pg.timestamp("posted_at", { withTimezone: true }).notNull(),
		firstSeenAt: pg.timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
		lastCheckedAt: pg.timestamp("last_checked_at", { withTimezone: true }),
		availability: pg.text("availability").notNull().default("unknown"),
		missingScans: pg.integer("missing_scans").notNull().default(0),
		workplace: pg.text("workplace").notNull().default("unknown"),
		allowedCountries: pg.jsonb("allowed_countries").$type<string[]>().notNull().default([]),
		excludedCountries: pg.jsonb("excluded_countries").$type<string[]>().notNull().default([]),
		publicationKnown: pg.boolean("publication_known").notNull().default(false),
		discoveredVia: pg.text("discovered_via"),
		ingestedAt: pg.timestamp("ingested_at", { withTimezone: true }).notNull().defaultNow(),
		expiresAt: pg.timestamp("expires_at", { withTimezone: true }).notNull(),
		searchVector: tsvector("search_vector").generatedAlwaysAs(
			(): SQL => sql`(
				setweight(to_tsvector('english', coalesce("title", '')), 'A') ||
				setweight(to_tsvector('english', coalesce("company", '')), 'B') ||
				setweight(to_tsvector('english', coalesce("location", '')), 'C') ||
				setweight(to_tsvector('english', coalesce("description", '')), 'D')
			)`,
		),
	},
	(t) => [
		pg.index().on(t.applyUrl),
		pg.index().on(t.postedAt.desc()),
		pg.index().on(t.expiresAt),
		pg.index("job_posting_search_vector_gin_idx").using("gin", t.searchVector),
	],
);

export const jobPostingDismissal = pg.pgTable(
	"job_posting_dismissal",
	{
		userId: pg
			.text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		jobPostingId: pg
			.text("job_posting_id")
			.notNull()
			.references(() => jobPosting.id, { onDelete: "cascade" }),
		createdAt: pg.timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
	},
	(t) => [pg.primaryKey({ columns: [t.userId, t.jobPostingId] }), pg.index().on(t.jobPostingId)],
);

/** Shared across Worker instances so a signed discovery request is consumed only once. */
export const internalSyncNonce = pg.pgTable(
	"internal_sync_nonce",
	{
		nonce: pg.text("nonce").primaryKey(),
		expiresAt: pg.timestamp("expires_at", { withTimezone: true }).notNull(),
	},
	(t) => [pg.index().on(t.expiresAt)],
);
