import { z } from "zod";

// One bounded review loop per step. Recipients are team members, not array
// positions, so moving steps never retargets a return.
export const MAX_TEAM_RETURNS = 10;
export const MAX_TEAM_MILESTONES = 8;
export const MAX_TEAM_SSOT_PATHS = 12;
export const MAX_TEAM_VERIFICATION_CHECKS = 8;

export const teamStepWorkspaceModeSchema = z.enum(["inherit", "shared", "isolated"]);
export type TeamStepWorkspaceMode = z.infer<typeof teamStepWorkspaceModeSchema>;

export const teamVerificationCheckSchema = z.object({
  name: z.string().trim().min(1).max(80),
  command: z.string().trim().min(1).max(300).optional(),
  criteria: z.string().trim().min(1).max(400),
  required: z.boolean().optional(),
}).strict();
export type TeamVerificationCheck = z.infer<typeof teamVerificationCheckSchema>;

export const teamDeliveryCheckResultSchema = z.object({
  name: z.string().trim().min(1).max(80),
  status: z.enum(["pass", "fail", "skip"]),
  detail: z.string().trim().min(1).max(400).optional(),
  verifiedBy: z.enum(["server", "agent"]).optional(),
  exitCode: z.number().int().nullable().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  checkedAt: z.string().optional(),
}).strict();
export type TeamDeliveryCheckResult = z.infer<typeof teamDeliveryCheckResultSchema>;

export const teamDeliverySummarySchema = z.object({
  previewUrl: z.url({ protocol: /^https?$/ }).max(2048).optional(),
  summary: z.string().trim().min(1).max(2000).optional(),
  playtestGuide: z.string().trim().min(1).max(2000).optional(),
  highlights: z.array(z.string().trim().min(1).max(240)).max(10).optional(),
  checkResults: z.array(teamDeliveryCheckResultSchema).max(16).optional(),
}).strict();
export type TeamDeliverySummary = z.infer<typeof teamDeliverySummarySchema>;

export function parseTeamDeliverySummary(body: string): TeamDeliverySummary | null {
  const source = body.match(/```(?:json)?\s*([\s\S]+?)```/i)?.[1] ?? body;
  let raw: unknown;
  try { raw = JSON.parse(source.trim()); }
  catch { return null; }
  const parsed = teamDeliverySummarySchema.safeParse(raw);
  if (!parsed.success) return null;
  const data = parsed.data;
  if (!data.previewUrl && !data.summary && !data.playtestGuide && !data.highlights?.length && !data.checkResults?.length) {
    return null;
  }
  return data;
}

export const teamReturnAlternateTargetSchema = z.object({
  condition: z.string().trim().min(1).max(100),
  agentId: z.string().guid(),
  action: z.string().trim().min(1).max(800),
}).strict();
export type TeamReturnAlternateTarget = z.infer<typeof teamReturnAlternateTargetSchema>;

export const teamReturnRuleSchema = z.object({
  condition: z.string().trim().min(1).max(100),
  pass: z.string().trim().min(1).max(60),
  agentId: z.string().guid(),
  action: z.string().trim().min(1).max(800),
  maxReturns: z.number().int().min(1).max(MAX_TEAM_RETURNS),
  alternateTargets: z.array(teamReturnAlternateTargetSchema).max(5).optional(),
}).strict();
export type TeamReturnRule = z.infer<typeof teamReturnRuleSchema>;

// Server-owned snapshot on the task. A review may outlive the team revision.
export const teamReviewSchema = teamReturnRuleSchema.extend({
  reviewerAgentId: z.string().guid(),
  stageId: z.string().guid(),
});
export type TeamReview = z.infer<typeof teamReviewSchema>;

function isSafeRelativePath(value: string) {
  if (/^([a-zA-Z]:|[\\/])/.test(value)) return false;
  return !value.split(/[\\/]/).some(part => part === "..");
}

