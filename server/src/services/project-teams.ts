import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { sanitizeInheritedPaperclipEnv } from "@paperclipai/adapter-utils/server-utils";
import {
  agents, executionWorkspaces, issueRelations, issues, projectTeams, projectWorkspaces, projects, type Db,
} from "@paperclipai/db";
import {
  shouldStepRunVerification,
  type IssueExecutionState,
  type ProjectTeam,
  type ProjectTeamDraft,
  type StartTeamWork,
  type TeamDeliveryCheckResult,
  type TeamStepWorkspaceMode,
  type TeamVerificationCheck,
} from "@paperclipai/shared";
import { conflict, notFound, unprocessable } from "../errors.js";
import { persistActivity, publishActivity } from "./activity-log.js";
import {
  applyIssueExecutionPolicyTransition,
  initialTeamReviewState,
  initialTeamVerificationState,
  normalizeIssueExecutionPolicy,
  parseIssueExecutionState,
} from "./issue-execution-policy.js";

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
  executionState?: IssueExecutionState;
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
  const requiredCommandChecks = (team.verificationChecks ?? []).filter(c => Boolean(c.command) && c.required !== false);
  let previous: number[] = [], current: number[] = plan.length ? [0] : [];
  team.steps.forEach((s, i) => {
    if (!s.parallel) { previous = current; current = []; }
    current.push(plan.length);
    const rule = s.returnRule;
    const gateChecks = requiredCommandChecks.length && shouldStepRunVerification(s, i === team.steps.length - 1)
      ? requiredCommandChecks
      : undefined;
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
            `- 被分流的成员完成规则/资产修订后，可直接提交复核（\`status: "in_review"\`），若需${submitter}同步修改代码后再复测，也可在同一轮内通过 \`PATCH\` 传入 \`status: "in_progress", assigneeAgentId: "${rule.agentId}"\` 并附说明转交落地。`,
          ].join("\n")
        : null;
      const openingHandoffNote = previous.length > 0
        ? `前置依赖步骤全部完成后，系统会自动将本任务送入复核（in_review）并直接唤醒${reviewer}检查前置工作的实际产出（无需${submitter}空跑中转）。`
        : `首次由${submitter}提交实际版本、入口和必要材料给${reviewer}，提交本任务复核（in_review），系统自动交接。`;
      plan.push({
        title:`${input.title} · ${s.title}`, needs:previous, agentId:rule.agentId,
        ...(s.workspaceMode ? { workspaceMode: s.workspaceMode } : {}),
        executionState:initialTeamReviewState(review, gateChecks), executionPolicy:{...policy},
        description:[input.brief, ssotSection, checksSection, `## ${team.name} · 第 ${team.revision} 版 · 第 ${stepOffset + i + 1} 步（同一任务内往返）`,
          wsNote,
          openingHandoffNote,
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
      ...(gateChecks ? { executionState: initialTeamVerificationState(gateChecks) } : {}),
      description: brief + `\n\n## 你只负责第 ${stepOffset + i + 1} 步：${s.title}\n${s.instruction}`
        + (wsNote ? `\n\n${wsNote}` : "")
        + `\n\n系统已经创建全部步骤。请先查看前置任务的交付结果，不要重复派单。完成后用通俗中文写明做了什么、依据和结果。需要人工批准时先发起确认并等待，不要提前完成。`
        + (coordinated && i === 0 && leadOpens ? "\n\n" + kickoff : ""),
      agentId: s.agentId, needs: previous,
    });
  });
  return plan;
}

export const DEFAULT_VERIFICATION_CHECK_TIMEOUT_MS = 120_000;
const MAX_VERIFICATION_OUTPUT_CHARS = 1800;

/**
 * When all upstream blockers of a `teamReview` step complete, promote the
 * blocked issue directly into `in_review` for the reviewer so the submitter
 * does not burn an empty courier LLM turn just to forward prior work.
 */
