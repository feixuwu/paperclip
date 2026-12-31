import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  activityLog, approvals, assets, documents, issueApprovals, issueAttachments, issueDocuments,
  issues, issueThreadInteractions, projectTeamRuns, type Db,
} from "@paperclipai/db";
import {
  prototypeEnd, type ProjectTeam, type ProjectTeamDraft, type StartTeamWork,
  type TeamPhase, type TeamPhaseReview, type TeamPhaseRound, type TeamPhaseStepSummary,
} from "@paperclipai/shared";
import { conflict, notFound, unprocessable } from "../errors.js";

export type StoredTeamRun = typeof projectTeamRuns.$inferSelect;
export type ReviewScope = { companyId: string; projectId: string; ownerUserId: string };

export function ownedRuns(scope: ReviewScope) {
  return and(eq(projectTeamRuns.companyId,scope.companyId),eq(projectTeamRuns.projectId,scope.projectId),
    eq(projectTeamRuns.ownerUserId,scope.ownerUserId));
}

export function openRound(phase: TeamPhase, number: number, startStep?: number): TeamPhaseRound {
  return {id:randomUUID(),phase,number,tasks:[],...(startStep && startStep > 0 ? {startStep} : {})};
}

function phaseStepSlice(team: ProjectTeamDraft, phase: TeamPhase) {
  const split = prototypeEnd(team)+1;
  if (split <= 0 || split >= team.steps.length) throw conflict("团队缺少完整的原型与正式制作阶段。");
  return phase === "prototype" ? team.steps.slice(0,split) : team.steps.slice(split);
}

function summarizePhaseSteps(team: ProjectTeamDraft, phase: TeamPhase): TeamPhaseStepSummary[] {
  const split = prototypeEnd(team)+1;
  if (split <= 0 || split >= team.steps.length) return [];
  const roles = new Map(team.members.map(m => [m.agentId, m.role]));
  const slice = phase === "prototype" ? team.steps.slice(0,split) : team.steps.slice(split);
  return slice.map((step, index) => ({
    index,
    title: step.title,
    role: roles.get(step.agentId) ?? "",
    parallel: step.parallel,
  }));
}

export function phasePlan(team: ProjectTeamDraft, title: string, idea: string,
  round: TeamPhaseRound, history: TeamPhaseRound[]) {
  const fullSteps = phaseStepSlice(team, round.phase);
  const start = round.startStep ?? 0;
  if (start < 0 || start >= fullSteps.length || (start > 0 && fullSteps[start]!.parallel)) {
    throw unprocessable("请从本阶段某一组步骤的起点开始定向迭代。");
  }
  const prototype = round.phase === "prototype";
  const steps = fullSteps.slice(start);
  const stage = prototype ? "原型" : "正式制作";
  const last = history.at(-1);
  const accepted = history.find(r => r.phase === "prototype" && r.decision === "approve");
  const link = (r: TeamPhaseRound) => {
    const task = r.tasks.at(-1)!;
    const file = r.files?.find(f=>/\.html?$/i.test(f.name)) ?? r.files?.[0];
    return `交付任务 ${task.identifier ?? task.id}` + (file ? `（附件 ${file.id}，SHA-256 ${file.sha256}）` : "");
  };
  const baseline = start > 0
    ? [...history].reverse().find(r => r.phase === round.phase && (r.startStep ?? 0) === 0)
    : undefined;
  const retainedContext = start > 0 && last?.decision === "return"
    ? [
        `本次为定向迭代：保留前 ${start} 步的既有结论与前置产出，直接从本阶段第 ${start + 1} 步「${fullSteps[start]!.title}」起步修订。`,
        `上一轮参考任务（${link(last)}）：${last.tasks.map(t => t.identifier ?? t.id).join("、")}。`,
        baseline && baseline.id !== last.id
          ? `保留的前置基线轮次（第 ${baseline.number} 轮，${link(baseline)}）：${baseline.tasks.slice(0, start).map(t => t.identifier ?? t.id).join("、")}。`
          : null,
        "除非用户明确要求，不要推翻未涉及的前置方案。",
      ].filter(Boolean).join("")
    : null;
  const brief = [
    "## 用户创意",idea,
    `## ${stage}第 ${round.number} 轮`,
    prototype ? "只制作供本人体验的原型。保留最重要的可玩选择，交付后等发起人亲自验收，不要启动正式制作。"
      : "只制作基于已验收原型的正式候选产品，交付后等发起人亲自验收。不要重启原型设计，也不要对外发布。",
    accepted && `已验收的原型见 ${link(accepted)}。用户意见：${accepted.feedback || "通过，保留已验收的核心体验。"}`,
    last?.decision === "return" && `用户退回了上一轮 ${link(last)}。本轮必须针对以下意见重做：\n${last.feedback}`,
    retainedContext,
    "新文件请单独存放，保留以往各版和验收依据。最后一步请在本任务附上可以检查的交付文件、版本说明和体验方法。不要替用户验收，也不要重复创建验收任务。团队内部的返修、复测按已有授权自行处理，仍需遵守必要的审批与预算限制。",
  ].filter(Boolean).join("\n\n");
  return {steps,brief,title:`${title} · ${stage}第 ${round.number} 轮`};
}

