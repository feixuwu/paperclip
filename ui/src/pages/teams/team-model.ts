import { MAX_TEAM_RETURNS, projectTeamSchema, type ProjectTeamDraft, type Agent, type CompactIssue, type ProjectTeam } from "@paperclipai/shared";

export const teamDesignSearch = "设计一支团队";
export const teamDesignTitle = teamDesignSearch + " · ";

export function recentDesigns<T extends Pick<CompactIssue, "title" | "companyId" | "createdByUserId" | "status" | "visibility" | "isArchivedForMe">>(
  tasks: T[], companyId: string, userId: string,
) {
  return tasks.filter(task => task.companyId === companyId && task.createdByUserId === userId &&
    task.visibility === "private" && task.title.startsWith(teamDesignTitle) &&
    task.status !== "cancelled" && !task.isArchivedForMe).slice(0, 5);
}

export type TeamStep = ProjectTeamDraft["steps"][number];
export type TeamMember = ProjectTeamDraft["members"][number];
export type Placement = "before" | "parallel" | "after";
export type HumanGate = "idea" | "prototype" | "release" | `milestone-${number}`;

export function setPrototypeEnd(steps: TeamStep[], index:number) {
  return steps.map(({endsPrototype: _end,...step},i):TeamStep => i===index ? {...step,endsPrototype:true} : step);
}

export function setStepGateLabel(steps: TeamStep[], index: number, label: string | undefined) {
  const trimmed = label?.trim();
  return steps.map((step, i): TeamStep => {
    if (i !== index) return step;
    const { gateLabel: _old, ...rest } = step;
    return trimmed ? { ...rest, gateLabel: trimmed } : rest;
  });
}

// A stage is the same set of prerequisites that ordered dispatch uses.
export function stageGroups(steps: TeamStep[]) {
  const groups: number[][] = [];
  steps.forEach((step, index) => {
    if (!step.parallel || !groups.length) groups.push([]);
    groups[groups.length - 1].push(index);
  });
  return groups;
}

export function workflowPreview(steps: TeamStep[]) {
  return stageGroups(steps).map(group => {
    const titles = group.map(i => steps[i].title);
    return titles.length > 1 ? `并行（${titles.join("、")}）` : titles[0];
  }).join(" → ");
}

/** Insert or move one card relative to a stage. Other cards keep their peers. */
export function placeStep(steps: TeamStep[], source: TeamStep | number, target: number, placement: Placement) {
  const moving = typeof source === "number";
  const step = moving ? steps[source] : source;
  if (source === target) return { steps, index: target };
  const next = moving ? removeStep(steps, source) : steps.slice();
  const anchor = moving && source < target ? target - 1 : target;
  const stage = stageGroups(next).find(group => group.includes(anchor));
  const index = !stage ? next.length : placement === "before" ? stage[0] : stage[stage.length - 1] + 1;
  const extendProto = placement === "parallel" && next[index-1]?.endsPrototype;
  const extendGate = placement === "parallel" ? next[index-1]?.gateLabel : undefined;
  next.splice(index, 0, { ...step, parallel: Boolean(stage) && placement === "parallel" });
  let placed = extendProto ? setPrototypeEnd(next, index) : next;
  if (extendGate) {
    placed = setStepGateLabel(setStepGateLabel(placed, index - 1, undefined), index, extendGate);
  }
  return { steps: placed, index };
}

export function reportsByManager(members: TeamMember[]) {
  const children = new Map<string, TeamMember[]>();
  for (const member of members) {
    if (!member.managerId) continue;
    const group = children.get(member.managerId) ?? [];
    group.push(member);
    children.set(member.managerId, group);
  }
  return children;
}

export function managerCandidates(members: TeamMember[], agentId: string) {
  const children = reportsByManager(members);
  const blocked = new Set([agentId]);
  for (const id of blocked) {
    for (const child of children.get(id) ?? []) blocked.add(child.agentId);
  }
  return members.filter(m => !blocked.has(m.agentId));
}

/** Removing the first reviewer must not move her peers into the previous stage. */
export function removeStep(steps: ProjectTeamDraft["steps"], index: number) {
  const result = steps.slice();
  const [removed] = result.splice(index, 1);
  if (removed && !removed.parallel && result[index]?.parallel) {
    result[index] = { ...result[index], parallel: false };
  }
  const lastIdx = result.length - 1;
  if (lastIdx >= 0 && result[lastIdx]?.gateLabel) {
    const { gateLabel: _removedGate, ...rest } = result[lastIdx]!;
    result[lastIdx] = rest;
  }
  return result;
}

/** Moving a step exchanges its position, keeping the stage boundaries visible in the editor. */
export function moveStep(steps: ProjectTeamDraft["steps"], from: number, to: number) {
  return reordered(steps, from, to).map((step, index) => ({ ...step,
    parallel: steps[index].parallel,
    ...(steps[index].endsPrototype ? { endsPrototype: steps[index].endsPrototype } : { endsPrototype: undefined }),
    ...(steps[index].gateLabel ? { gateLabel: steps[index].gateLabel } : { gateLabel: undefined }),
  }));
}

export const emptyTeam = (): ProjectTeamDraft => ({
  name: "", purpose: "", leadAgentId: "", members: [], steps: [],
});

export function teamDraft(team: ProjectTeam): ProjectTeamDraft {
  const { name, purpose, members, steps, leadAgentId, ssotPaths, verificationChecks } = team;
  return {
    name, purpose, members, steps, leadAgentId,
    ...(ssotPaths?.length ? { ssotPaths } : {}),
    ...(verificationChecks?.length ? { verificationChecks } : {}),
  };
}

