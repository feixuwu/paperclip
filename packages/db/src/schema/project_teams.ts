import { integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { ProjectTeamDraft, TeamVerificationCheck } from "@paperclipai/shared";
import { companies } from "./companies.js";

export const projectTeams = pgTable("project_teams", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  purpose: text("purpose").notNull(),
  leadAgentId: uuid("lead_agent_id").notNull(),
  members: jsonb("members").$type<ProjectTeamDraft["members"]>().notNull(),
  steps: jsonb("steps").$type<ProjectTeamDraft["steps"]>().notNull(),
  ssotPaths: jsonb("ssot_paths").$type<string[]>().notNull().default([]),
  verificationChecks: jsonb("verification_checks").$type<TeamVerificationCheck[]>().notNull().default([]),
  revision: integer("revision").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, table => ({
  companyIdUq: uniqueIndex("project_teams_company_id_uq").on(table.companyId, table.id),
  companyNameUq: uniqueIndex("project_teams_company_name_uq").on(table.companyId, table.name),
}));
