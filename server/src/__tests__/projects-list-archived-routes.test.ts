import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import request from "supertest";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as assignment from "../services/issue-assignment-wakeup.js";
import {
  activityLog, agents, companies, companyMemberships, createDb, documents, environments, goals,
  issueDocuments, issueRelations, issues, projectAccessMembers, projectGoals, projects, projectTeams, projectWorkspaces,
} from "@paperclipai/db";
import {
  getEmbeddedPostgresTestSupport,
  startEmbeddedPostgresTestDatabase,
} from "./helpers/embedded-postgres.js";
import { errorHandler } from "../middleware/index.js";
import { projectRoutes } from "../routes/projects.js";
import { applyIssueExecutionPolicyTransition, normalizeIssueExecutionPolicy, parseIssueExecutionState } from "../services/issue-execution-policy.js";
import {
  enforceTeamVerificationGatesOnIssueTransition,
  promoteDependencyReadyTeamReviewIssue,
} from "../services/project-teams.js";

const embeddedPostgresSupport = await getEmbeddedPostgresTestSupport();
const describeEmbeddedPostgres = embeddedPostgresSupport.supported ? describe : describe.skip;

if (!embeddedPostgresSupport.supported) {
  console.warn(
    `Skipping embedded Postgres project list archived tests on this host: ${
      embeddedPostgresSupport.reason ?? "unsupported environment"
    }`,
  );
}

function boardActor(companyId: string): Express.Request["actor"] {
  return {
    type: "board",
    userId: "user-1",
    source: "session",
    isInstanceAdmin: true,
    companyIds: [companyId],
    memberships: [{ companyId, membershipRole: "admin", status: "active" }],
  };
}

function createApp(db: ReturnType<typeof createDb>, actor: Express.Request["actor"]) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.actor = actor;
    next();
  });
  app.use("/api", projectRoutes(db));
  app.use(errorHandler);
  return app;
}