export function withRoster(team: ProjectTeamDraft, agents: Pick<Agent, "id" | "name" | "title" | "reportsTo">[], leadId?: string): ProjectTeamDraft {
  const ids = new Set(agents.map(a => a.id));
  const lead = leadId ?? (ids.has(team.leadAgentId) ? team.leadAgentId : agents.find(a => !ids.has(a.reportsTo ?? ""))?.id ?? agents[0]?.id ?? "");
  const prior = new Map(team.members.map(m => [m.agentId, m]));
  const members = agents.map(a => {
    const old = prior.get(a.id);
    const manager = old ? old.managerId : a.reportsTo;
    return {
      agentId: a.id, role: old?.role ?? a.title ?? a.name, responsibility: old?.responsibility ?? "",
      managerId: a.id === lead ? null : manager && ids.has(manager) && (!leadId || a.id !== team.leadAgentId) ? manager : lead,
    };
  });
  return { ...team, leadAgentId: lead, members,
    steps: team.steps.length ? team.steps.map(s => {
      const next = ids.has(s.agentId) ? s : { ...s, agentId: "" };
      if (!s.returnRule) return next;
      const alternateTargets = s.returnRule.alternateTargets?.map(alt =>
        ids.has(alt.agentId) ? alt : { ...alt, agentId: "" });
      return {
        ...next,
        returnRule: {
          ...s.returnRule,
          agentId: ids.has(s.returnRule.agentId) ? s.returnRule.agentId : "",
          ...(alternateTargets ? { alternateTargets } : {}),
        },
      };
    })
      : lead ? [{ title: "明确需求与交付目标", instruction: "梳理需求、交付内容和验收标准，列出需要确认的问题。", agentId: lead, parallel: false }] : [] };
}

export function draftPrompt(goal: string, agents: Agent[]) {
  const people = agents.map(({ id, name, role, title }) => ({ id, name, role: title ?? role }));
  return [
    "你受邀为组织设计一支项目团队。这里只做团队方案，不实际执行项目。请勿创建或变更团队、成员、权限、项目或其他任务，不要派单。只在当前任务交付一份草案。",
    "根据下方需求，在提供的候选人中选择合适的成员，排出工作流程。用通俗中文写清分工、每步产出和验收标准。可以安排并行评审和汇合。最后明确由谁交付。",
    "将结果作为本任务的一条评论提交，内容只包含一个 JSON 对象，也可以写入当前任务键为 team-draft 的文档。交付后完成本任务。",
    '格式 {"name":"团队名","purpose":"业务目标","leadAgentId":"负责人的ID","members":[{"agentId":"ID","role":"岗位","responsibility":"职责","managerId":null}],"steps":[{"title":"步骤名","instruction":"可执行的详细要求","agentId":"ID","parallel":false}]}',
    "只用候选人真实 ID。负责人必须在成员中且只有负责人 managerId 为 null。其他成员向团队内成员逐级汇报。parallel 为 true 表示和上一项同时开始，第一步必须为 false。不要附带任何配置、密钥、命令或授权字段。",
    '需要人工分阶段验收时，可在阶段末步设置 "endsPrototype":true（原型验收）或 "gateLabel":"里程碑名"（如“概念立项”“垂直切片”）。每个验收点后至少保留一组非并行步骤，最后一步结束后默认等待发布前验收。无须创建代替用户的 Agent，也不要安排自动发布。并行改代码/资产的步骤可加 "workspaceMode":"isolated" 启用独立工作区（Git Worktree）。可按需添加 "ssotPaths":["docs/GDD.md"] 指定单一真相源文档，并添加 "verificationChecks":[{"name":"构建检查","command":"pnpm build","criteria":"无报错","required":true}] 指定自动化红线。',
    `需要根据结果退回时，在检查步骤上加可选字段 "returnRule":{"condition":"验收未通过","pass":"验收通过","agentId":"提交并处理退回的另一位成员ID","action":"复现并修正，再提交复测。有异议请附证据。","maxReturns":2,"alternateTargets":[{"condition":"规则或体验问题","agentId":"另一位成员ID","action":"修订规则后交回复核"}]}。由默认接收人先提交，该步骤执行人检查，必要时按问题类型分流给 alternateTargets。自动退回上限可设为 1 到 ${MAX_TEAM_RETURNS} 次。不要另建循环或重复派单。`,
    "候选成员（仅供参考）", JSON.stringify(people), "待分析的团队目标", JSON.stringify(goal),
  ].join("\n\n");
}

export function parseDraft(text: string, agents: Agent[]) {
  const source = text.match(/```(?:json)?\s*([\s\S]+?)```/i)?.[1] ?? text;
  let data: unknown;
  try { data = JSON.parse(source.trim()); }
  catch { throw new Error("尚未找到完整的 JSON 草案。可以查看设计任务，或手动修改后再导入。"); }
  const parsed = projectTeamSchema.safeParse(data);
  if (!parsed.success) throw new Error("草案格式需要调整。" + parsed.error.issues[0].message);
  const allowed = new Set(agents.map(a => a.id));
  if (parsed.data.members.some(m => !allowed.has(m.agentId))) throw new Error("草案包含当前组织以外或已不可用的成员。");
  return parsed.data;
}

export function reordered<T>(items: T[], from: number, to: number) {
  const copy = items.slice();
  copy.splice(to, 0, ...copy.splice(from, 1));
  return copy;
}