// Bringing an existing delivery into review creates no executor and never
// rewrites the completed project task or treats a past AI verdict as consent.
export async function adoptPrototype(db: Db, scope: ReviewScope, input: StartTeamWork, team: ProjectTeam, round: TeamPhaseRound) {
  const source = input.existingPrototype!;
  const rows = await db.select({id:issues.id,identifier:issues.identifier,status:issues.status,details:activityLog.details})
    .from(issues).innerJoin(activityLog,and(eq(activityLog.companyId,scope.companyId),
      eq(activityLog.entityType,"issue"),sql`${activityLog.entityId} = ${issues.id}::text`,eq(activityLog.action,"issue.created"),
      sql`${activityLog.details}->>'requestId' = ${input.requestId}`,sql`${activityLog.details}->>'teamId' = ${team.id}`,
      eq(activityLog.actorType,"user"),eq(activityLog.actorId,scope.ownerUserId)))
    .where(and(eq(issues.companyId,scope.companyId),eq(issues.projectId,scope.projectId),
      eq(issues.createdByUserId,scope.ownerUserId),eq(issues.visibility,"open"))).orderBy(issues.id).for("share",{of:issues});
  rows.sort((a,b)=>Number(a.details?.step)-Number(b.details?.step));
  if (rows.at(-1)?.id !== source.taskId || rows.some((r,i)=>r.details?.step !== i || r.details?.roundId)) {
    throw notFound("找不到由你发起的这次团队交付。");
  }
  if (rows.some(r=>r.status !== "done")) throw conflict("请先完成原型交付。");
  round.tasks = rows.map(({id,identifier})=>({id,identifier}));
  round.previewUrl = source.previewUrl;
}

const reviewColumns = {
  id:projectTeamRuns.id,title:projectTeamRuns.title,idea:projectTeamRuns.idea,
  teamRevision:projectTeamRuns.teamRevision,team:projectTeamRuns.team,rounds:projectTeamRuns.rounds,
};
type ReviewData = Pick<StoredTeamRun,keyof typeof reviewColumns>;

export async function listTeamReviews(db: Db, scope: ReviewScope) {
  const runs = await db.select(reviewColumns).from(projectTeamRuns).where(ownedRuns(scope))
    .orderBy(desc(projectTeamRuns.updatedAt));
  return inspectReviews(db,scope,runs);
}

