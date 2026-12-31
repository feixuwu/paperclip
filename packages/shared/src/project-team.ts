import { z } from "zod";

// One bounded review loop per step. The recipient is a team member, not a
// position in the array, so moving steps never retargets a return.
export const MAX_TEAM_RETURNS = 10;
export const teamReturnRuleSchema = z.object({
  condition: z.string().trim().min(1).max(100),
  pass: z.string().trim().min(1).max(60),
  agentId: z.string().guid(),
  action: z.string().trim().min(1).max(800),
  maxReturns: z.number().int().min(1).max(MAX_TEAM_RETURNS),
}).strict();
export type TeamReturnRule = z.infer<typeof teamReturnRuleSchema>;

// Server-owned snapshot on the task. A review may outlive the team revision.
export const teamReviewSchema = teamReturnRuleSchema.extend({
  reviewerAgentId: z.string().guid(),
  stageId: z.string().guid(),
});
export type TeamReview = z.infer<typeof teamReviewSchema>;

// A reporting line belongs to the team. An agent can work with different
// leads on different projects without changing its company-wide manager.
const member = z.object({
  agentId: z.string().guid(),
  role: z.string().trim().min(1).max(80),
  responsibility: z.string().trim().max(1200),
  managerId: z.string().guid().nullable(),
}).strict();
const step = z.object({
  title: z.string().trim().min(1).max(120),
  agentId: z.string().guid(),
  instruction: z.string().trim().min(1).max(2400),
  parallel: z.boolean(),
  returnRule: teamReturnRuleSchema.optional(),
  // End of the last prototype group. The final product gate is always last.
  endsPrototype: z.literal(true).optional(),
}).strict();

export const projectTeamSchema = z.object({
  name: z.string().trim().min(1).max(80),
  purpose: z.string().trim().max(1500),
  leadAgentId: z.string().guid(),
  members: z.array(member).min(1).max(50),
  steps: z.array(step).min(1).max(40),
}).strict().superRefine((data, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: "custom", message });
  const members = new Map(data.members.map(m => [m.agentId, m]));
  if (members.size !== data.members.length) fail("同一位成员不能重复加入团队。");
  if (!members.has(data.leadAgentId)) fail("请从成员中选择一位负责人。");
  for (const m of members.values()) {
    if (m.agentId === data.leadAgentId) {
      if (m.managerId) fail("团队负责人不需要上级。");
      continue;
    }
    const seen = new Set<string>();
    let current: typeof m | undefined = m;
    while (current && current.agentId !== data.leadAgentId) {
      if (seen.has(current.agentId)) return fail("汇报关系形成了循环，请调整成员的上级。");
      seen.add(current.agentId);
      current = current.managerId ? members.get(current.managerId) : undefined;
    }
    if (!current) return fail("每位成员都需要向团队内的上级汇报。");
  }
  if (data.steps[0]?.parallel) fail("第一步不能与上一步并行。");
  const boundary = prototypeEnd(data);
  if (boundary >= 0 && (data.steps.filter(s => s.endsPrototype).length !== 1 ||
    !data.steps[boundary + 1] || data.steps[boundary + 1].parallel)) {
    ctx.addIssue({code:"custom",path:["steps",boundary,"endsPrototype"],
      message:"请把原型验收放在两组完整的步骤之间，并为正式制作保留至少一步。"});
  }
  if (data.steps.some(s => !members.has(s.agentId))) fail("请为每一步选择团队内的执行人。");
  data.steps.forEach((s, i) => {
    const rule = s.returnRule;
    if (!rule) return;
    const invalid = (message: string) => ctx.addIssue({ code:"custom", path:["steps",i,"returnRule"], message });
    if (!members.has(rule.agentId) || rule.agentId === s.agentId) invalid("请选择团队里另一位成员来处理退回的问题。");
    if (rule.condition === rule.pass) invalid("继续和退回的条件不能相同。");
  });
});

export type ProjectTeamDraft = z.infer<typeof projectTeamSchema>;
export function prototypeEnd(team: Pick<ProjectTeamDraft, "steps">) {
  return team.steps.findIndex(s => s.endsPrototype);
}
export type ProjectTeam = ProjectTeamDraft & {
  id: string;
  companyId: string;
  revision: number;
  createdAt: Date;
  updatedAt: Date;
};
export const updateProjectTeamSchema = z.object({
  revision: z.number().int().positive(),
  team: projectTeamSchema,
}).strict();

export const startTeamWorkSchema = z.object({
  teamId: z.string().guid(),
  revision: z.number().int().positive(),
  requestId: z.string().guid(),
  title: z.string().trim().min(1).max(100),
  brief: z.string().trim().min(1).max(12000),
  mode: z.enum(["coordinated", "ordered"]),
  existingPrototype: z.object({
    taskId:z.string().guid(),
    previewUrl:z.url({protocol:/^https?$/}).max(2048).optional(),
  }).strict().optional(),
}).strict();
export type StartTeamWork = z.infer<typeof startTeamWorkSchema>;
export interface TeamWorkResult {
  tasks: { id: string; identifier: string | null }[];
  warnings: string[];
  reviewId?: string;
}

export const decideTeamPhaseSchema = z.object({
  roundId: z.string().guid(),
  evidence: z.string().length(64),
  decision: z.enum(["approve","return"]),
  feedback: z.string().trim().max(6000),
  restartFromStep: z.number().int().nonnegative().optional(),
}).strict().superRefine((d, ctx) => {
  if (d.decision === "return" && d.feedback.length === 0) {
    ctx.addIssue({ code: "custom", path: ["feedback"], message: "请告诉团队需要重做什么。" });
  }
  if (d.decision !== "return" && d.restartFromStep !== undefined) {
    ctx.addIssue({ code: "custom", path: ["restartFromStep"], message: "仅退回时可指定重做的起始步骤。" });
  }
});
export type TeamPhaseDecision = z.infer<typeof decideTeamPhaseSchema>;
export type TeamPhase = "prototype" | "production";
export interface TeamPhaseStepSummary {
  index: number;
  title: string;
  role: string;
  parallel: boolean;
}
export interface TeamPhaseRound {
  id: string;
  phase: TeamPhase;
  number: number;
  startStep?: number;
  tasks: TeamWorkResult["tasks"];
  deliveryCount?: number;
  previewUrl?: string;
  decision?: TeamPhaseDecision["decision"];
  feedback?: string;
  decidedAt?: string;
  evidence?: string;
  files?: TeamDeliveryFile[];
}
export interface TeamDeliveryFile {
  id: string;
  name: string;
  sha256: string;
}
export interface TeamPhaseReview {
  id: string;
  title: string;
  idea: string;
  teamRevision: number;
  round: TeamPhaseRound;
  history: TeamPhaseRound[];
  phaseSteps?: TeamPhaseStepSummary[];
  files: TeamDeliveryFile[];
  evidence: string;
  ready: boolean;
  missing: boolean;
  completed: number;
}