const ssotPath = z.string().trim().min(1).max(160).refine(
  isSafeRelativePath,
  { message: "请填写仓库内的相对路径，不能使用绝对路径或 ..。" },
);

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
  // Optional milestone acceptance gate after this stage group (e.g. 概念立项, 垂直切片).
  gateLabel: z.string().trim().min(1).max(40).optional(),
  // Optional execution workspace policy for this step (e.g. isolated Git worktree for parallel coders/artists).
  workspaceMode: teamStepWorkspaceModeSchema.optional(),
  // Optional override for whether required command-based verificationChecks run as a server gate on this step.
  runVerification: z.boolean().optional(),
}).strict();

export const projectTeamSchema = z.object({
  name: z.string().trim().min(1).max(80),
  purpose: z.string().trim().max(1500),
  leadAgentId: z.string().guid(),
  members: z.array(member).min(1).max(50),
  steps: z.array(step).min(1).max(40),
  ssotPaths: z.array(ssotPath).max(MAX_TEAM_SSOT_PATHS).optional(),
  verificationChecks: z.array(teamVerificationCheckSchema).max(MAX_TEAM_VERIFICATION_CHECKS).optional(),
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
  const gatedIndexes = data.steps.flatMap((s, i) => (s.endsPrototype || s.gateLabel) ? [i] : []);
  if (gatedIndexes.length > MAX_TEAM_MILESTONES) {
    fail(`最多设置 ${MAX_TEAM_MILESTONES} 个阶段验收点。`);
  }
  for (const idx of gatedIndexes) {
    const s = data.steps[idx]!;
    if (s.gateLabel && (!data.steps[idx + 1] || data.steps[idx + 1]!.parallel)) {
      ctx.addIssue({
        code: "custom",
        path: ["steps", idx, "gateLabel"],
        message: "请把阶段验收点放在两组完整的步骤之间，并为下一阶段保留至少一步。",
      });
    }
  }
  if (data.ssotPaths && new Set(data.ssotPaths).size !== data.ssotPaths.length) {
    ctx.addIssue({ code: "custom", path: ["ssotPaths"], message: "单一真相源路径不能重复。" });
  }
  if (data.verificationChecks) {
    const seen = new Set<string>();
    data.verificationChecks.forEach((check, idx) => {
      if (seen.has(check.name)) {
        ctx.addIssue({ code: "custom", path: ["verificationChecks", idx, "name"], message: "自动化门禁名称不能重复。" });
      } else {
        seen.add(check.name);
      }
    });
  }
  if (data.steps.some(s => !members.has(s.agentId))) fail("请为每一步选择团队内的执行人。");
  data.steps.forEach((s, i) => {
    const rule = s.returnRule;
    if (!rule) return;
    const invalid = (message: string, subpath: (string | number)[] = []) =>
      ctx.addIssue({ code:"custom", path:["steps",i,"returnRule",...subpath], message });
    if (!members.has(rule.agentId) || rule.agentId === s.agentId) invalid("请选择团队里另一位成员来处理退回的问题。");
    if (rule.condition === rule.pass) invalid("继续和退回的条件不能相同。");
    const seenTargets = new Set<string>([rule.agentId]);
    rule.alternateTargets?.forEach((alt, altIdx) => {
      if (!members.has(alt.agentId) || alt.agentId === s.agentId) {
        invalid("请选择团队里另一位成员作为分流退回对象。", ["alternateTargets", altIdx, "agentId"]);
      } else if (seenTargets.has(alt.agentId)) {
        invalid("退回分流对象不能与默认对象或其他分流重复。", ["alternateTargets", altIdx, "agentId"]);
      } else {
        seenTargets.add(alt.agentId);
      }
      if (alt.condition === rule.pass) {
        invalid("继续和退回的条件不能相同。", ["alternateTargets", altIdx, "condition"]);
      }
    });
  });
});

