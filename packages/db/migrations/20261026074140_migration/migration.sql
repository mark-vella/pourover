ALTER TABLE "user" ADD COLUMN "status" text DEFAULT 'created' NOT NULL;
--> statement-breakpoint
ALTER TABLE "user" ADD CONSTRAINT "user_status_check" CHECK ("status" in ('created', 'onboarded'));
