CREATE TABLE "mail_classification_report" (
	"id" text PRIMARY KEY,
	"user_id" text NOT NULL,
	"mail_sync_event_id" text,
	"reason" text NOT NULL,
	"expected_classification" text,
	"corrected_company" text,
	"corrected_role" text,
	"note" text DEFAULT '' NOT NULL,
	"event_snapshot" jsonb NOT NULL,
	"encrypted_summary" text,
	"encrypted_inbox_ref" text,
	"encrypted_diagnostic_snapshot" text,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mail_sync_event" ADD COLUMN "classifier_trace" jsonb;--> statement-breakpoint
CREATE INDEX "mail_classification_report_resolved_at_created_at_index" ON "mail_classification_report" ("resolved_at","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "mail_classification_report_user_id_created_at_index" ON "mail_classification_report" ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "mail_classification_report_mail_sync_event_id_index" ON "mail_classification_report" ("mail_sync_event_id");--> statement-breakpoint
ALTER TABLE "mail_classification_report" ADD CONSTRAINT "mail_classification_report_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mail_classification_report" ADD CONSTRAINT "mail_classification_report_LLXZnN1up6Ot_fkey" FOREIGN KEY ("mail_sync_event_id") REFERENCES "mail_sync_event"("id") ON DELETE SET NULL;