// Read readiness from actual task state. Neither a UI visit nor a task update
// can create downstream work. A signed-in owner must decide on this snapshot.
export async function inspectReviews(db: Db, scope: ReviewScope, runs: ReviewData[], lock = false): Promise<TeamPhaseReview[]> {
  if (!runs.length) return [];
  const ids = runs.flatMap(run=>run.rounds.at(-1)!.tasks.map(t=>t.id));
  const companyId = scope.companyId;
  const taskQuery = db.select({
    id:issues.id,status:issues.status,version:issues.statusVersion,updated:issues.updatedAt,
    state:issues.executionState,live:issues.executionRunId,
  }).from(issues).where(and(eq(issues.companyId,companyId),eq(issues.projectId,scope.projectId),
    eq(issues.visibility,"open"),inArray(issues.id,ids))).orderBy(issues.id);
  const tasks = await (lock ? taskQuery.for("update") : taskQuery);
  const byId = new Map(tasks.map(t=>[t.id,t]));
  const deliveryIds = (round:TeamPhaseRound) => round.tasks.slice(-(round.deliveryCount ?? 1))
    .map(t=>t.id).filter(id=>byId.has(id));
  const deliveries = runs.flatMap(run=>deliveryIds(run.rounds.at(-1)!));
  const fileQuery = db.select({issueId:issueAttachments.issueId,id:issueAttachments.id,
    name:assets.originalFilename,sha256:assets.sha256})
    .from(issueAttachments).innerJoin(assets,and(eq(assets.id,issueAttachments.assetId),eq(assets.companyId,companyId)))
    .where(and(eq(issueAttachments.companyId,companyId),inArray(issueAttachments.issueId,deliveries)))
    .orderBy(issueAttachments.id);
  const docQuery = db.select({issueId:issueDocuments.issueId,id:documents.id,version:documents.latestRevisionId})
    .from(issueDocuments).innerJoin(documents,and(eq(documents.id,issueDocuments.documentId),eq(documents.companyId,companyId)))
    .where(and(eq(issueDocuments.companyId,companyId),inArray(issueDocuments.issueId,deliveries))).orderBy(documents.id);
  const files = await (lock ? fileQuery.for("share") : fileQuery);
  const docs = await (lock ? docQuery.for("share") : docQuery);
  const approvalsPending = await db.select({id:issueApprovals.issueId}).from(issueApprovals)
    .innerJoin(approvals,and(eq(approvals.id,issueApprovals.approvalId),eq(approvals.companyId,companyId)))
    .where(and(eq(issueApprovals.companyId,companyId),inArray(issueApprovals.issueId,ids),
      inArray(approvals.status,["pending","revision_requested"])));
  const pending = await db.select({id:issueThreadInteractions.issueId}).from(issueThreadInteractions)
    .where(and(eq(issueThreadInteractions.companyId,companyId),inArray(issueThreadInteractions.issueId,ids),
      eq(issueThreadInteractions.status,"pending")));
  const waits = new Set([...approvalsPending,...pending].map(row=>row.id));
  const outputs = groupOutputs(files);
  const revisions = groupOutputs(docs);
  return runs.map(run=>{
    const round = run.rounds.at(-1)!;
    const delivery = deliveryIds(round);
    const batch = round.tasks.map(t=>byId.get(t.id));
    const missing = batch.some(t=>!t);
    const completed = batch.filter(t=>t?.status==="done" && !t.live && !waits.has(t.id) &&
      (!t.state?.teamReview || t.state.status==="completed")).length;
    const attachments = delivery.flatMap(id=>outputs.get(id) ?? []).map(f=>({id:f.id,name:f.name ?? "交付文件",sha256:f.sha256}));
    const evidence = createHash("sha256").update(JSON.stringify([round.id,batch,attachments,delivery.map(id=>revisions.get(id))])).digest("hex");
    return {
      id:run.id,title:run.title,idea:run.idea,teamRevision:run.teamRevision,
      round,history:run.rounds.slice(0,-1),phaseSteps:summarizePhaseSteps(run.team,round.phase),
      files:round.files ?? attachments,
      completed,missing,ready:!round.decision && !missing && completed===round.tasks.length,evidence,
    };
  });
}

function groupOutputs<T extends {issueId:string}>(rows:T[]) {
  const map = new Map<string,T[]>();
  for (const row of rows) {
    const group = map.get(row.issueId) ?? [];
    group.push(row);
    map.set(row.issueId,group);
  }
  return map;
}