export type ProjectTeamDraft = z.infer<typeof projectTeamSchema>;
export function prototypeEnd(team: Pick<ProjectTeamDraft, "steps">) {
  return team.steps.findIndex(s => s.endsPrototype);
}

export type TeamPhase = "prototype" | "milestone" | "production";
export interface TeamPhaseDefinition {
  index: number;
  start: number;
  end: number;
  phase: TeamPhase;
  label: string;
  isFinal: boolean;
}

/**
 * Derive ordered human-gated phases from a team's step list.
 * - No `endsPrototype` or `gateLabel` -> `[]` (single-pass team).
 * - Only `endsPrototype` -> legacy 2-phase `[prototype, production]`.
 * - Custom `gateLabel` (optionally combined with `endsPrototype`) -> multi-milestone phases ending with `production`.
 */
export function teamPhases(team: Pick<ProjectTeamDraft, "steps">): TeamPhaseDefinition[] {
  const gates = team.steps.flatMap((s, i) => (s.endsPrototype || s.gateLabel) ? [i] : []);
  if (!gates.length) return [];
  const phases: TeamPhaseDefinition[] = [];
  let start = 0;
  for (const end of gates) {
    const s = team.steps[end]!;
    phases.push({
      index: phases.length,
      start,
      end,
      phase: s.endsPrototype ? "prototype" : "milestone",
      label: s.gateLabel ?? "原型",
      isFinal: false,
    });
    start = end + 1;
  }
  if (start < team.steps.length) {
    phases.push({
      index: phases.length,
      start,
      end: team.steps.length - 1,
      phase: "production",
      label: "正式产品",
      isFinal: true,
    });
  }
  return phases;
}

export function hasTeamPhases(team: Pick<ProjectTeamDraft, "steps">) {
  return teamPhases(team).length >= 2;
}

export function shouldStepRunVerification(
  s: Pick<ProjectTeamDraft["steps"][number], "runVerification" | "returnRule" | "endsPrototype" | "gateLabel">,
  isLastStep: boolean,
): boolean {
  if (s.runVerification !== undefined) return s.runVerification;
  return Boolean(s.returnRule || s.endsPrototype || (isLastStep && !s.gateLabel));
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
  useLatestTeamRevision: z.boolean().optional(),
}).strict().superRefine((d, ctx) => {
  if (d.decision === "return" && d.feedback.length === 0) {
    ctx.addIssue({ code: "custom", path: ["feedback"], message: "请告诉团队需要重做什么。" });
  }
  if (d.decision !== "return" && d.restartFromStep !== undefined) {
    ctx.addIssue({ code: "custom", path: ["restartFromStep"], message: "仅退回时可指定重做的起始步骤。" });
  }
  if (d.useLatestTeamRevision && d.restartFromStep !== undefined) {
    ctx.addIssue({ code: "custom", path: ["restartFromStep"], message: "升级到团队最新流程时不能同时指定定向迭代起始步骤。" });
  }
});
export type TeamPhaseDecision = z.infer<typeof decideTeamPhaseSchema>;
export interface TeamPhaseStepSummary {
  index: number;
  title: string;
  role: string;
  parallel: boolean;
}
export interface TeamPhaseRound {
  id: string;
  phase: TeamPhase;
  phaseIndex?: number;
  phaseLabel?: string;
  teamRevision?: number;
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
  latestTeamRevision?: number;
  canUpgradeTeamRevision?: boolean;
  round: TeamPhaseRound;
  history: TeamPhaseRound[];
  phaseIndex?: number;
  phaseLabel?: string;
  phases?: TeamPhaseDefinition[];
  phaseSteps?: TeamPhaseStepSummary[];
  verificationChecks?: TeamVerificationCheck[];
  deliverySummary?: TeamDeliverySummary;
  files: TeamDeliveryFile[];
  evidence: string;
  ready: boolean;
  missing: boolean;
  completed: number;
}
