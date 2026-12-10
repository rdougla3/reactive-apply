CREATE TABLE "discovery_budget" (
	"key" text PRIMARY KEY,
	"user_id" text,
	"spent" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "discovery_cache" (
	"key" text PRIMARY KEY,
	"user_id" text,
	"value" jsonb,
	"fresh_until" timestamp with time zone DEFAULT now() NOT NULL,
	"stale_until" timestamp with time zone DEFAULT now() NOT NULL,
	"lease" text,
	"lease_until" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "discovery_usage" (
	"id" text PRIMARY KEY,
	"user_id" text,
	"operation" text NOT NULL,
	"reserved_microdollars" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_posting_alias" (
	"key" text PRIMARY KEY,
	"posting_id" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "career_opportunity" ADD COLUMN "job_posting_id" text;--> statement-breakpoint
ALTER TABLE "career_opportunity" ADD COLUMN "seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "career_schedule" ADD COLUMN "discovery_policy" text;--> statement-breakpoint
ALTER TABLE "job_posting" ADD COLUMN "first_seen_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "job_posting" ADD COLUMN "last_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "job_posting" ADD COLUMN "availability" text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "job_posting" ADD COLUMN "missing_scans" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "job_posting" ADD COLUMN "workplace" text DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "job_posting" ADD COLUMN "allowed_countries" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "job_posting" ADD COLUMN "excluded_countries" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "job_posting" ADD COLUMN "publication_known" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "job_posting" ADD COLUMN "discovered_via" text;--> statement-breakpoint
CREATE INDEX "career_opportunity_job_posting_id_index" ON "career_opportunity" ("job_posting_id");--> statement-breakpoint
CREATE INDEX "discovery_budget_user_id_index" ON "discovery_budget" ("user_id");--> statement-breakpoint
CREATE INDEX "discovery_budget_expires_at_index" ON "discovery_budget" ("expires_at");--> statement-breakpoint
CREATE INDEX "discovery_cache_user_id_index" ON "discovery_cache" ("user_id");--> statement-breakpoint
CREATE INDEX "discovery_cache_stale_until_index" ON "discovery_cache" ("stale_until");--> statement-breakpoint
CREATE INDEX "discovery_usage_user_id_index" ON "discovery_usage" ("user_id");--> statement-breakpoint
CREATE INDEX "discovery_usage_created_at_index" ON "discovery_usage" ("created_at");--> statement-breakpoint
CREATE INDEX "job_posting_alias_posting_id_index" ON "job_posting_alias" ("posting_id");--> statement-breakpoint
ALTER TABLE "career_opportunity" ADD CONSTRAINT "career_opportunity_job_posting_id_job_posting_id_fkey" FOREIGN KEY ("job_posting_id") REFERENCES "job_posting"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "discovery_budget" ADD CONSTRAINT "discovery_budget_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "discovery_cache" ADD CONSTRAINT "discovery_cache_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "discovery_usage" ADD CONSTRAINT "discovery_usage_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "job_posting_alias" ADD CONSTRAINT "job_posting_alias_posting_id_job_posting_id_fkey" FOREIGN KEY ("posting_id") REFERENCES "job_posting"("id") ON DELETE CASCADE;
--> statement-breakpoint
-- Keep the earliest existing observation available to the migration; publication remains separately unknown.
UPDATE "job_posting" SET "first_seen_at" = "ingested_at";
