import { foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { ProjectTeamDraft, StartTeamWork, TeamPhaseRound } from "@paperclipai/shared";
import { projects } from "./projects.js";

// A launch freezes its team plan. Reviews survive template edits and are
// serialized on this row. No later phase exists until the owner decides.
export const projectTeamRuns = pgTable("project_team_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").notNull(),
  projectId: uuid("project_id").notNull(),
  ownerUserId: text("owner_user_id").notNull(),
  requestId: uuid("request_id").notNull(),
  teamId: uuid("team_id").notNull(),
  teamRevision: integer("team_revision").notNull(),
  team: jsonb("team").$type<ProjectTeamDraft>().notNull(),
  mode: text("mode").$type<StartTeamWork["mode"]>().notNull(),
  title: text("title").notNull(),
  idea: text("idea").notNull(),
  rounds: jsonb("rounds").$type<TeamPhaseRound[]>().notNull(),
  createdAt: timestamp("created_at",{withTimezone:true}).notNull().defaultNow(),
  updatedAt: timestamp("updated_at",{withTimezone:true}).notNull().defaultNow(),
}, t => ({
  project: foreignKey({name:"project_team_runs_project_fk", columns:[t.companyId,t.projectId],
    foreignColumns:[projects.companyId,projects.id]}).onDelete("cascade"),
  launch: uniqueIndex("project_team_runs_request_uq").on(t.companyId,t.projectId,t.ownerUserId,t.requestId),
  owner: index("project_team_runs_owner_idx").on(t.companyId,t.projectId,t.ownerUserId,t.updatedAt),
}));
