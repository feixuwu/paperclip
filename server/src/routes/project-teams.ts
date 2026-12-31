import type { Request, Router } from "express";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { type Db, projects, projectTeams, projectTeamRuns, projectWorkspaces } from "@paperclipai/db";
import {
  decideTeamPhaseSchema, hasTeamPhases, projectTeamSchema, startTeamWorkSchema, teamPhases, updateProjectTeamSchema,
  type ProjectTeamDraft, type StartTeamWork, type TeamPhaseRound, type TeamWorkResult,
} from "@paperclipai/shared";
import { assertBoard, assertCompanyAccess, getActorInfo } from "./authz.js";
import { conflict, forbidden, notFound } from "../errors.js";
import { accessService, instanceSettingsService, issueService } from "../services/index.js";
import { persistActivity, publishActivity, type ActivityPublication } from "../services/activity-log.js";
import { getDefaultCloudTrialInferenceController } from "../services/cloud-trial-inference.js";
import { heartbeatService } from "../services/heartbeat.js";
import { queueIssueAssignmentWakeup } from "../services/issue-assignment-wakeup.js";
import { describeTeamWork, projectTeamService, validateTeamRoster } from "../services/project-teams.js";

import {
  adoptPrototype, inspectReviews, listTeamReviews, openRound, ownedRuns, phasePlan, resolveRoundPhase, type ReviewScope,
} from "../services/project-team-reviews.js";

