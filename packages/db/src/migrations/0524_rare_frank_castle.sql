CREATE TABLE "project_team_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"owner_user_id" text NOT NULL,
	"request_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"team_revision" integer NOT NULL,
	"team" jsonb NOT NULL,
	"mode" text NOT NULL,
	"title" text NOT NULL,
	"idea" text NOT NULL,
	"rounds" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "project_team_runs" ADD CONSTRAINT "project_team_runs_project_fk" FOREIGN KEY ("company_id","project_id") REFERENCES "public"."projects"("company_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "project_team_runs_request_uq" ON "project_team_runs" USING btree ("company_id","project_id","owner_user_id","request_id");--> statement-breakpoint
CREATE INDEX "project_team_runs_owner_idx" ON "project_team_runs" USING btree ("company_id","project_id","owner_user_id","updated_at");