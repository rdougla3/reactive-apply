ALTER TABLE "mail_sync_event" ADD COLUMN "encrypted_inbox_ref" text;--> statement-breakpoint
ALTER TABLE "mail_sync_event" ADD COLUMN "scheduled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mail_sync_event" ADD COLUMN "duration_minutes" integer;--> statement-breakpoint
ALTER TABLE "mail_sync_event" ADD COLUMN "handled_at" timestamp with time zone;