describeEmbeddedPostgres("project list archived route defaults", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-projects-list-archived-");
    db = createDb(tempDb.connectionString);
  }, 120_000);

  afterEach(async () => {
    vi.restoreAllMocks();
    await db.delete(activityLog);
    await db.delete(companyMemberships);
    await db.delete(issues);
    await db.delete(projects);
    await db.delete(projectTeams);
    await db.delete(agents);
    await db.delete(companies);
  });

  afterAll(async () => {
    await tempDb?.cleanup();
  });

  async function seed() {
    const companyId = randomUUID();
    const activeProjectId = randomUUID();
    const archivedProjectId = randomUUID();

    await db.insert(companies).values({
      id: companyId,
      name: "Paperclip",
      issuePrefix: `T${companyId.replace(/-/g, "").slice(0, 6).toUpperCase()}`,
      requireBoardApprovalForNewAgents: false,
    });
    await db.insert(projects).values([
      { id: activeProjectId, companyId, name: "Active Project", status: "in_progress" },
      {
        id: archivedProjectId,
        companyId,
        name: "Archived Project",
        status: "completed",
        archivedAt: new Date(),
      },
    ]);

    return { activeProjectId, archivedProjectId, companyId };
  }

  it("isolates teams, changes future plans only, and dispatches a dependency graph once", async () => {
    const { companyId, activeProjectId } = await seed();
    const other = await seed();
    const app = createApp(db, boardActor(companyId));
    const [lead, writer, outsider] = await db.insert(agents).values([
      { companyId, name: "Lead" }, { companyId, name: "Writer" }, { companyId: other.companyId, name: "Elsewhere" },
    ]).returning();
    const base = `/api/companies/${companyId}`;
    const teamPath = base + "/project-teams";
    const team = {
      name: "Studio", purpose: "Ship a prototype", leadAgentId: lead.id,
      members: [{agentId: lead.id, role: "Lead", responsibility: "Lead work", managerId: null},
        {agentId: writer.id, role: "Writer", responsibility: "Write", managerId: lead.id}],
      steps: [
        { title: "Research", agentId: lead.id, instruction: "Read references", parallel: false },
        { title: "Outline", agentId: writer.id, instruction: "Sketch", parallel: true },
        { title: "Review", agentId: lead.id, instruction: "Review work", parallel: false },
      ],
    };
    await request(app).post(teamPath).send({...team, members:[...team.members,
      {agentId: outsider.id, managerId:lead.id, role:"Guest", responsibility:""}]}).expect(422);
    const { body: saved } = await request(app).post(teamPath).send(team).expect(201);
    await request(app).post(teamPath).send(team).expect(409);
    const foreign = createApp(db, boardActor(other.companyId));
    await request(foreign).patch("/api/projects/" + other.activeProjectId).send({teamId: saved.id}).expect(404);
    await request(app).patch("/api/projects/" + activeProjectId).send({teamId:saved.id}).expect(200);
    const created = await request(app).post(base + "/projects").send({ name: "Second", teamId: saved.id }).expect(201);
    expect(created.body.teamId).toBe(saved.id);
    await request(app).delete(teamPath + "/" + saved.id).expect(409);
    const wake = vi.spyOn(assignment, "queueIssueAssignmentWakeup").mockImplementation(() => undefined);
    const start = base + "/projects/" + activeProjectId + "/team-work";
    const input = {teamId:saved.id, revision:1, requestId:randomUUID(), mode:"ordered", title:"Pilot", brief:"Build demo"};
    const result = await request(app).post(start).send(input).expect(201);
    expect(result.body.tasks).toHaveLength(3);
    const replay = await request(app).post(start).send(input).expect(200);
    expect(replay.body.tasks).toEqual(result.body.tasks);
    expect(wake).toHaveBeenCalledTimes(2);
    const [research, outline, review] = result.body.tasks;
    const blockers = await db.select().from(issueRelations).where(eq(issueRelations.relatedIssueId, review.id));
    expect(blockers.map(b => b.issueId).sort()).toEqual([research.id, outline.id].sort());
    const edited = await request(app).patch(teamPath + "/" + saved.id)
      .send({revision:1,team:{...team,purpose:"Different work"}}).expect(200);
    expect(edited.body.revision).toBe(2);
    await request(app).post(start).send({...input,requestId:randomUUID()}).expect(409);
    const rows = await db.select().from(issues).where(eq(issues.projectId, activeProjectId));
    expect(rows.filter(i => i.status === "blocked")).toHaveLength(1);
    expect(rows.every(i => i.description?.includes("Ship a prototype"))).toBe(true);
  });

  it("freezes parallel review paths, hands back only the failed check and caps repeated disagreements", async () => {
    const {companyId,activeProjectId} = await seed();
    const app = createApp(db,boardActor(companyId));
    const people = await db.insert(agents).values(["制作人","主程","测试","试玩"].map(name=>({companyId,name}))).returning();
    const [producer,engineer,qa,player] = people;
    const team = {name:"Review studio",purpose:"Prototype",leadAgentId:producer.id,
      members:people.map(a=>({agentId:a.id,role:a.name,responsibility:"",managerId:a===producer ? null : producer.id})),
      steps:[
        {agentId:producer.id,title:"开场",instruction:"准备",parallel:false},
        {agentId:qa.id,title:"检查",instruction:"检查版本",parallel:false,
          returnRule:{condition:"测试未通过",action:"修复并自测",pass:"通过",agentId:engineer.id,maxReturns:10}},
        {agentId:player.id,title:"试玩",instruction:"盲玩",parallel:true,
          returnRule:{condition:"有意见",action:"决定是否采纳",pass:"体验合格",agentId:producer.id,maxReturns:1}},
        {agentId:producer.id,title:"交付",instruction:"提供链接",parallel:false},
      ]};
    const base = "/api/companies/"+companyId;
    const {body:saved} = await request(app).post(base+"/project-teams").send(team).expect(201);
    await request(app).patch("/api/projects/"+activeProjectId).send({teamId:saved.id}).expect(200);
    const wake = vi.spyOn(assignment,"queueIssueAssignmentWakeup").mockImplementation(()=>undefined);
    for (const mode of ["ordered","coordinated"]) {
      const start = base+"/projects/"+activeProjectId+"/team-work";
      const input = {teamId:saved.id,revision:1,requestId:randomUUID(),mode,title:"Demo",brief:"Build"};
      const {body} = await request(app).post(start).send(input).expect(201);
      expect((await request(app).post(start).send(input).expect(200)).body.tasks).toEqual(body.tasks);
      expect(body.tasks).toHaveLength(4);
      const [,test,trial,end] = body.tasks;
      const deps = await db.select().from(issueRelations).where(eq(issueRelations.relatedIssueId,end.id));
      expect(deps.map(r=>r.issueId).sort()).toEqual([test.id,trial.id].sort());
      for (const [id,reviewer,target,limit] of [[test.id,qa,engineer,10],[trial.id,player,producer,1]] as const) {
        const [issue] = await db.select().from(issues).where(eq(issues.id,id));
        expect(issue.assigneeAgentId).toBe(target.id);
        expect(issue.status).toBe("blocked");
        const policy = normalizeIssueExecutionPolicy(issue.executionPolicy)!;
        expect(policy.maxReviewRounds).toBe(limit+1);
        let current = {...issue,status:"in_progress"};
        function decide(actor:string,status:string,comment:string) {
          const transition = applyIssueExecutionPolicyTransition({issue:current,policy,actor:{agentId:actor},
            requestedStatus:status,requestedAssigneePatch:{},commentBody:comment});
          current = {...current,status,...transition.patch};
          return transition;
        }
        decide(target.id,"done","提交可测版本");
        expect(current.assigneeAgentId).toBe(reviewer.id);
        expect(current.status).toBe("in_review");
        const initial = current;
        for (let n=1;n<=limit;n++) {
          expect(decide(reviewer.id,"in_progress","发现问题，有证据").decision?.outcome).toBe("changes_requested");
          expect(current.assigneeAgentId).toBe(target.id);
          expect(parseIssueExecutionState(current.executionState)?.changesRequestedCount).toBe(n);
          decide(target.id,"in_review","已修复，或有异议请核实");
          expect(current.assigneeAgentId).toBe(reviewer.id);
          expect(current.status).toBe("in_review");
        }
        const last = current;
        decide(reviewer.id,"in_progress","仍未通过");
        expect(current.assigneeAgentId).toBeNull();
        expect(current.assigneeUserId).toBe("user-1");
        expect(current.status).toBe("in_review");
        expect(()=>decide(target.id,"done","再提交")).toThrow();
        const manual = (status:string) => applyIssueExecutionPolicyTransition({issue:current,policy,actor:{userId:"user-1"},
          allowBoardOverride:true,requestedStatus:status,requestedAssigneePatch:{},commentBody:"人工核对证据"});
        expect(manual("done").decision?.outcome).toBe("approved");
        expect(manual("in_progress").patch).toMatchObject({status:"in_progress",assigneeAgentId:target.id,
          executionState:{status:"changes_requested",changesRequestedCount:0,teamReview:{maxReturns:limit}}});
        current = last;
        expect(decide(reviewer.id,"done","复核通过").decision?.outcome).toBe("approved");
        expect(current.status).toBe("done");
        expect(parseIssueExecutionState(current.executionState)?.teamReview?.reviewerAgentId).toBe(reviewer.id);
        expect(parseIssueExecutionState(current.executionState)?.changesRequestedCount).toBe(limit);
        current = initial;
        expect(()=>applyIssueExecutionPolicyTransition({issue:current,policy:{...policy,maxReviewRounds:50},
          actor:{agentId:reviewer.id},requestedAssigneePatch:{}})).toThrow();
      }
    }
    expect(wake).toHaveBeenCalledTimes(2);
  });

  it("waits for the human and repeats only the rejected phase, preserving the original idea and reviewed plan", async () => {
    const {companyId,activeProjectId:projectId} = await seed();
    const app = createApp(db,boardActor(companyId));
    const [lead, maker] = await db.insert(agents).values([{companyId,name:"Lead"},{companyId,name:"Maker"}]).returning();
    const team = {name:"Human reviews",purpose:"Checkpoints",leadAgentId:lead.id,
      members:[lead,maker].map(a=>({agentId:a.id,role:a.name,responsibility:"",managerId:a===lead?null:lead.id})),
      steps:["Idea discussion","Build demo","Manufacture","Package"].map((title,i)=>({
        title,agentId:i%2?maker.id:lead.id,instruction:"work on "+title,parallel:false,...(i===1?{endsPrototype:true}:{})
      }))};
    const base = "/api/companies/"+companyId;
    const {body:saved} = await request(app).post(base+"/project-teams").send(team).expect(201);
    await request(app).patch("/api/projects/"+projectId).send({teamId:saved.id}).expect(200);
    const wake = vi.spyOn(assignment,"queueIssueAssignmentWakeup").mockImplementation(()=>undefined);
    const root = base+"/projects/"+projectId+"/team-work";
    const input = {teamId:saved.id,revision:1,requestId:randomUUID(),mode:"coordinated",title:"City",brief:"Invent a new strategy mechanic"};
    const {body:first} = await request(app).post(root).send(input).expect(201);
    expect(first.tasks).toHaveLength(2);
    expect((await request(app).post(root).send(input).expect(200)).body.tasks).toEqual(first.tasks);
    const current = async () => (await request(app).get(root+"/reviews").expect(200)).body[0];
    const decide = (review:any,decision:string,feedback:string) => ({
      roundId:review.round.id,decision,feedback,evidence:review.evidence,
    });
    const complete = async (tasks:{id:string}[]) => {
      for(const t of tasks) await db.update(issues).set({status:"done",completedAt:new Date()}).where(eq(issues.id,t.id));
    };
    const open = await current();
    expect(open).toMatchObject({ready:false,idea:input.brief,round:{phase:"prototype",number:1}});
    const route = root+"/reviews/"+open.id;
    await request(app).post(route).send(decide(open,"approve","")).expect(409);
    await complete(first.tasks);
    const ready = await current();
    expect(ready.ready).toBe(true);
    await request(app).post(route).send(decide(ready,"return","  ")).expect(400);
    const denied = createApp(db,{...boardActor(companyId),userId:"other"});
    expect((await request(denied).get(root+"/reviews").expect(200)).body).toHaveLength(0);
    await request(denied).post(route).send(decide(ready,"approve","")).expect(404);
    const agent = createApp(db,{type:"agent",agentId:lead.id,companyId,source:"agent_key"});
    await request(agent).post(route).send(decide(ready,"approve","")).expect(403);
    await request(app).post(route).send(decide(open,"approve","")).expect(409);
    const retry = decide(ready,"return","The core mechanic needs a new idea");
    const {body:redo} = await request(app).post(route).send(retry).expect(201);
    expect(redo.tasks).toHaveLength(2);
    expect(redo.tasks[0].id).not.toBe(first.tasks[0].id);
    expect((await current()).round).toMatchObject({phase:"prototype",number:2});
    const rows = () => db.select().from(issues).where(eq(issues.projectId,projectId));
    expect((await rows()).filter(row=>row.description?.includes(retry.feedback))).toHaveLength(2);
    expect((await rows()).some(row=>row.title.includes("Manufacture"))).toBe(false);
    await request(app).post(route).send(decide(ready,"approve","")).expect(409);
    await request(app).patch(base+"/project-teams/"+saved.id).send({revision:1,team:{...team,purpose:"New purpose"}}).expect(200);
    await complete(redo.tasks);
    const approve = decide(await current(),"approve","Keep this new mechanic");
    const concurrent = await Promise.all([0,1].map(()=>request(app).post(route).send(approve)));
    expect(concurrent.map(r=>r.status).sort()).toEqual([201,409]);
    const product = concurrent.find(r=>r.status===201)!.body;
    expect(product.tasks).toHaveLength(2);
    expect((await current()).round).toMatchObject({phase:"production",number:1});
    expect((await rows()).filter(r=>r.description?.includes("New purpose"))).toHaveLength(0);
    await complete(product.tasks);
    const revise = decide(await current(),"return","Polish the final release");
    const {body:again} = await request(app).post(route).send(revise).expect(201);
    expect((await current()).round).toMatchObject({phase:"production",number:2});
    const all = await rows();
    expect(all).toHaveLength(8);
    expect(all.filter(r=>r.title.includes("Idea discussion"))).toHaveLength(2);
    expect(all.filter(r=>r.title.includes("Manufacture"))).toHaveLength(2);
    expect(all.filter(r=>r.description?.includes(revise.feedback))).toHaveLength(2);
    expect(all.filter(r=>r.status==="done")).toHaveLength(6);
    await complete(again.tasks);
    const accepted = await request(app).post(route).send(decide(await current(),"approve","Ready")).expect(200);
    expect(accepted.body.tasks).toEqual([]);
    expect((await current()).round.decision).toBe("approve");
    expect((await current()).history).toHaveLength(3);
    expect(wake).toHaveBeenCalledTimes(4);
    expect((await rows()).length).toBe(8);
  });

  it("supports directed iteration from a chosen non-parallel step on human return", async () => {
    const {companyId,activeProjectId:projectId} = await seed();
    const app = createApp(db,boardActor(companyId));
    const [lead, maker] = await db.insert(agents).values([{companyId,name:"Lead"},{companyId,name:"Maker"}]).returning();
    const team = {name:"Directed studio",purpose:"Fast iteration",leadAgentId:lead.id,
      members:[lead,maker].map(a=>({agentId:a.id,role:a.name,responsibility:"",managerId:a===lead?null:lead.id})),
      steps:[
        {title:"Market research",agentId:lead.id,instruction:"Research genre",parallel:false},
        {title:"Gameplay polish",agentId:lead.id,instruction:"Refine rules",parallel:false},
        {title:"Parallel check",agentId:maker.id,instruction:"Check edge cases",parallel:true},
        {title:"Build prototype",agentId:maker.id,instruction:"Implement playable build",parallel:false,endsPrototype:true},
        {title:"Production build",agentId:maker.id,instruction:"Ship production build",parallel:false},
      ]};
    const base = "/api/companies/"+companyId;
    const {body:saved} = await request(app).post(base+"/project-teams").send(team).expect(201);
    await request(app).patch("/api/projects/"+projectId).send({teamId:saved.id}).expect(200);
    const wake = vi.spyOn(assignment,"queueIssueAssignmentWakeup").mockImplementation(()=>undefined);
    const root = base+"/projects/"+projectId+"/team-work";
    const input = {teamId:saved.id,revision:1,requestId:randomUUID(),mode:"coordinated",title:"Three Cities",brief:"Short tactics"};
    const {body:first} = await request(app).post(root).send(input).expect(201);
    expect(first.tasks).toHaveLength(4);
    for (const t of first.tasks) await db.update(issues).set({status:"done",completedAt:new Date()}).where(eq(issues.id,t.id));
    const ready = (await request(app).get(root+"/reviews").expect(200)).body[0];
    expect(ready.phaseSteps.map((s:{index:number;parallel:boolean})=>[s.index,s.parallel])).toEqual([[0,false],[1,false],[2,true],[3,false]]);
    const route = root+"/reviews/"+ready.id;
    // Reject restarting from a parallel peer step or passing restartFromStep on approve.
    await request(app).post(route).send({roundId:ready.round.id,evidence:ready.evidence,decision:"return",feedback:"Fix art",restartFromStep:2}).expect(422);
    await request(app).post(route).send({roundId:ready.round.id,evidence:ready.evidence,decision:"approve",feedback:"",restartFromStep:1}).expect(400);
    // Directed return jumping straight to step index 3 ("Build prototype") skips steps 0..2 and starts directly with Maker.
    const {body:directed} = await request(app).post(route).send({
      roundId:ready.round.id,evidence:ready.evidence,decision:"return",
      feedback:"Keep rules, upgrade unit models and attack range rings",restartFromStep:3,
    }).expect(201);
    expect(directed.tasks).toHaveLength(1);
    const [rebuilt] = await db.select().from(issues).where(eq(issues.id,directed.tasks[0].id));
    expect(rebuilt.title).toContain("Build prototype");
    expect(rebuilt.assigneeAgentId).toBe(maker.id);
    expect(rebuilt.description).toContain("定向迭代");
    expect(rebuilt.description).toContain("第 4 步：Build prototype");
    expect(rebuilt.description).toContain("upgrade unit models");
    expect((await request(app).get(root+"/reviews").expect(200)).body[0].round).toMatchObject({phase:"prototype",number:2,startStep:3});
    // A second chained directed iteration still cites the baseline round 1 tasks for retained steps.
    await db.update(issues).set({status:"done",completedAt:new Date()}).where(eq(issues.id,directed.tasks[0].id));
    const ready2 = (await request(app).get(root+"/reviews").expect(200)).body[0];
    const {body:directed2} = await request(app).post(route).send({
      roundId:ready2.round.id,evidence:ready2.evidence,decision:"return",
      feedback:"Tune attack range ring visibility",restartFromStep:3,
    }).expect(201);
    const [rebuilt2] = await db.select().from(issues).where(eq(issues.id,directed2.tasks[0].id));
    expect(rebuilt2.description).toContain("保留的前置基线轮次（第 1 轮");
    expect(rebuilt2.description).toContain(first.tasks[0].identifier!);
    expect(wake).toHaveBeenCalledTimes(3);
  });

  it("supports multi-milestone gates, SSOT brief injection, and opt-in team revision upgrades", async () => {
    const { companyId, activeProjectId: projectId } = await seed();
    const app = createApp(db, boardActor(companyId));
    const [lead, maker] = await db.insert(agents).values([{ companyId, name: "Lead" }, { companyId, name: "Maker" }]).returning();
    const base = "/api/companies/" + companyId;
    const team = {
      name: "Milestone studio",
      purpose: "Ship real game milestones",
      leadAgentId: lead.id,
      ssotPaths: ["docs/GDD.md", "docs/ARCHITECTURE.md"],
      members: [lead, maker].map(a => ({ agentId: a.id, role: a.name, responsibility: "", managerId: a === lead ? null : lead.id })),
      steps: [
        { title: "Pitch & GDD", agentId: lead.id, instruction: "Write concept doc", parallel: false, gateLabel: "概念立项" },
        { title: "Build prototype", agentId: maker.id, instruction: "Build v1 prototype", parallel: false, endsPrototype: true },
        { title: "Ship production", agentId: maker.id, instruction: "Build final game", parallel: false },
      ],
    };
    await request(app).post(base + "/project-teams").send({ ...team, ssotPaths: ["../secret.md"] }).expect(400);
    await request(app).post(base + "/project-teams").send({ ...team, ssotPaths: ["/etc/passwd"] }).expect(400);
    const { body: saved } = await request(app).post(base + "/project-teams").send(team).expect(201);
    expect(saved.ssotPaths).toEqual(["docs/GDD.md", "docs/ARCHITECTURE.md"]);
    await request(app).patch("/api/projects/" + projectId).send({ teamId: saved.id }).expect(200);
    const wake = vi.spyOn(assignment, "queueIssueAssignmentWakeup").mockImplementation(() => undefined);
    const root = base + "/projects/" + projectId + "/team-work";
    const input = { teamId: saved.id, revision: 1, requestId: randomUUID(), mode: "coordinated", title: "Empire", brief: "Turn-based strategy" };
    const { body: first } = await request(app).post(root).send(input).expect(201);
    expect(first.tasks).toHaveLength(1);
    const [conceptTask] = await db.select().from(issues).where(eq(issues.id, first.tasks[0].id));
    expect(conceptTask.description).toContain("单一真相源（SSOT）");
    expect(conceptTask.description).toContain("docs/GDD.md");
    expect(conceptTask.description).toContain(".paperclip-tmp/");

    await db.update(issues).set({ status: "done", completedAt: new Date() }).where(eq(issues.id, first.tasks[0].id));
    const current = async () => (await request(app).get(root + "/reviews").expect(200)).body[0];
    const r0 = await current();
    expect(r0).toMatchObject({
      ready: true,
      teamRevision: 1,
      round: { phase: "milestone", phaseIndex: 0, phaseLabel: "概念立项", number: 1 },
    });
    expect(r0.canUpgradeTeamRevision).toBeFalsy();
    expect(r0.phases.map((p: { label: string }) => p.label)).toEqual(["概念立项", "原型", "正式产品"]);

    // Update the team to revision 2 with updated prototype instructions and SSOT paths.
    await request(app).patch(base + "/project-teams/" + saved.id).send({
      revision: 1,
      team: {
        ...team,
        ssotPaths: ["docs/GDD.md", "docs/BALANCING.md"],
        steps: [
          team.steps[0],
          { ...team.steps[1], instruction: "Build v2 prototype with balance sheet" },
          team.steps[2],
        ],
      },
    }).expect(200);
    const r0BeforeUpgrade = await current();
    expect(r0BeforeUpgrade).toMatchObject({ teamRevision: 1, latestTeamRevision: 2, canUpgradeTeamRevision: true });

    // Reject combining useLatestTeamRevision with restartFromStep.
    const route = root + "/reviews/" + r0BeforeUpgrade.id;
    await request(app).post(route).send({
      roundId: r0BeforeUpgrade.round.id,
      decision: "return",
      feedback: "重做",
      evidence: r0BeforeUpgrade.evidence,
      useLatestTeamRevision: true,
      restartFromStep: 0,
    }).expect(400);

    // Approve phase 0 with opt-in upgrade to revision 2.
    const { body: proto } = await request(app).post(route).send({
      roundId: r0BeforeUpgrade.round.id,
      decision: "approve",
      feedback: "立项通过，进入原型",
      evidence: r0BeforeUpgrade.evidence,
      useLatestTeamRevision: true,
    }).expect(201);
    expect(proto.tasks).toHaveLength(1);
    const [protoTask] = await db.select().from(issues).where(eq(issues.id, proto.tasks[0].id));
    expect(protoTask.description).toContain("Build v2 prototype with balance sheet");
    expect(protoTask.description).toContain("docs/BALANCING.md");
    expect(protoTask.description).toContain("概念立项");

    await db.update(issues).set({ status: "done", completedAt: new Date() }).where(eq(issues.id, proto.tasks[0].id));
    const r1 = await current();
    expect(r1).toMatchObject({
      ready: true,
      teamRevision: 2,
      round: { phase: "prototype", phaseIndex: 1, phaseLabel: "原型", number: 1, teamRevision: 2 },
    });
    expect(r1.canUpgradeTeamRevision).toBeFalsy();

    // Approve phase 1 -> enters production (phaseIndex 2) and carries both prior phases in context.
    const { body: prod } = await request(app).post(route).send({
      roundId: r1.round.id,
      decision: "approve",
      feedback: "原型手感不错，进入量产",
      evidence: r1.evidence,
    }).expect(201);
    expect(prod.tasks).toHaveLength(1);
    const [prodTask] = await db.select().from(issues).where(eq(issues.id, prod.tasks[0].id));
    expect(prodTask.description).toContain("立项通过，进入原型");
    expect(prodTask.description).toContain("原型手感不错，进入量产");

    await db.update(issues).set({ status: "done", completedAt: new Date() }).where(eq(issues.id, prod.tasks[0].id));
    const r2 = await current();
    expect(r2.round).toMatchObject({ phase: "production", phaseIndex: 2, phaseLabel: "正式产品", number: 1 });
    const finalRes = await request(app).post(route).send({
      roundId: r2.round.id,
      decision: "approve",
      feedback: "可以发布",
      evidence: r2.evidence,
    }).expect(200);
    expect(finalRes.body.tasks).toEqual([]);
    expect((await current()).round.decision).toBe("approve");
    expect(wake).toHaveBeenCalledTimes(3);
  });

  it("supports multi-target reviewer return routing while enforcing allowlist and escalation caps", async () => {
    const { companyId, activeProjectId } = await seed();
    const app = createApp(db, boardActor(companyId));
    const people = await db.insert(agents).values(["制作人", "主程", "主策划", "测试"].map(name => ({ companyId, name }))).returning();
    const [producer, engineer, designer, qa] = people;
    const team = {
      name: "Triage studio",
      purpose: "Route QA findings by fault type",
      leadAgentId: producer.id,
      members: people.map(a => ({ agentId: a.id, role: a.name, responsibility: "", managerId: a === producer ? null : producer.id })),
      steps: [
        { agentId: producer.id, title: "启动", instruction: "明确目标", parallel: false },
        {
          agentId: qa.id,
          title: "综合验收测试",
          instruction: "根据缺陷类型分流退回",
          parallel: false,
          returnRule: {
            condition: "代码或运行异常",
            action: "修复程序缺陷并复测",
            pass: "测试通过",
            agentId: engineer.id,
            maxReturns: 2,
            alternateTargets: [
              { condition: "玩法或数值体验问题", agentId: designer.id, action: "修订规则与数值后交回复核" },
            ],
          },
        },
      ],
    };
    const base = "/api/companies/" + companyId;
    const { body: saved } = await request(app).post(base + "/project-teams").send(team).expect(201);
    await request(app).patch("/api/projects/" + activeProjectId).send({ teamId: saved.id }).expect(200);
    vi.spyOn(assignment, "queueIssueAssignmentWakeup").mockImplementation(() => undefined);
    const { body } = await request(app).post(base + "/projects/" + activeProjectId + "/team-work").send({
      teamId: saved.id, revision: 1, requestId: randomUUID(), mode: "ordered", title: "Battle", brief: "Playtest build",
    }).expect(201);
    const [, qaTask] = body.tasks;
    const [issue] = await db.select().from(issues).where(eq(issues.id, qaTask.id));
    expect(issue.description).toContain("支持按问题类型分流");
    expect(issue.description).toContain(designer.id);
    const policy = normalizeIssueExecutionPolicy(issue.executionPolicy)!;
    let current = { ...issue, status: "in_progress" };
    function decide(actor: string, status: string, comment: string, assigneeAgentId?: string) {
      const transition = applyIssueExecutionPolicyTransition({
        issue: current,
        policy,
        actor: { agentId: actor },
        requestedStatus: status,
        requestedAssigneePatch: assigneeAgentId ? { assigneeAgentId } : {},
        commentBody: comment,
      });
      current = { ...current, status, ...transition.patch };
      return transition;
    }

    // Default submitter (engineer) submits to QA.
    decide(engineer.id, "done", "提交试玩版");
    expect(current.status).toBe("in_review");
    expect(current.assigneeAgentId).toBe(qa.id);

    // QA rejects unauthorized target (producer is not in default or alternateTargets).
    expect(() => decide(qa.id, "in_progress", "转给无关成员", producer.id)).toThrow();

    // QA routes return #1 to alternate target (designer) for gameplay balance.
    const r1 = decide(qa.id, "in_progress", "中期经济雪球过快，需要策划调整数值", designer.id);
    expect(r1.decision?.outcome).toBe("changes_requested");
    expect(current.assigneeAgentId).toBe(designer.id);
    expect(parseIssueExecutionState(current.executionState)).toMatchObject({
      changesRequestedCount: 1,
      returnAssignee: { type: "agent", agentId: designer.id },
    });

    // Triangle relay: designer updates GDD and relays within round #1 to engineer to update code (without burning return #2).
    expect(() => decide(designer.id, "in_progress", "   ", engineer.id)).toThrow();
    expect(() => decide(designer.id, "in_progress", "越权转给制作人", producer.id)).toThrow();
    const relay = decide(designer.id, "in_progress", "已更新数值表，请主程同步调整代码常量后再提测", engineer.id);
    expect(relay.workflowControlledAssignment).toBe(true);
    expect(current.status).toBe("in_progress");
    expect(current.assigneeAgentId).toBe(engineer.id);
    expect(parseIssueExecutionState(current.executionState)).toMatchObject({
      changesRequestedCount: 1,
      returnAssignee: { type: "agent", agentId: engineer.id },
    });

    // Engineer resubmits back to QA.
    decide(engineer.id, "in_review", "已按新数值表同步实现代码");
    expect(current.status).toBe("in_review");
    expect(current.assigneeAgentId).toBe(qa.id);

    // QA routes return #2 to default target (engineer) for a crash bug.
    const r2 = decide(qa.id, "in_progress", "切换回合时偶现空指针", engineer.id);
    expect(r2.decision?.outcome).toBe("changes_requested");
    expect(current.assigneeAgentId).toBe(engineer.id);
    expect(parseIssueExecutionState(current.executionState)?.changesRequestedCount).toBe(2);

    // Engineer resubmits; return #3 exceeds maxReturns=2 and must escalate to human even if QA passes an alternate target.
    decide(engineer.id, "in_review", "修复空指针");
    decide(qa.id, "in_progress", "仍存在严重体验分歧", designer.id);
    expect(current.status).toBe("in_review");
    expect(current.assigneeAgentId).toBeNull();
    expect(current.assigneeUserId).toBe("user-1");
  });

  it("injects verificationChecks, handles isolated workspace mode gracefully, and extracts structured team-delivery summaries", async () => {
    const { companyId, activeProjectId: projectId } = await seed();
    const app = createApp(db, boardActor(companyId));
    const [lead, coder] = await db.insert(agents).values([{ companyId, name: "Producer" }, { companyId, name: "Coder" }]).returning();
    const base = "/api/companies/" + companyId;
    const team = {
      name: "Engineering studio",
      purpose: "Automated CI gates and worktree isolation",
      leadAgentId: lead.id,
      verificationChecks: [
        { name: "无头构建", command: "pnpm build", criteria: "退出码 0 且无缺资源", required: true },
        { name: "美术资产规范", criteria: "面数与贴图尺寸达标", required: true },
      ],
      members: [lead, coder].map(a => ({ agentId: a.id, role: a.name, responsibility: "", managerId: a === lead ? null : lead.id })),
      steps: [
        { title: "并行实现玩法", agentId: coder.id, instruction: "在独立分支实现核心玩法", parallel: false, workspaceMode: "isolated", endsPrototype: true },
        { title: "正式版本交付", agentId: lead.id, instruction: "打包发布候选", parallel: false },
      ],
    };
    // Reject duplicate verificationCheck names.
    await request(app).post(base + "/project-teams").send({
      ...team,
      verificationChecks: [team.verificationChecks[0], { ...team.verificationChecks[0] }],
    }).expect(400);

    const { body: saved } = await request(app).post(base + "/project-teams").send(team).expect(201);
    expect(saved.verificationChecks).toHaveLength(2);
    await request(app).patch("/api/projects/" + projectId).send({ teamId: saved.id }).expect(200);
    vi.spyOn(assignment, "queueIssueAssignmentWakeup").mockImplementation(() => undefined);

    // Without a bound project workspace, isolated workspace mode falls back cleanly with a warning.
    const root = base + "/projects/" + projectId + "/team-work";
    const { body: launched } = await request(app).post(root).send({
      teamId: saved.id, revision: 1, requestId: randomUUID(), mode: "ordered", title: "Vertical Slice", brief: "Ship VS",
    }).expect(201);
    expect(launched.warnings.some((w: string) => w.includes("独立工作区"))).toBe(true);
    const [task] = await db.select().from(issues).where(eq(issues.id, launched.tasks[0].id));
    expect(task.description).toContain("自动化构建与验收门禁（红线）");
    expect(task.description).toContain("pnpm build");
    expect(task.description).toContain("Git Worktree");

    // Attach a structured team-delivery document to the delivery task and complete it.
    const deliveryDocBody = JSON.stringify({
      previewUrl: "http://127.0.0.1:4173/demo",
      summary: "完成了垂直切片核心战斗与资源加载。",
      playtestGuide: "点击开始游戏，按 WASD 移动，鼠标左键攻击，体验第一关 Boss 战。",
      highlights: ["战斗帧率稳定 60fps", "新增 3 套骨骼动作与受击音效"],
      checkResults: [
        { name: "无头构建", status: "pass", detail: "pnpm build exit 0 (12.4s)" },
        { name: "美术资产规范", status: "pass", detail: "全部模型 < 8k 三角面" },
      ],
    });
    const [doc] = await db.insert(documents).values({
      companyId, title: "Team Delivery", format: "markdown", latestBody: deliveryDocBody,
    }).returning();
    await db.insert(issueDocuments).values({
      companyId, issueId: task.id, documentId: doc!.id, key: "team-delivery",
    });
    await db.update(issues).set({ status: "done", completedAt: new Date() }).where(eq(issues.id, task.id));

    const [review] = (await request(app).get(root + "/reviews").expect(200)).body;
    expect(review.ready).toBe(true);
    expect(review.round.previewUrl).toBe("http://127.0.0.1:4173/demo");
    expect(review.verificationChecks).toHaveLength(2);
    expect(review.deliverySummary).toMatchObject({
      previewUrl: "http://127.0.0.1:4173/demo",
      summary: "完成了垂直切片核心战斗与资源加载。",
      highlights: ["战斗帧率稳定 60fps", "新增 3 套骨骼动作与受击音效"],
    });
    expect(review.deliverySummary.checkResults).toHaveLength(2);
  });

  it("auto-promotes unblocked review steps straight to QA and enforces server-side command verification gates", async () => {
    const { companyId, activeProjectId: projectId } = await seed();
    const app = createApp(db, boardActor(companyId));
    const [lead, engineer, qa] = await db.insert(agents).values([
      { companyId, name: "Producer" },
      { companyId, name: "Engineer" },
      { companyId, name: "QA" },
    ]).returning();
    const tempWorkspace = await mkdtemp(join(tmpdir(), "paperclip-p0-gate-"));
    try {
      await db.insert(projectWorkspaces).values({
        companyId,
        projectId,
        name: "Primary",
        isPrimary: true,
        cwd: tempWorkspace,
      });
      const gateCmd = `${JSON.stringify(process.execPath)} -e "process.exit(require('node:fs').existsSync('build-ok.txt') ? 0 : 3)"`;
      const base = "/api/companies/" + companyId;
      const team = {
        name: "Hard-gated studio",
        purpose: "Skip courier wakeup and enforce real build exit 0",
        leadAgentId: lead.id,
        verificationChecks: [
          { name: "无头构建", command: gateCmd, criteria: "build-ok.txt 必须存在", required: true },
          { name: "手感主观核对", criteria: "操作响应顺滑", required: false },
        ],
        members: [lead, engineer, qa].map(a => ({
          agentId: a.id,
          role: a.name,
          responsibility: "",
          managerId: a === lead ? null : lead.id,
        })),
        steps: [
          { title: "开发原型", agentId: engineer.id, instruction: "实现原型", parallel: false },
          {
            title: "QA 验收",
            agentId: qa.id,
            instruction: "独立验收",
            parallel: false,
            endsPrototype: true,
            returnRule: {
              condition: "构建或功能异常",
              action: "修复后重提",
              pass: "验证通过",
              agentId: engineer.id,
              maxReturns: 2,
            },
          },
          { title: "正式交付", agentId: lead.id, instruction: "打包", parallel: false },
        ],
      };
      const { body: saved } = await request(app).post(base + "/project-teams").send(team).expect(201);
      await request(app).patch("/api/projects/" + projectId).send({ teamId: saved.id }).expect(200);
      vi.spyOn(assignment, "queueIssueAssignmentWakeup").mockImplementation(() => undefined);
      const root = base + "/projects/" + projectId + "/team-work";
      const { body: launched } = await request(app).post(root).send({
        teamId: saved.id, revision: 1, requestId: randomUUID(), mode: "ordered", title: "Siege", brief: "Fast siege",
      }).expect(201);
      const [buildTaskRef, qaTaskRef] = launched.tasks;

      // While upstream step 1 is still todo, promoteDependencyReadyTeamReviewIssue is a no-op.
      expect(await promoteDependencyReadyTeamReviewIssue(db, {
        companyId,
        dependentIssueId: qaTaskRef.id,
      })).toBeNull();

      // Complete step 1 -> auto-promote step 2 directly from blocked -> in_review assigned to QA (no courier turn!).
      await db.update(issues).set({ status: "done", completedAt: new Date() }).where(eq(issues.id, buildTaskRef.id));
      const promoted = await promoteDependencyReadyTeamReviewIssue(db, {
        companyId,
        dependentIssueId: qaTaskRef.id,
      });
      expect(promoted?.reviewerAgentId).toBe(qa.id);
      const [promotedQa] = await db.select().from(issues).where(eq(issues.id, qaTaskRef.id));
      expect(promotedQa.status).toBe("in_review");
      expect(promotedQa.assigneeAgentId).toBe(qa.id);
      expect(parseIssueExecutionState(promotedQa.executionState)).toMatchObject({
        status: "pending",
        currentParticipant: { type: "agent", agentId: qa.id },
        returnAssignee: { type: "agent", agentId: engineer.id },
      });

      // Even if an agent writes a spoofed team-delivery claiming "无头构建: pass", server gate blocks done while build-ok.txt is missing!
      const [spoofDoc] = await db.insert(documents).values({
        companyId,
        title: "Spoofed Delivery",
        format: "markdown",
        latestBody: JSON.stringify({
          summary: "Agent 自报一切正常",
          checkResults: [
            { name: "无头构建", status: "pass", detail: "假装跑过了" },
            { name: "手感主观核对", status: "pass", detail: "顺滑" },
          ],
        }),
      }).returning();
      await db.insert(issueDocuments).values({
        companyId, issueId: qaTaskRef.id, documentId: spoofDoc!.id, key: "team-delivery",
      });

      await expect(enforceTeamVerificationGatesOnIssueTransition(db, {
        issue: promotedQa,
        nextStatus: "done",
        timeoutMs: 10_000,
      })).rejects.toMatchObject({
        status: 422,
        details: expect.objectContaining({ code: "team_verification_gate_failed", checkName: "无头构建", exitCode: 3 }),
      });

      // Server-recorded failure overrides the spoofed agent "pass" in inspectReviews!
      const [afterFail] = await db.select().from(issues).where(eq(issues.id, qaTaskRef.id));
      expect(parseIssueExecutionState(afterFail.executionState)?.teamVerificationResults?.[0]).toMatchObject({
        name: "无头构建",
        status: "fail",
        verifiedBy: "server",
        exitCode: 3,
      });

      // Fix the workspace artifact -> server gate passes and stamps verifiedBy: "server".
      await writeFile(join(tempWorkspace, "build-ok.txt"), "ok\n", "utf8");
      const verified = await enforceTeamVerificationGatesOnIssueTransition(db, {
        issue: afterFail,
        nextStatus: "done",
        timeoutMs: 10_000,
      });
      expect(verified?.[0]).toMatchObject({ name: "无头构建", status: "pass", verifiedBy: "server", exitCode: 0 });

      const finalState = {
        ...parseIssueExecutionState(afterFail.executionState)!,
        status: "completed" as const,
        teamVerificationResults: verified!,
      };
      await db.update(issues).set({
        status: "done",
        completedAt: new Date(),
        executionState: finalState,
      }).where(eq(issues.id, qaTaskRef.id));

      const [review] = (await request(app).get(root + "/reviews").expect(200)).body;
      expect(review.ready).toBe(true);
      const byName = new Map(review.deliverySummary.checkResults.map((r: { name: string }) => [r.name, r]));
      expect(byName.get("无头构建")).toMatchObject({ status: "pass", verifiedBy: "server", exitCode: 0 });
      expect(byName.get("手感主观核对")).toMatchObject({ status: "pass", verifiedBy: "agent" });
    } finally {
      await rm(tempWorkspace, { recursive: true, force: true });
    }
  });

  it("brings a complete earlier prototype into review without restarting it or treating delivery as approval", async () => {
    const {companyId,activeProjectId:projectId} = await seed();
    const app = createApp(db,boardActor(companyId));
    const [lead] = await db.insert(agents).values({companyId,name:"Lead"}).returning();
    const step = {title:"Design",agentId:lead.id,instruction:"Make something",parallel:false};
    const team = {name:"Existing",purpose:"Demo",leadAgentId:lead.id,
      members:[{agentId:lead.id,role:lead.name,responsibility:"",managerId:null}],
      steps:[step,{...step,title:"Deliver the demo"}]};
    const base = "/api/companies/"+companyId;
    const {body:saved} = await request(app).post(base+"/project-teams").send(team).expect(201);
    await request(app).patch("/api/projects/"+projectId).send({teamId:saved.id}).expect(200);
    const wake = vi.spyOn(assignment,"queueIssueAssignmentWakeup").mockImplementation(()=>undefined);
    const root = base+"/projects/"+projectId+"/team-work";
    const input = {teamId:saved.id,revision:1,requestId:randomUUID(),mode:"ordered",title:"City",brief:"Run a quick match"};
    const {body:old} = await request(app).post(root).send(input).expect(201);
    const revised = {...team,steps:[step,{...team.steps[1],endsPrototype:true},{...step,title:"Produce"}]};
    await request(app).patch(base+"/project-teams/"+saved.id).send({revision:1,team:revised}).expect(200);
    const existingPrototype = {taskId:old.tasks[1].id,previewUrl:"http://127.0.0.1:3219/"};
    const adoption = {...input,revision:2,existingPrototype};
    await request(app).post(root).send(adoption).expect(409);
    await db.update(issues).set({status:"done",completedAt:new Date()}).where(eq(issues.projectId,projectId));
    await request(app).post(root).send({...adoption,requestId:randomUUID()}).expect(404);
    await request(app).post(root).send({...adoption,existingPrototype:{taskId:old.tasks[0].id}}).expect(404);
    const {body:accepted} = await request(app).post(root).send(adoption).expect(201);
    expect(accepted.tasks).toEqual(old.tasks);
    await request(app).post(root).send(adoption).expect(200);
    const {body:reviews} = await request(app).get(root+"/reviews").expect(200);
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({ready:true,completed:2,history:[],round:{phase:"prototype",previewUrl:existingPrototype.previewUrl}});
    expect(reviews[0].round.decision).toBeUndefined();
    expect(wake).toHaveBeenCalledTimes(1);
    expect(await db.select().from(issues).where(eq(issues.projectId,projectId))).toHaveLength(2);
  });

  it("requires an editor and only wakes the lead for coordinated work, retaining the accepted revision", async () => {
    const { companyId, activeProjectId } = await seed();
    const app = createApp(db, boardActor(companyId));
    const reader = createApp(db, {
      type: "board", userId: "viewer", source: "session", isInstanceAdmin: false, companyIds: [companyId],
      memberships: [{ companyId, membershipRole: "member", status: "active" }],
    });
    const [lead, reviewer] = await db.insert(agents).values([
      { companyId, name: "Producer" }, { companyId, name: "Reviewer" },
    ]).returning();
    const team = {
      name: "Studio", purpose: "Test the loop", leadAgentId: lead.id,
      members: [
        { agentId: lead.id, role: "Lead", responsibility: "Prepare plan", managerId: null },
        { agentId: reviewer.id, role: "Review", responsibility: "Verify", managerId: lead.id },
      ],
      steps: [{ title: "Second opinion", agentId: reviewer.id, instruction: "Try the demo", parallel: false }],
    };
    const base = `/api/companies/${companyId}`;
    const teams = base + "/project-teams";
    await request(reader).post(teams).send(team).expect(403);
    const { body: saved } = await request(app).post(teams).send(team).expect(201);
    const view = await request(reader).get(teams).expect(200);
    expect(view.body.canEdit).toBe(false);
    await request(reader).delete(teams + "/" + saved.id).expect(403);
    const project = "/api/projects/" + activeProjectId;
    await request(app).patch(project).send({ teamId: saved.id }).expect(200);
    const wake = vi.spyOn(assignment, "queueIssueAssignmentWakeup").mockImplementation(() => undefined);
    const start = base + "/projects/" + activeProjectId + "/team-work";
    const input = { teamId: saved.id, revision: 1, requestId: randomUUID(), mode: "coordinated", title: "Pilot", brief: "Validate" };
    await db.update(agents).set({ status: "paused" }).where(eq(agents.id, reviewer.id));
    await request(app).post(start).send(input).expect(409);
    expect(wake).not.toHaveBeenCalled();
    await db.update(agents).set({ status: "idle" }).where(eq(agents.id, reviewer.id));
    const { body } = await request(app).post(start).send(input).expect(201);
    expect(body.tasks).toHaveLength(1);
    expect(wake).toHaveBeenCalledOnce();
    const [task] = await db.select().from(issues).where(eq(issues.projectId, activeProjectId));
    expect(task.assigneeAgentId).toBe(lead.id);
    expect(task.description).toContain("Try the demo");
    await request(app).patch(project).send({ teamId: null }).expect(200);
    await request(app).delete(teams + "/" + saved.id).expect(200);
    const [unchanged] = await db.select().from(issues).where(eq(issues.id, task.id));
    expect(unchanged.description).toBe(task.description);
    const events = await db.select().from(activityLog).where(eq(activityLog.entityId, saved.id));
    expect(events.map(row => row.action).sort()).toEqual(["project_team.created", "project_team.deleted"]);
  });

  it("omits archived projects by default", async () => {
    const { activeProjectId, archivedProjectId, companyId } = await seed();
    const app = createApp(db, boardActor(companyId));

    const res = await request(app).get(`/api/companies/${companyId}/projects`);

    expect(res.status).toBe(200);
    expect(res.body.map((project: { id: string }) => project.id)).toEqual([activeProjectId]);
    expect(res.body.map((project: { id: string }) => project.id)).not.toContain(archivedProjectId);
  });

  it("includes archived projects when includeArchived is true", async () => {
    const { activeProjectId, archivedProjectId, companyId } = await seed();
    const app = createApp(db, boardActor(companyId));

    const res = await request(app).get(`/api/companies/${companyId}/projects?includeArchived=true`);

    expect(res.status).toBe(200);
    expect(res.body.map((project: { id: string }) => project.id).sort()).toEqual([activeProjectId, archivedProjectId].sort());
  });

  it("omits the database-only legacy environment from the DELETE response", async () => {
    const { activeProjectId, companyId } = await seed();
    await db.insert(companyMemberships).values({ companyId, principalType: "user", principalId: "user-1",
      status: "active", membershipRole: "operator" });
    const [environment] = await db.insert(environments).values({ name: randomUUID(), driver: "ssh" }).returning();
    await db.update(projects).set({ legacyEnvironmentId: environment.id }).where(eq(projects.id, activeProjectId));
    const app = createApp(db, boardActor(companyId));
    const res = await request(app).delete(`/api/projects/${activeProjectId}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(activeProjectId);
    expect(res.body).not.toHaveProperty("legacyEnvironmentId");
    expect(res.body).not.toHaveProperty("environmentId");
  });
});

describeEmbeddedPostgres("private project route visibility", { concurrent: false }, () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  const previousPrivacyMode = process.env.PAPERCLIP_ISSUE_PRIVACY_MODE;

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-private-project-routes-");
    db = createDb(tempDb.connectionString);
    process.env.PAPERCLIP_ISSUE_PRIVACY_MODE = "enforce";
  }, 20_000);

  afterEach(async () => {
    await db.delete(issues);
    await db.delete(projectWorkspaces);
    await db.delete(projectGoals);
    await db.delete(goals);
    await db.delete(companyMemberships);
    await db.delete(projects);
    await db.delete(companies);
  });

  afterAll(async () => {
    if (previousPrivacyMode === undefined) delete process.env.PAPERCLIP_ISSUE_PRIVACY_MODE;
    else process.env.PAPERCLIP_ISSUE_PRIVACY_MODE = previousPrivacyMode;
    await tempDb?.cleanup();
  });

  it("omits private projects from non-member lists and returns 404 on direct fetch", async () => {
    const companyId = randomUUID();
    const privateProjectId = randomUUID();
    const memberUserId = "project-member";
    await db.insert(companies).values({
      id: companyId,
      name: "Private projects",
      issuePrefix: `P${companyId.replace(/-/g, "").slice(0, 6).toUpperCase()}`,
    });
    await db.insert(projects).values([
      { companyId, name: "Open project", visibility: "open" },
      { id: privateProjectId, companyId, name: "Secret project", visibility: "private" },
    ]);
    await db.insert(companyMemberships).values([memberUserId, "project-outsider"].map((principalId) => ({
      companyId,
      principalType: "user" as const,
      principalId,
      status: "active",
      membershipRole: "admin",
    })));
    await db.insert(projectAccessMembers).values({
      companyId,
      projectId: privateProjectId,
      subjectType: "user",
      subjectId: memberUserId,
    });
    const actorFor = (userId: string): Express.Request["actor"] => ({
      type: "board",
      userId,
      source: "session",
      isInstanceAdmin: false,
      companyIds: [companyId],
      memberships: [{ companyId, membershipRole: "admin", status: "active" }],
    });

    const outsiderApp = createApp(db, actorFor("project-outsider"));
    const outsiderList = await request(outsiderApp).get(`/api/companies/${companyId}/projects`);
    expect(outsiderList.status).toBe(200);
    expect(outsiderList.body.map((project: { id: string }) => project.id)).not.toContain(privateProjectId);
    await request(outsiderApp).get(`/api/projects/${privateProjectId}`).expect(404);

    const memberApp = createApp(db, actorFor(memberUserId));
    const memberList = await request(memberApp).get(`/api/companies/${companyId}/projects`);
    expect(memberList.body.map((project: { id: string }) => project.id)).toContain(privateProjectId);
    await request(memberApp).get(`/api/projects/${privateProjectId}`).expect(200);
  });

  it("batches project read authorization and hydrates goals, workspaces, and task counts across open, private, and archived projects", async () => {
    const companyId = randomUUID();
    const openProjectId = randomUUID();
    const allowedPrivateId = randomUUID();
    const deniedPrivateId = randomUUID();
    const archivedOpenId = randomUUID();
    const memberUserId = "batch-member";

    await db.insert(companies).values({
      id: companyId,
      name: "Batch projects",
      issuePrefix: `B${companyId.replace(/-/g, "").slice(0, 6).toUpperCase()}`,
    });
    const [goal] = await db.insert(goals).values({
      companyId,
      title: "Ship faster",
      status: "active",
    }).returning();
    await db.insert(projects).values([
      { id: openProjectId, companyId, name: "Open Alpha", visibility: "open", status: "in_progress" },
      { id: allowedPrivateId, companyId, name: "Private Allowed", visibility: "private", status: "in_progress" },
      { id: deniedPrivateId, companyId, name: "Private Denied", visibility: "private", status: "in_progress" },
      { id: archivedOpenId, companyId, name: "Archived Open", visibility: "open", status: "completed", archivedAt: new Date() },
    ]);
    await db.insert(projectGoals).values({ companyId, projectId: allowedPrivateId, goalId: goal!.id });
    await db.insert(projectWorkspaces).values({
      companyId,
      projectId: allowedPrivateId,
      name: "Primary",
      isPrimary: true,
      cwd: "/tmp/private-allowed",
    });
    await db.insert(issues).values([
      { companyId, projectId: openProjectId, title: "Task 1", status: "todo" },
      { companyId, projectId: allowedPrivateId, title: "Task 2", status: "in_progress" },
      { companyId, projectId: allowedPrivateId, title: "Task 3", status: "done" },
    ]);
    await db.insert(companyMemberships).values({
      companyId,
      principalType: "user",
      principalId: memberUserId,
      status: "active",
      membershipRole: "admin",
    });
    await db.insert(projectAccessMembers).values({
      companyId,
      projectId: allowedPrivateId,
      subjectType: "user",
      subjectId: memberUserId,
    });

    const app = createApp(db, {
      type: "board",
      userId: memberUserId,
      source: "session",
      isInstanceAdmin: false,
      companyIds: [companyId],
      memberships: [{ companyId, membershipRole: "admin", status: "active" }],
    });

    const res = await request(app).get(`/api/companies/${companyId}/projects?includeArchived=true`);
    expect(res.status).toBe(200);
    const byId = new Map<string, { id: string; goalIds: string[]; workspaces: unknown[]; taskCount: number }>(
      res.body.map((project: { id: string; goalIds: string[]; workspaces: unknown[]; taskCount: number }) => [project.id, project]),
    );
    expect([...byId.keys()].sort()).toEqual([openProjectId, allowedPrivateId, archivedOpenId].sort());
    expect(byId.has(deniedPrivateId)).toBe(false);
    expect(byId.get(openProjectId)?.taskCount).toBe(1);
    expect(byId.get(allowedPrivateId)?.taskCount).toBe(2);
    expect(byId.get(allowedPrivateId)?.goalIds).toEqual([goal!.id]);
    expect(byId.get(allowedPrivateId)?.workspaces).toHaveLength(1);
    expect(byId.get(archivedOpenId)?.taskCount).toBe(0);
  });
});