export function registerProjectTeamRoutes(router: Router, db: Db) {
  const teams = projectTeamService(db);
  const uuid = z.string().guid();
  const base = "/companies/:companyId/project-teams";
  function company(req: Request) {
    assertBoard(req);
    const id = uuid.parse(req.params.companyId);
    assertCompanyAccess(req, id);
    return id;
  }
  async function canEdit(req: Request, companyId: string) {
    const actor = req.actor;
    if (actor.type !== "board" || !actor.userId) return false;
    return actor.source === "local_implicit" || actor.isInstanceAdmin ||
      await accessService(db).canUser(companyId, actor.userId, "agents:create");
  }
  async function requireEditor(req: Request) {
    const id = company(req);
    if (!await canEdit(req, id)) throw forbidden("需要管理团队的权限。");
    return id;
  }
  router.get(base, async (req, res) => {
    const id = company(req);
    res.json({ teams: await teams.list(id), canEdit: await canEdit(req, id) });
  });
  router.post(base, async (req, res) => {
    const id = await requireEditor(req);
    res.status(201).json(await teams.save(id, getActorInfo(req).actorId, projectTeamSchema.parse(req.body)));
  });
  router.patch(base + "/:teamId", async (req, res) => {
    const id = await requireEditor(req);
    const input = updateProjectTeamSchema.parse(req.body);
    res.json(await teams.save(id, getActorInfo(req).actorId, input.team, {
      id: uuid.parse(req.params.teamId), revision: input.revision,
    }));
  });
  router.delete(base + "/:teamId", async (req, res) => {
    const id = await requireEditor(req);
    await teams.remove(id, uuid.parse(req.params.teamId), getActorInfo(req).actorId);
    res.json({ ok: true });
  });

  const workPath = "/companies/:companyId/projects/:projectId/team-work";
  const access = accessService(db);
  const issueStore = issueService(db);

  async function projectScope(req: Request): Promise<ReviewScope> {
    const companyId = company(req);
    const projectId = uuid.parse(req.params.projectId);
    const allowed = await access.decide({actor:req.actor,action:"project:read",resource:{type:"project",companyId,projectId}});
    if (!allowed.allowed) throw notFound("项目不存在。");
    return {companyId,projectId,ownerUserId:getActorInfo(req).actorId};
  }

  function requirePerson(req: Request) {
    if (req.actor.type !== "board" || !req.actor.userId ||
        !["session","local_implicit","cloud_tenant"].includes(req.actor.source ?? "")) {
      throw forbidden("请由发起人本人登录后提交创意或验收。");
    }
  }

  async function activeProject(conn:Db,scope:ReviewScope) {
    const [project] = await conn.select({teamId:projects.teamId,archivedAt:projects.archivedAt,pausedAt:projects.pausedAt})
      .from(projects).where(and(eq(projects.companyId,scope.companyId),eq(projects.id,scope.projectId))).for("share");
    if (!project) throw notFound("项目不存在。");
    if (project.archivedAt || project.pausedAt) throw conflict("项目已暂停或归档。");
    return project;
  }

  // All phases use the same assignment grants, activity receipts and post-commit
  // wakeups. Nothing from the next phase is assigned while a verdict is pending.
  function dispatch(req: Request, scope: ReviewScope) {
    const {companyId,projectId,ownerUserId} = scope;
    const events: ActivityPublication[] = [];
    const launchWarnings: string[] = [];
    const ready: { id: string; identifier: string | null; assigneeAgentId: string; status: string; title: string }[] = [];
    async function create(conn: Db, team: ProjectTeamDraft & {id:string;revision:number}, input: StartTeamWork,
      round?:TeamPhaseRound, history:TeamPhaseRound[] = []) {
      const names = await validateTeamRoster(conn, companyId, team, true);
      const phase = round && phasePlan(team,input.title,input.brief,round,history);
      const work = describeTeamWork(phase ? {...team,steps:phase.steps} : team, names,
        phase ? {...input,brief:phase.brief,title:phase.title,
          mode:((phase.phase.index > 0) || (round?.startStep ?? 0) > 0) ? "ordered" : input.mode} : input,
        !!phase, round?.startStep ?? 0);
      if (round && phase) {
        const count = phase.steps.length - phase.steps.findLastIndex(step=>!step.parallel);
        if (count > 1) round.deliveryCount = count;
      }
      for (const assigneeAgentId of new Set(work.flatMap(w => w.executionState?.teamReview
        ? [w.agentId,w.executionState.teamReview.reviewerAgentId,
            ...(w.executionState.teamReview.alternateTargets?.map(t => t.agentId) ?? [])]
        : [w.agentId]))) {
        const assignmentScope = { projectId, assigneeAgentId };
        const decision = await access.decide({ actor: req.actor, action: "tasks:assign",
          resource: { type: "issue", companyId, ...assignmentScope }, scope:assignmentScope });
        if (!decision.allowed) throw forbidden(decision.explanation);
      }
      const needsIsolatedWorkspace = work.some(w => w.workspaceMode === "isolated");
      let canUseIsolatedWorkspace = false;
      if (needsIsolatedWorkspace) {
        const experimental = await instanceSettingsService(conn).getExperimental();
        const [ws] = await conn.select({ id: projectWorkspaces.id }).from(projectWorkspaces)
          .where(and(eq(projectWorkspaces.companyId, companyId), eq(projectWorkspaces.projectId, projectId)))
          .limit(1);
        if (!experimental.enableIsolatedWorkspaces) {
          launchWarnings.push("部分步骤配置了独立工作区（Worktree），但当前实例尚未开启实验性「独立工作区」功能，已回退为默认工作区运行。");
        } else if (!ws) {
          launchWarnings.push("部分步骤配置了独立工作区（Worktree），但当前项目尚未绑定代码仓库工作区，已回退为默认工作区运行。");
        } else {
          canUseIsolatedWorkspace = true;
        }
      }
      const result: TeamWorkResult["tasks"] = [];
      for (const [i, item] of work.entries()) {
        const blockers = item.needs.map(index => result[index].id);
        let replay = false;
        const executionWorkspaceSettings = item.workspaceMode === "isolated" && canUseIsolatedWorkspace
          ? { mode: "isolated_workspace" as const }
          : item.workspaceMode === "shared"
            ? { mode: "shared_workspace" as const }
            : undefined;
        const issue = await issueStore.create(companyId, {
          title: item.title, description: item.description, projectId, scope: "board",
          executionPolicy:item.executionPolicy,
          executionState: item.executionState as unknown as Record<string, unknown> | undefined,
          ...(executionWorkspaceSettings ? { executionWorkspaceSettings } : {}),
          assigneeAgentId: item.agentId, status: blockers.length ? "blocked" : "todo", blockedByIssueIds: blockers,
          createdByUserId: ownerUserId, actorResponsibleUserId: ownerUserId,
          workspaceSelectionActor: req.actor, allowDuplicate: true,
          idempotencyKey: `team-work:${ownerUserId}:${projectId}:${round?.id ?? input.requestId}:${i}`,
          onDeduplicated: () => { replay = true; },
        }, conn);
        result.push({ id: issue.id, identifier: issue.identifier });
        if (replay) continue;
        events.push((await persistActivity(conn, {
          companyId, actorType: "user", actorId: ownerUserId, action: "issue.created",
          entityType: "issue", entityId: issue.id, issueId: issue.id,
          details: { projectId, teamId: team.id, teamRevision: team.revision, mode: input.mode, step: i,
            ...(round ? {phase:round.phase,round:round.number,roundId:round.id} : {}),
            ...(item.executionState?.teamReview ? {reviewerAgentId:item.executionState.teamReview.reviewerAgentId,
              maxReturns:item.executionState.teamReview.maxReturns} : {}),
            requestId: input.requestId, status: issue.status, assigneeAgentId: item.agentId, blockedByIssueIds: blockers },
        })).publication);
        if (!blockers.length) ready.push({ id: issue.id, identifier: issue.identifier, status: issue.status,
          assigneeAgentId: item.agentId, title: issue.title });
      }
      return result;
    }
    async function record(conn:Db, reviewId:string, action:string, details:Record<string,unknown>) {
      events.push((await persistActivity(conn,{
        companyId,actorType:"user",actorId:ownerUserId,action,entityType:"project_team_run",entityId:reviewId,
        details:{projectId,...details},
      })).publication);
    }
    async function finish() {
      // No agent sees a partially built plan. Dependency wakeups handle later steps.
      events.forEach(event => publishActivity(event));
      const warnings: string[] = [...launchWarnings];
      const heartbeat = heartbeatService(db);
      for (const issue of ready) {
        try {
          const gate = await getDefaultCloudTrialInferenceController().holdIssueForWorkGate(db, companyId, issue);
          if (gate.held) {
            warnings.push(`${issue.identifier} 已创建，等待配置模型。`);
            continue;
          }
          await queueIssueAssignmentWakeup({ heartbeat, issue, reason: "issue_assigned", mutation: "create",
            contextSource: "issue.create", requestedByActorType: "user", requestedByActorId: ownerUserId, rethrowOnError: true });
        } catch {
          warnings.push(`${issue.identifier} 已创建，唤醒失败。请打开该任务查看状态并重试。`);
        }
      }
      return warnings;
    }
    return {create,record,finish,get changed(){return events.length>0;}};
  }

  router.post(workPath, async (req,res) => {
    const scope = await projectScope(req);
    const {companyId,projectId,ownerUserId} = scope;
    const input = startTeamWorkSchema.parse(req.body);
    const batch = dispatch(req,scope);
    const result = await db.transaction(async tx => {
      const conn = tx as unknown as Db;
      const project = await activeProject(conn,scope);
      const [team] = await tx.select().from(projectTeams).where(and(eq(projectTeams.companyId,companyId),
        eq(projectTeams.id,input.teamId))).for("share");
      if (!team || project.teamId !== team.id || team.revision !== input.revision) {
        throw conflict("项目或团队分工已改变，请重新确认后再发起。");
      }
      if (!hasTeamPhases(team)) {
        if (input.existingPrototype) throw conflict("请先在团队中设置至少一个阶段验收点。");
        return {tasks:await batch.create(conn,team,input)};
      }
      requirePerson(req);
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"team-review:"+companyId+":"+projectId+":"+input.requestId},0))`);
      const [prior] = await tx.select().from(projectTeamRuns)
        .where(and(ownedRuns(scope),eq(projectTeamRuns.requestId,input.requestId)));
      if (prior) return {tasks:prior.rounds[0].tasks,reviewId:prior.id};
      const firstPhase = teamPhases(team)[0]!;
      const round = openRound(firstPhase,1,{teamRevision:team.revision});
      if (input.existingPrototype) {
        const allowed = await access.decide({actor:req.actor,action:"issue:read",resource:{
          type:"issue",companyId,issueId:input.existingPrototype.taskId,
        }});
        if (!allowed.allowed) throw notFound("原型交付不存在。");
        await adoptPrototype(conn,scope,input,team,round);
      } else {
        round.tasks = await batch.create(conn,team,input,round);
      }
      const {name,purpose,leadAgentId,members,steps,ssotPaths,verificationChecks} = team;
      const [run] = await tx.insert(projectTeamRuns).values({
        companyId,projectId,ownerUserId,requestId:input.requestId,teamId:team.id,teamRevision:team.revision,
        team:{
          name,purpose,leadAgentId,members,steps,
          ...(ssotPaths?.length ? {ssotPaths} : {}),
          ...(verificationChecks?.length ? {verificationChecks} : {}),
        },mode:input.mode,title:input.title,idea:input.brief,rounds:[round],
      }).returning({id:projectTeamRuns.id});
      await batch.record(conn,run.id,input.existingPrototype ? "project_team.prototype_imported" : "project_team.idea_submitted",
        {teamId:team.id,teamRevision:team.revision,roundId:round.id,taskIds:round.tasks.map(t=>t.id)});
      return {tasks:round.tasks,reviewId:run.id};
    });
    const warnings = await batch.finish();
    res.status(batch.changed?201:200).json({...result,warnings} satisfies TeamWorkResult);
  });

  router.get(workPath+"/reviews", async (req,res) => {
    const scope = await projectScope(req);
    requirePerson(req);
    res.json(await listTeamReviews(db,scope));
  });

  router.post(workPath+"/reviews/:reviewId", async (req,res) => {
    const scope = await projectScope(req);
    requirePerson(req);
    const reviewId = uuid.parse(req.params.reviewId);
    const verdict = decideTeamPhaseSchema.parse(req.body);
    const batch = dispatch(req,scope);
    const tasks = await db.transaction(async tx => {
      const conn = tx as unknown as Db;
      await activeProject(conn,scope);
      const match = and(ownedRuns(scope),eq(projectTeamRuns.id,reviewId));
      const [run] = await tx.select().from(projectTeamRuns).where(match).for("update");
      if (!run) throw notFound("没有找到由你发起的这次工作。");
      const [current] = await inspectReviews(conn,scope,[run],true);
      if (current.round.id !== verdict.roundId || current.round.decision) throw conflict("这一轮已处理，请查看最新进度。");
      if (!current.ready) throw conflict("本轮还有未完成的工作或审批，暂不能验收。");
      if (current.evidence !== verdict.evidence) throw conflict("验收材料有变化，请核对最新版本再决定。");
      const decided = {...current.round,decision:verdict.decision,feedback:verdict.feedback,evidence:verdict.evidence,
        files:current.files,decidedAt:new Date().toISOString()};
      const history = [...current.history,decided];
      const accepted = verdict.decision === "approve";
      const priorPhase = resolveRoundPhase(run.team, decided);
      let activeTeam: ProjectTeamDraft = run.team;
      let activeRevision = run.teamRevision;
      let upgradedFromRevision: number | undefined;
      if (verdict.useLatestTeamRevision && !(accepted && priorPhase.isFinal)) {
        const [live] = await tx.select().from(projectTeams)
          .where(and(eq(projectTeams.companyId,scope.companyId),eq(projectTeams.id,run.teamId))).for("share");
        if (!live || !hasTeamPhases(live)) {
          throw conflict("团队已删除或缺少有效的阶段验收安排，无法升级到最新流程。");
        }
        if (live.revision > run.teamRevision) {
          upgradedFromRevision = run.teamRevision;
          activeRevision = live.revision;
          const {name,purpose,leadAgentId,members,steps,ssotPaths,verificationChecks} = live;
          activeTeam = {
            name,purpose,leadAgentId,members,steps,
            ...(ssotPaths?.length ? {ssotPaths} : {}),
            ...(verificationChecks?.length ? {verificationChecks} : {}),
          };
        }
      }
      const activePhases = teamPhases(activeTeam);
      let next: TeamPhaseRound | null = null;
      if (accepted) {
        if (!priorPhase.isFinal) {
          const targetPhase = activePhases[priorPhase.index + 1];
          if (!targetPhase) throw conflict("团队最新流程缺少对应的下一阶段，请核对阶段设置。");
          next = openRound(targetPhase, 1, { teamRevision: activeRevision });
        }
      } else {
        const targetPhase = activePhases[priorPhase.index];
        if (!targetPhase) throw conflict("团队最新流程缺少当前阶段，请核对阶段设置。");
        next = openRound(targetPhase, decided.number + 1, {
          startStep: verdict.restartFromStep,
          teamRevision: activeRevision,
        });
      }
      if (next) {
        next.tasks = await batch.create(conn,{...activeTeam,id:run.teamId,revision:activeRevision},{
          title:run.title,brief:run.idea,mode:run.mode,teamId:run.teamId,revision:activeRevision,requestId:run.requestId,
        },next,history);
        history.push(next);
      }
      await tx.update(projectTeamRuns).set({
        ...(upgradedFromRevision ? {team:activeTeam,teamRevision:activeRevision} : {}),
        rounds:history,updatedAt:new Date(),
      }).where(match);
      await batch.record(conn,run.id,accepted?"project_team.phase_approved":"project_team.phase_returned",{
        phase:decided.phase,phaseIndex:priorPhase.index,phaseLabel:priorPhase.label,number:decided.number,
        roundId:decided.id,evidence:decided.evidence,
        nextRoundId:next?.id,...(next?.startStep ? {startStep:next.startStep} : {}),
        ...(upgradedFromRevision ? {upgradedFromRevision,teamRevision:activeRevision} : {}),
        taskIds:next?.tasks.map(t=>t.id),
      });
      return next?.tasks ?? [];
    });
    const warnings = await batch.finish();
    res.status(tasks.length?201:200).json({tasks,reviewId,warnings} satisfies TeamWorkResult);
  });
}
