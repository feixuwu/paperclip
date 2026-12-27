CREATE TABLE "project_teams" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"name" text NOT NULL,
	"purpose" text NOT NULL,
	"lead_agent_id" uuid NOT NULL,
	"members" jsonb NOT NULL,
	"steps" jsonb NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "team_id" uuid;--> statement-breakpoint
ALTER TABLE "project_teams" ADD CONSTRAINT "project_teams_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "project_teams_company_id_uq" ON "project_teams" USING btree ("company_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_teams_company_name_uq" ON "project_teams" USING btree ("company_id","name");--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_company_team_fk" FOREIGN KEY ("company_id","team_id") REFERENCES "public"."project_teams"("company_id","id") ON DELETE no action ON UPDATE no action NOT VALID;
