CREATE TABLE "last_contact_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"run_id" uuid,
	"lead_id" text NOT NULL,
	"old_value" timestamp with time zone,
	"new_value" timestamp with time zone NOT NULL,
	"activity_id" text NOT NULL,
	"activity_kind" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "last_contact_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mode" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"since" timestamp with time zone,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"started_by" uuid,
	"stats" jsonb,
	"error" text
);
--> statement-breakpoint
ALTER TABLE "mock_crm_leads" ADD COLUMN "kls_letzter_kontakt" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "last_contact_log_lead_idx" ON "last_contact_log" USING btree ("lead_id");--> statement-breakpoint
CREATE INDEX "last_contact_log_run_idx" ON "last_contact_log" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "last_contact_runs_started_idx" ON "last_contact_runs" USING btree ("started_at");