export async function promoteDependencyReadyTeamReviewIssue(
  dbOrTx: Db,
  input: { companyId: string; dependentIssueId: string },
): Promise<{
  reviewerAgentId: string;
  previousState: IssueExecutionState;
  nextState: IssueExecutionState;
} | null> {
  const runInTx = async (tx: Db) => {
    const [issue] = await tx
      .select()
      .from(issues)
      .where(and(eq(issues.id, input.dependentIssueId), eq(issues.companyId, input.companyId)))
      .for("update");
    if (!issue || issue.status !== "blocked" || issue.executionRunId || issue.checkoutRunId) return null;
    const previousState = parseIssueExecutionState(issue.executionState);
    const review = previousState?.teamReview;
    if (!previousState || !review || previousState.status !== "idle" || (previousState.changesRequestedCount ?? 0) > 0) {
      return null;
    }
    const blockers = await tx
      .select({ status: issues.status })
      .from(issueRelations)
      .innerJoin(issues, eq(issueRelations.issueId, issues.id))
      .where(
        and(
          eq(issueRelations.companyId, input.companyId),
          eq(issueRelations.type, "blocks"),
          eq(issueRelations.relatedIssueId, issue.id),
        ),
      );
    if (!blockers.length || blockers.some(b => b.status !== "done")) return null;
    const policy = normalizeIssueExecutionPolicy(issue.executionPolicy);
    if (!policy) return null;
    const transition = applyIssueExecutionPolicyTransition({
      issue,
      policy,
      previousPolicy: policy,
      requestedStatus: "in_review",
      requestedAssigneePatch: {},
      actor: { agentId: review.agentId, userId: null },
      commentBody: "前置依赖步骤已全部完成，系统自动送交复核。",
    });
    const nextState = parseIssueExecutionState(transition.patch.executionState);
    if (!nextState || nextState.status !== "pending") return null;
    const now = new Date();
    await tx
      .update(issues)
      .set({
        status: "in_review",
        assigneeAgentId: review.reviewerAgentId,
        assigneeUserId: null,
        executionState: nextState as unknown as Record<string, unknown>,
        unblockDescriptor: null,
        blockedTransitionAt: null,
        blockedOwnerNotifiedAt: null,
        statusVersion: sql`${issues.statusVersion} + 1` as unknown as number,
        updatedAt: now,
      })
      .where(eq(issues.id, issue.id));
    const event = await persistActivity(tx, {
      companyId: input.companyId,
      actorType: "agent",
      actorId: review.agentId,
      action: "issue.updated",
      entityType: "issue",
      entityId: issue.id,
      issueId: issue.id,
      details: {
        status: "in_review",
        previousStatus: "blocked",
        assigneeAgentId: review.reviewerAgentId,
        autoPromotedTeamReview: true,
      },
    });
    return {
      reviewerAgentId: review.reviewerAgentId,
      previousState,
      nextState,
      publication: event.publication,
    };
  };

  if ("transaction" in dbOrTx && typeof dbOrTx.transaction === "function") {
    const promoted = await dbOrTx.transaction(async tx => runInTx(tx as unknown as Db));
    if (!promoted) return null;
    publishActivity(promoted.publication);
    return {
      reviewerAgentId: promoted.reviewerAgentId,
      previousState: promoted.previousState,
      nextState: promoted.nextState,
    };
  }
  const promoted = await runInTx(dbOrTx);
  if (!promoted) return null;
  publishActivity(promoted.publication);
  return {
    reviewerAgentId: promoted.reviewerAgentId,
    previousState: promoted.previousState,
    nextState: promoted.nextState,
  };
}

async function resolveLocalVerificationWorkspaceCwd(
  db: Db,
  issue: {
    companyId: string;
    projectId: string | null;
    projectWorkspaceId?: string | null;
    executionWorkspaceId?: string | null;
  },
): Promise<string | null> {
  let candidateCwd: string | null = null;
  if (issue.executionWorkspaceId) {
    const [execWs] = await db
      .select({ cwd: executionWorkspaces.cwd })
      .from(executionWorkspaces)
      .where(and(eq(executionWorkspaces.companyId, issue.companyId), eq(executionWorkspaces.id, issue.executionWorkspaceId)))
      .limit(1);
    if (execWs?.cwd) candidateCwd = execWs.cwd;
  }
  if (!candidateCwd && issue.projectWorkspaceId) {
    const [projWs] = await db
      .select({ cwd: projectWorkspaces.cwd })
      .from(projectWorkspaces)
      .where(and(eq(projectWorkspaces.companyId, issue.companyId), eq(projectWorkspaces.id, issue.projectWorkspaceId)))
      .limit(1);
    if (projWs?.cwd) candidateCwd = projWs.cwd;
  }
  if (!candidateCwd && issue.projectId) {
    const [primaryWs] = await db
      .select({ cwd: projectWorkspaces.cwd })
      .from(projectWorkspaces)
      .where(and(
        eq(projectWorkspaces.companyId, issue.companyId),
        eq(projectWorkspaces.projectId, issue.projectId),
        ne(projectWorkspaces.cwd, ""),
      ))
      .orderBy(desc(projectWorkspaces.isPrimary), asc(projectWorkspaces.createdAt))
      .limit(1);
    if (primaryWs?.cwd) candidateCwd = primaryWs.cwd;
  }
  if (!candidateCwd) return null;
  try {
    return statSync(candidateCwd).isDirectory() ? candidateCwd : null;
  } catch {
    return null;
  }
}

