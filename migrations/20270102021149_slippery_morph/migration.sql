DROP INDEX "job_posting_search_gin_idx";--> statement-breakpoint
ALTER TABLE "job_posting" ADD COLUMN "search_vector" tsvector GENERATED ALWAYS AS ((
				setweight(to_tsvector('english', coalesce("title", '')), 'A') ||
				setweight(to_tsvector('english', coalesce("company", '')), 'B') ||
				setweight(to_tsvector('english', coalesce("location", '')), 'C') ||
				setweight(to_tsvector('english', coalesce("description", '')), 'D')
			)) STORED;--> statement-breakpoint
CREATE INDEX "job_posting_apply_url_index" ON "job_posting" ("apply_url");--> statement-breakpoint
CREATE INDEX "job_posting_search_vector_gin_idx" ON "job_posting" USING gin ("search_vector");