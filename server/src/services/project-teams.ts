import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { agents, projectTeams, projects, type Db } from "@paperclipai/db";
import type { ProjectTeam, ProjectTeamDraft, StartTeamWork, TeamStepWorkspaceMode } from "@paperclipai/shared";
import { conflict, notFound, unprocessable } from "../errors.js";
import { persistActivity, publishActivity } from "./activity-log.js";
import { initialTeamReviewState, normalizeIssueExecutionPolicy } from "./issue-execution-policy.js";

export async function projectTeamForCompany(db: Db, companyId: string, teamId: string) {
  const [team] = await db.select().from(projectTeams)
    .where(and(eq(projectTeams.companyId, companyId), eq(projectTeams.id, teamId))).limit(1);
  if (!team) throw notFound("团队不存在，或不属于当前组织。");
  return team;
}

export async function validateTeamRoster(db: Db, companyId: string, team: ProjectTeamDraft, launching = false) {
  const rows = await db.select({ id: agents.id, name: agents.name, status: agents.status, lifecycle: agents.lifecycleState })
    .from(agents).where(and(eq(agents.companyId, companyId), inArray(agents.id, team.members.map(m => m.agentId))));
  if (rows.length !== team.members.length || rows.some(a => ["terminated", "pending_approval"].includes(a.status))) {
    throw unprocessable("团队中存在已移除、尚未获批或不属于当前组织的成员。");
  }
  const unavailable = rows.filter(a => a.status === "paused" || a.lifecycle !== "ready");
  if (launching && unavailable.length) throw conflict(`请先恢复以下成员，或在团队中更换人选：${unavailable.map(a => a.name).join("、")}`);
  return new Map(rows.map(a => [a.id, a.name]));
}

