CREATE TABLE "link_hub_provider" (
	"user_id" text PRIMARY KEY,
	"enabled" boolean DEFAULT false NOT NULL,
	"mint_endpoint" text NOT NULL,
	"encrypted_api_key" text NOT NULL,
	"api_key_preview" text NOT NULL,
	"header_mode" text DEFAULT 'alongside' NOT NULL,
	"last_tested_at" timestamp with time zone,
	"last_test_status" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "application_ref" DROP CONSTRAINT "application_ref_user_id_link_hub_user_id_fkey";--> statement-breakpoint
ALTER TABLE "application_ref" ADD COLUMN "external_url" text;--> statement-breakpoint
ALTER TABLE "application_ref" ADD COLUMN "external_display_text" text;--> statement-breakpoint
ALTER TABLE "link_hub_event" ADD COLUMN "external_label" text;--> statement-breakpoint
ALTER TABLE "application_ref" ADD CONSTRAINT "application_ref_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "link_hub_provider" ADD CONSTRAINT "link_hub_provider_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;