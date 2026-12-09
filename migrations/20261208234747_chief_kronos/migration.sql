CREATE TABLE "application_ref" (
	"token" text PRIMARY KEY,
	"user_id" text NOT NULL,
	"application_id" text NOT NULL,
	"pinned_item_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"open_count" integer DEFAULT 0 NOT NULL,
	"click_count" integer DEFAULT 0 NOT NULL,
	"first_opened_at" timestamp with time zone,
	"last_opened_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "application_ref_user_app_unique" UNIQUE("user_id","application_id")
);
--> statement-breakpoint
CREATE TABLE "internal_sync_nonce" (
	"nonce" text PRIMARY KEY,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_posting" (
	"id" text PRIMARY KEY,
	"external_key" text NOT NULL UNIQUE,
	"source" text NOT NULL,
	"company" text NOT NULL,
	"title" text NOT NULL,
	"location" text DEFAULT '' NOT NULL,
	"is_remote" boolean DEFAULT false NOT NULL,
	"experience_level" text,
	"salary_min" integer,
	"salary_max" integer,
	"currency" text DEFAULT 'USD',
	"apply_url" text NOT NULL,
	"description" text NOT NULL,
	"posted_at" timestamp with time zone NOT NULL,
	"ingested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_posting_dismissal" (
	"user_id" text,
	"job_posting_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_posting_dismissal_pkey" PRIMARY KEY("user_id","job_posting_id")
);
--> statement-breakpoint
CREATE TABLE "link_hub" (
	"user_id" text PRIMARY KEY,
	"handle" text NOT NULL UNIQUE,
	"display_name" text NOT NULL,
	"headline" text,
	"header_mode" text DEFAULT 'alongside' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "link_hub_event" (
	"id" text PRIMARY KEY,
	"token" text NOT NULL,
	"item_id" text,
	"event_type" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "link_hub_item" (
	"id" text PRIMARY KEY,
	"user_id" text NOT NULL,
	"label" text NOT NULL,
	"url" text NOT NULL,
	"icon" text,
	"skill_tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mail_connection" (
	"id" text PRIMARY KEY,
	"user_id" text NOT NULL,
	"provider" text NOT NULL,
	"email_blind_index" text NOT NULL,
	"encrypted_email" text NOT NULL,
	"encrypted_credentials" text NOT NULL,
	"sync_cursor" text,
	"lookback_days" integer DEFAULT 7 NOT NULL,
	"backfill_requested_days" integer,
	"backfill_completed_at" timestamp with time zone,
	"status" text DEFAULT 'active' NOT NULL,
	"last_synced_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mail_connection_user_email_unique" UNIQUE("user_id","provider","email_blind_index")
);
--> statement-breakpoint
CREATE TABLE "mail_sync_event" (
	"id" text PRIMARY KEY,
	"user_id" text NOT NULL,
	"mail_connection_id" text NOT NULL,
	"application_id" text,
	"provider_message_hash" text NOT NULL UNIQUE,
	"classification" text NOT NULL,
	"detected_company" text,
	"detected_role" text,
	"encrypted_summary" text,
	"confidence" integer DEFAULT 100 NOT NULL,
	"requires_confirmation" boolean DEFAULT false NOT NULL,
	"confirmed_at" timestamp with time zone,
	"dismissed_at" timestamp with time zone,
	"email_received_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "web_push_subscription" (
	"id" text PRIMARY KEY,
	"user_id" text NOT NULL,
	"endpoint_hash" text NOT NULL UNIQUE,
	"encrypted_subscription" text NOT NULL,
	"last_delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "application_ref_application_id_index" ON "application_ref" ("application_id");--> statement-breakpoint
CREATE INDEX "internal_sync_nonce_expires_at_index" ON "internal_sync_nonce" ("expires_at");--> statement-breakpoint
CREATE INDEX "job_posting_posted_at_index" ON "job_posting" ("posted_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "job_posting_expires_at_index" ON "job_posting" ("expires_at");--> statement-breakpoint
CREATE INDEX "job_posting_search_gin_idx" ON "job_posting" USING gin ((
				setweight(to_tsvector('english', coalesce("title", '')), 'A') ||
				setweight(to_tsvector('english', coalesce("company", '')), 'B') ||
				setweight(to_tsvector('english', coalesce("location", '')), 'C') ||
				setweight(to_tsvector('english', coalesce("description", '')), 'D')
			));--> statement-breakpoint
CREATE INDEX "job_posting_dismissal_job_posting_id_index" ON "job_posting_dismissal" ("job_posting_id");--> statement-breakpoint
CREATE UNIQUE INDEX "link_hub_handle_lower_unique_idx" ON "link_hub" (lower("handle"));--> statement-breakpoint
CREATE INDEX "link_hub_event_token_created_at_index" ON "link_hub_event" ("token","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "link_hub_event_item_id_index" ON "link_hub_event" ("item_id");--> statement-breakpoint
CREATE INDEX "link_hub_item_user_id_sort_order_index" ON "link_hub_item" ("user_id","sort_order");--> statement-breakpoint
CREATE INDEX "mail_connection_user_id_index" ON "mail_connection" ("user_id");--> statement-breakpoint
CREATE INDEX "mail_connection_status_last_synced_at_index" ON "mail_connection" ("status","last_synced_at");--> statement-breakpoint
CREATE INDEX "mail_sync_event_user_id_created_at_index" ON "mail_sync_event" ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "mail_sync_event_mail_connection_id_index" ON "mail_sync_event" ("mail_connection_id");--> statement-breakpoint
CREATE INDEX "mail_sync_event_application_id_index" ON "mail_sync_event" ("application_id");--> statement-breakpoint
CREATE INDEX "web_push_subscription_user_id_index" ON "web_push_subscription" ("user_id");--> statement-breakpoint
ALTER TABLE "application_ref" ADD CONSTRAINT "application_ref_user_id_link_hub_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "link_hub"("user_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "application_ref" ADD CONSTRAINT "application_ref_application_id_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "application"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "job_posting_dismissal" ADD CONSTRAINT "job_posting_dismissal_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "job_posting_dismissal" ADD CONSTRAINT "job_posting_dismissal_job_posting_id_job_posting_id_fkey" FOREIGN KEY ("job_posting_id") REFERENCES "job_posting"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "link_hub" ADD CONSTRAINT "link_hub_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "link_hub_event" ADD CONSTRAINT "link_hub_event_token_application_ref_token_fkey" FOREIGN KEY ("token") REFERENCES "application_ref"("token") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "link_hub_event" ADD CONSTRAINT "link_hub_event_item_id_link_hub_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "link_hub_item"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "link_hub_item" ADD CONSTRAINT "link_hub_item_user_id_link_hub_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "link_hub"("user_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mail_connection" ADD CONSTRAINT "mail_connection_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mail_sync_event" ADD CONSTRAINT "mail_sync_event_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mail_sync_event" ADD CONSTRAINT "mail_sync_event_mail_connection_id_mail_connection_id_fkey" FOREIGN KEY ("mail_connection_id") REFERENCES "mail_connection"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mail_sync_event" ADD CONSTRAINT "mail_sync_event_application_id_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "application"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "web_push_subscription" ADD CONSTRAINT "web_push_subscription_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;