export async function runVerificationShellCommand(
  command: string,
  cwd: string,
  timeoutMs = DEFAULT_VERIFICATION_CHECK_TIMEOUT_MS,
): Promise<{ exitCode: number | null; timedOut: boolean; durationMs: number; outputTail: string }> {
  const started = Date.now();
  const sanitizedEnv: NodeJS.ProcessEnv = {
    ...sanitizeInheritedPaperclipEnv(process.env),
    CI: "1",
  };
  return new Promise(resolve => {
    let combined = "";
    let timedOut = false;
    let settled = false;
    const append = (chunk: Buffer | string) => {
      combined += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      if (combined.length > MAX_VERIFICATION_OUTPUT_CHARS * 2) {
        combined = combined.slice(-MAX_VERIFICATION_OUTPUT_CHARS);
      }
    };
    const child = spawn(command, {
      cwd,
      env: sanitizedEnv,
      shell: true,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    const killTree = () => {
      if (!child.pid) return;
      if (process.platform === "win32") {
        try {
          spawn("taskkill", ["/T", "/F", "/PID", String(child.pid)], { windowsHide: true, stdio: "ignore" });
        } catch { /* ignore */ }
      } else {
        try { process.kill(-child.pid, "SIGKILL"); } catch {
          try { child.kill("SIGKILL"); } catch { /* ignore */ }
        }
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, timeoutMs);
    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const outputTail = combined.trim().slice(-MAX_VERIFICATION_OUTPUT_CHARS);
      resolve({
        exitCode,
        timedOut,
        durationMs: Math.max(0, Date.now() - started),
        outputTail,
      });
    };
    child.on("error", err => {
      append(err.message);
      finish(1);
    });
    child.on("close", code => finish(code));
  });
}

/**
 * Execute frozen command-based `teamVerificationChecks` on the issue's bound
 * local workspace before allowing an agent to advance the task to `in_review`
 * or `done`. Stamps server-verified results onto `executionState` and rejects
 * with 422 on non-zero exit or timeout.
 */
export async function enforceTeamVerificationGatesOnIssueTransition(
  db: Db,
  input: {
    issue: {
      id: string;
      companyId: string;
      projectId: string | null;
      status: string;
      projectWorkspaceId?: string | null;
      executionWorkspaceId?: string | null;
      executionState?: unknown;
    };
    nextStatus: string;
    nextExecutionState?: unknown;
    timeoutMs?: number;
  },
): Promise<TeamDeliveryCheckResult[] | null> {
  const existingState = parseIssueExecutionState(input.issue.executionState);
  const checks = (existingState?.teamVerificationChecks ?? []).filter(c => Boolean(c.command) && c.required !== false);
  if (!checks.length) return null;

  const enteringReview = input.issue.status !== "in_review" && input.nextStatus === "in_review";
  const enteringDone = input.issue.status !== "done" && input.nextStatus === "done";
  if (!enteringReview && !enteringDone) return null;

  // If the implementer already passed all server checks when entering in_review
  // and the reviewer is now approving to done, keep the verified pass results
  // unless a check is missing or had not passed.
  if (enteringDone && input.issue.status === "in_review" && existingState?.teamVerificationResults?.length) {
    const byName = new Map(existingState.teamVerificationResults.map(r => [r.name, r]));
    const allAlreadyServerPassed = checks.every(c => {
      const prev = byName.get(c.name);
      return prev?.verifiedBy === "server" && prev.status === "pass";
    });
    if (allAlreadyServerPassed) return existingState.teamVerificationResults;
  }

  const cwd = await resolveLocalVerificationWorkspaceCwd(db, input.issue);
  if (!cwd) return null;

  const results: TeamDeliveryCheckResult[] = [];
  let failedCheck: { check: TeamVerificationCheck; result: TeamDeliveryCheckResult; outputTail: string } | null = null;
  for (const check of checks) {
    const exec = await runVerificationShellCommand(check.command!, cwd, input.timeoutMs);
    const passed = !exec.timedOut && exec.exitCode === 0;
    const summaryLine = exec.timedOut
      ? `执行超时（>${Math.round((input.timeoutMs ?? DEFAULT_VERIFICATION_CHECK_TIMEOUT_MS) / 1000)}s）`
      : passed
        ? `系统实测通过（exit 0 · ${(exec.durationMs / 1000).toFixed(1)}s）`
        : `退出码 ${exec.exitCode ?? "null"}（${(exec.durationMs / 1000).toFixed(1)}s）${exec.outputTail ? `：${exec.outputTail.slice(-260)}` : ""}`;
    const result: TeamDeliveryCheckResult = {
      name: check.name,
      status: passed ? "pass" : "fail",
      verifiedBy: "server",
      exitCode: exec.exitCode,
      durationMs: exec.durationMs,
      checkedAt: new Date().toISOString(),
      detail: summaryLine.slice(0, 400),
    };
    results.push(result);
    if (!passed) {
      failedCheck = { check, result, outputTail: exec.outputTail };
      break;
    }
  }

  if (failedCheck) {
    if (existingState) {
      await db
        .update(issues)
        .set({
          executionState: { ...existingState, teamVerificationResults: results },
          updatedAt: new Date(),
        })
        .where(and(eq(issues.id, input.issue.id), eq(issues.companyId, input.issue.companyId)));
    }
    const outputSnippet = failedCheck.outputTail ? `\n输出摘要：\n${failedCheck.outputTail.slice(-800)}` : "";
    throw unprocessable(
      `自动化门禁「${failedCheck.check.name}」（\`${failedCheck.check.command}\`）未通过：${failedCheck.result.detail}${outputSnippet}`,
      {
        code: "team_verification_gate_failed",
        checkName: failedCheck.check.name,
        command: failedCheck.check.command,
        exitCode: failedCheck.result.exitCode,
        results,
      },
    );
  }

  return results;
}