export function projectTeamService(db: Db) {
  return {
    list: (companyId: string) => db.select().from(projectTeams).where(eq(projectTeams.companyId, companyId))
      .orderBy(asc(projectTeams.name)),
    async save(companyId: string, actorId: string, draft: ProjectTeamDraft, current?: { id: string; revision: number }) {
      const { team, event } = await db.transaction(async tx => {
        const conn = tx as unknown as Db;
        await validateTeamRoster(conn, companyId, draft);
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"project-team:" + companyId}, 0))`);
        const [existing] = await tx.select({ id: projectTeams.id }).from(projectTeams)
          .where(and(eq(projectTeams.companyId, companyId), eq(projectTeams.name, draft.name)));
        if (existing && existing.id !== current?.id) throw conflict("此团队名称已被使用。");
        const payload = {
          ...draft,
          ssotPaths: draft.ssotPaths ?? [],
          verificationChecks: draft.verificationChecks ?? [],
        };
        const [team] = current
          ? await tx.update(projectTeams).set({ ...payload, revision: current.revision + 1, updatedAt: new Date() })
            .where(and(eq(projectTeams.id, current.id), eq(projectTeams.companyId, companyId),
              eq(projectTeams.revision, current.revision))).returning()
          : await tx.insert(projectTeams).values({ ...payload, companyId }).returning();
        if (!team) throw conflict("其他人已更新团队，请重新打开最新版本。");
        const event = await persistActivity(conn, {
          companyId, actorType: "user", actorId, entityType: "project_team", entityId: team.id,
          action: current ? "project_team.updated" : "project_team.created",
          details: { revision: team.revision, name: team.name, memberCount: team.members.length, stepCount: team.steps.length },
        });
        return { team, event };
      });
      publishActivity(event.publication);
      return team;
    },
    async remove(companyId: string, teamId: string, actorId: string) {
      const event = await db.transaction(async tx => {
        const [team] = await tx.select().from(projectTeams).where(and(eq(projectTeams.companyId, companyId),
          eq(projectTeams.id, teamId))).for("update");
        if (!team) throw notFound("团队不存在。");
        const [assigned] = await tx.select({ id: projects.id }).from(projects)
          .where(and(eq(projects.companyId, companyId), eq(projects.teamId, teamId))).limit(1);
        if (assigned) throw conflict("仍有项目由这支团队负责。请先将项目改派或解除关联，包括已归档项目。");
        await tx.delete(projectTeams).where(and(eq(projectTeams.companyId, companyId), eq(projectTeams.id, teamId)));
        return persistActivity(tx as unknown as Db, {
          companyId, actorType: "user", actorId, entityType: "project_team", entityId: teamId,
          action: "project_team.deleted", details: { name: team.name },
        });
      });
      publishActivity(event.publication);
    },
  };
}

// Freeze instructions in the actual tasks. Editing a team is never a write
// to the company's global reporting lines, an active task, or its workspace.
export interface TeamTask {
  title: string;
  description: string;
  agentId: string;
  needs: number[];
  workspaceMode?: TeamStepWorkspaceMode;
  executionPolicy?: Record<string, unknown>;
  executionState?: ReturnType<typeof initialTeamReviewState>;
}

export function describeTeamWork(
  team: Pick<ProjectTeam, "name"|"purpose"|"revision"|"leadAgentId"|"members"|"steps"|"ssotPaths"|"verificationChecks">,
  names: Map<string, string>, input: StartTeamWork, phased = false, stepOffset = 0): TeamTask[] {
  const members = team.members.map(m => {
    const name = names.get(m.agentId)!;
    const label = m.role === name ? name : `${m.role} · ${name}`;
    const reporting = m.managerId ? "向" + names.get(m.managerId) + "汇报" : "团队负责人";
    return `- [${label}](agent://${m.agentId})，${reporting}。${m.responsibility}`;
  });
  const routed = team.steps.some(s => s.returnRule);
  const steps = team.steps.map((s, i) => {
    const rule = s.returnRule;
    const alts = rule?.alternateTargets?.length
      ? " " + rule.alternateTargets.map(alt => `若${alt.condition}，可分流退给${names.get(alt.agentId)}处理。`).join("")
      : "";
    const branch = rule ? ` ${rule.pass}后继续。若${rule.condition}，退给${names.get(rule.agentId)}处理后交回本步，最多 ${rule.maxReturns} 次。${alts}` : "";
    const wsTag = s.workspaceMode === "isolated" ? "（独立工作区 Worktree）" : s.workspaceMode === "shared" ? "（共享工作区）" : "";
    return `${stepOffset + i + 1}. ${s.parallel ? "与上一项同时进行，" : ""}${s.title}${wsTag} · ${names.get(s.agentId)}：${s.instruction}${branch}`;
  });
  const ssotSection = team.ssotPaths?.length
    ? [
        "## 单一真相源（SSOT）与工作区规范",
        "以下仓库文件为本团队的权威基线，请直接读取并就地维护，不要只靠翻找历史评论拼凑规格：",
        ...team.ssotPaths.map(p => `- \`${p}\``),
        "临时测试脚本、截图、日志与打包产物请放在 `.paperclip-tmp/` 或系统临时目录，不要污染工作区根目录。",
      ].join("\n")
    : null;
  const checksSection = team.verificationChecks?.length
    ? [
        "## 自动化构建与验收门禁（红线）",
        "提交复核或阶段交付前，必须核对以下质量门禁，并在评论或 `team-delivery` 文档中附上实测命令退出状态与关键指标：",
        ...team.verificationChecks.map(c =>
          `- [${c.required === false ? "建议" : "必过"}] **${c.name}**${c.command ? `（命令：\`${c.command}\`）` : ""}：${c.criteria}`),
      ].join("\n")
    : null;
  const brief = [input.brief, `## ${team.name} · 第 ${team.revision} 版分工`, team.purpose, members.join("\n"),
    ssotSection, checksSection, "## 本次流程", steps.join("\n")].filter(Boolean).join("\n\n");
  if (input.mode === "coordinated" && !routed && !phased) return [{
    title: input.title, agentId: team.leadAgentId, needs: [] as number[],
    description: brief + "\n\n你是本次负责人。请按以上分工在本项目创建和分派真实子任务，设置前置依赖，跟进交付。需要人工决定时发起确认并等待答复。不得跳过现有审批。请用通俗中文说明每一步做了什么、依据、结果和下一步。",
  }];
  // A lead cannot enforce a configured return cap by writing free-form child
  // tasks. Materialize the reviewed graph in either mode. Reuse a sole opening
  // lead step, otherwise add a kickoff prerequisite for the entire first group.
  const coordinated = input.mode === "coordinated";
  const leadOpens = team.steps[0].agentId === team.leadAgentId && !team.steps[0].returnRule && !team.steps[1]?.parallel;
  const kickoff = "你是本轮负责人。核对范围、输入和授权，交代本轮执行重点。系统已创建各步骤，按结果自动退回和复核，不要再建同样的任务。遇到必须确认的新决定才请求授权。";
  const plan: TeamTask[] = [];
  if (coordinated && !leadOpens) plan.push({
    title: input.title + " · 负责人开场", description: brief + "\n\n" + kickoff, agentId:team.leadAgentId, needs:[],
  });
  let previous: number[] = [], current: number[] = plan.length ? [0] : [];
  team.steps.forEach((s, i) => {
    if (!s.parallel) { previous = current; current = []; }
    current.push(plan.length);
    const rule = s.returnRule;
    const wsNote = s.workspaceMode === "isolated"
      ? "本步采用独立工作区（Git Worktree）隔离执行。请在独立分支完成改动与验证，交付时写明分支名、改动范围与自测结果，避免直接覆盖共享主目录。"
      : null;
    if (rule) {
      const review = { ...rule, reviewerAgentId:s.agentId, stageId:randomUUID() };
      const policy = normalizeIssueExecutionPolicy({
        // The native engine escalates on the Nth rejection, before assigning
        // the executor. Permit exactly N returns, then hold rejection N+1.
        maxReviewRounds:rule.maxReturns + 1,
        stages:[{id:review.stageId,type:"review",participants:[{type:"agent",agentId:s.agentId}]}],
      })!;
      const submitter = names.get(rule.agentId), reviewer = names.get(s.agentId);
      const alternateRoutingGuide = rule.alternateTargets?.length
        ? [
            "本步支持按问题类型分流退回（均计入同一退回上限）：",
            `- 默认退回给${submitter}（\`${rule.agentId}\`）：若${rule.condition} → ${rule.action}`,
            ...rule.alternateTargets.map(alt =>
              `- 分流退回给${names.get(alt.agentId)}（\`${alt.agentId}\`）：若${alt.condition}，在 PATCH 时一并传入 \`assigneeAgentId: "${alt.agentId}"\` → ${alt.action}`),
          ].join("\n")
        : null;
      plan.push({
        title:`${input.title} · ${s.title}`, needs:previous, agentId:rule.agentId,
        ...(s.workspaceMode ? { workspaceMode: s.workspaceMode } : {}),
        executionState:initialTeamReviewState(review), executionPolicy:{...policy},
        description:[input.brief, ssotSection, checksSection, `## ${team.name} · 第 ${team.revision} 版 · 第 ${stepOffset + i + 1} 步（同一任务内往返）`,
          wsNote,
          `首次由${submitter}提交前置工作的实际版本、入口和必要材料给${reviewer}。不要重做前置工作。提交本任务复核（in_review），系统自动交接。`,
          `由${reviewer}独立判断。要求如下。\n${s.instruction}`,
          `若${rule.pass}，给出依据并通过复核（approve）。若${rule.condition}，用请求修改（request_changes），附事实、复现办法或建议，系统会退给${submitter}。不要把有问题的报告标为通过。`,
          "当前复核人使用 Paperclip 的评审操作。使用 PATCH /api/issues/{当前任务ID} 时，通过使用 status=done，退回使用 status=in_progress，两者都要在同一请求提交 comment。系统按决定交接，不会从报告正文猜测结论。",
          alternateRoutingGuide,
          `${submitter}${rule.alternateTargets?.length ? "或被分流的成员" : ""}收到退回后，${rule.action}。不同意也可以写明理由和证据，指出要对方核实的内容，再提交复核（in_review），由${reviewer}重新判断。`,
          `最多自动退回 ${rule.maxReturns} 次，超限会停下等待人工处理。不要改派给未授权成员、重建同名任务或单独派发新一轮复测。每次决定都要附上说明，保留必要审批。`,
        ].filter(Boolean).join("\n\n"),
      });
      return;
    }
    plan.push({
      title: `${input.title} · ${s.title}`,
      ...(s.workspaceMode ? { workspaceMode: s.workspaceMode } : {}),
      description: brief + `\n\n## 你只负责第 ${stepOffset + i + 1} 步：${s.title}\n${s.instruction}`
        + (wsNote ? `\n\n${wsNote}` : "")
        + `\n\n系统已经创建全部步骤。请先查看前置任务的交付结果，不要重复派单。完成后用通俗中文写明做了什么、依据和结果。需要人工批准时先发起确认并等待，不要提前完成。`
        + (coordinated && i === 0 && leadOpens ? "\n\n" + kickoff : ""),
      agentId: s.agentId, needs: previous,
    });
  });
  return plan;
}
