import { describe, expect, it } from "vitest";
import { hasTeamPhases, parseTeamDeliverySummary, projectTeamSchema, teamPhases, type Agent } from "@paperclipai/shared";
import { emptyTeam, withRoster, parseDraft, draftPrompt, reordered, recentDesigns, teamDesignTitle, workflowPreview, moveStep, removeStep, setStepGateLabel } from "./team-model";
import { GAME_STUDIO_TEMPLATES, instantiateTeamTemplate, suggestTemplateAssignments } from "./team-templates";
import { projectProgress, progressText } from "./project-progress";
import { stageGroups, placeStep, managerCandidates, setPrototypeEnd } from "./team-model";

const agents = Array.from({ length: 4 }, (_, n) => ({
  name: "Agent " + n, id: "10000000-0000-4000-8000-00000000000" + n,
  companyId: "company", reportsTo: n ? "10000000-0000-4000-8000-00000000000" + (n - 1) : null,
  title: "Role " + n, role:"general", adapterConfig:{ sensitive: "DO_NOT_SEND" },
})) as unknown as Agent[];

function sample() {
  return withRoster({ ...emptyTeam(),name:"Design" }, agents);
}
describe("project team editor", () => {
  it("keeps the human review outside parallel groups and requires a separate production phase", () => {
    const team = sample();
    const [step] = team.steps;
    const steps = [step,{...step,parallel:true},step];
    const check = (index:number) => projectTeamSchema.safeParse({...team,steps:setPrototypeEnd(steps,index)}).success;
    expect(check(0)).toBe(false);
    expect(check(1)).toBe(true);
    expect(check(2)).toBe(false);
    const extended = placeStep(setPrototypeEnd(steps,1),step,0,"parallel").steps;
    expect(extended.map(s=>!!s.endsPrototype)).toEqual([false,false,true,false]);
    expect(projectTeamSchema.safeParse({...team,steps:extended}).success).toBe(true);
  });

  it("keeps a return route attached to its check and requires a different teammate within a hard limit", () => {
    const team = sample();
    const check = { ...team.steps[0], title:"测试", agentId: agents[2].id };
    const rule = {condition:"测试未通过", action:"修复并自测", pass:"通过", agentId:agents[1].id, maxReturns:2};
    const plan = (rulePatch = {}) => ({...team,steps:[team.steps[0],{...check,returnRule:{...rule,...rulePatch}}]});
    expect(projectTeamSchema.safeParse(plan()).success).toBe(true);
    expect(projectTeamSchema.safeParse(plan({maxReturns:10})).success).toBe(true);
    for (const patch of [{agentId:check.agentId}, {agentId:crypto.randomUUID()}, {condition:" "}, {maxReturns:0}, {maxReturns:11}, {maxReturns:1.5}]) {
      expect(projectTeamSchema.safeParse(plan(patch)).success).toBe(false);
    }
    expect(placeStep(plan().steps,1,0,"before").steps[0].returnRule).toEqual(rule);
    const removed = withRoster(plan(),agents.filter(a => a.id !== rule.agentId));
    expect(removed.steps[1].returnRule?.agentId).toBe("");
    expect(removed.steps[1].returnRule?.action).toBe(rule.action);
    expect(projectTeamSchema.safeParse(removed).success).toBe(false);
  });
  it("shows whole stages as the inputs and outputs of a step, including adjacent parallel groups", () => {
    const steps = ["调研", "设计", "成本", "制作", "测试", "试玩", "交付"]
      .map((title, i) => ({ ...sample().steps[0], title, parallel: [1, 2, 5].includes(i) }));
    expect(stageGroups(steps)).toEqual([[0, 1, 2], [3], [4, 5], [6]]);
    const joined = placeStep(steps, 3, 4, "parallel");
    expect(joined.index).toBe(5);
    expect(stageGroups(joined.steps)).toEqual([[0, 1, 2], [3, 4, 5], [6]]);
    expect(workflowPreview(joined.steps)).toBe("并行（调研、设计、成本） → 并行（测试、试玩、制作） → 交付");
    const split = placeStep(joined.steps, 3, 4, "before");
    expect(workflowPreview(split.steps)).toBe("并行（调研、设计、成本） → 测试 → 并行（试玩、制作） → 交付");
    expect(steps[3].parallel).toBe(false);
  });
  it("inserts after a full review stage without stealing peers, and can move delivery to the start", () => {
    const steps = ["开工", "美术", "配乐", "交付"].map((title, i) => ({ ...sample().steps[0], title, parallel: i === 2 }));
    const added = placeStep(steps, { ...steps[0], title: "验收" }, 1, "after");
    expect(added.index).toBe(3);
    expect(workflowPreview(added.steps)).toBe("开工 → 并行（美术、配乐） → 验收 → 交付");
    const first = placeStep(steps, 3, 0, "before");
    expect(first.steps[0]).toMatchObject({title:"交付", parallel:false});
    expect(workflowPreview(placeStep(steps, 1, 2, "after").steps)).toBe("开工 → 配乐 → 美术 → 交付");
    expect(stageGroups([])).toEqual([]);
  });
  it("excludes every descendant when choosing a manager and keeps other branches available", () => {
    const team = sample();
    team.members[3].managerId = agents[0].id;
    expect(managerCandidates(team.members, agents[1].id).map(m => m.agentId)).toEqual([agents[0].id, agents[3].id]);
    expect(managerCandidates(team.members, agents[0].id)).toEqual([]);
  });
  it("only offers my unarchived private design jobs in this company", () => {
    const request = { title: teamDesignTitle + "游戏", status: "done", companyId: "studio", createdByUserId: "me", visibility: "private" } as const;
    expect(recentDesigns([request, { ...request, createdByUserId: "someone" }, { ...request, companyId: "elsewhere" },
      { ...request, visibility: "open" }, { ...request, status: "cancelled" }, { ...request, isArchivedForMe: true },
      { ...request, title: "other" }], "studio", "me")).toEqual([request]);
  });
  it("previews parallel reviews together before the next handoff", () => {
    const step = sample().steps[0];
    const steps = ["提案", "甲", "乙", "决策"].map((title, i) => ({ ...step, title, parallel: i === 2 }));
    expect(workflowPreview(steps)).toEqual("提案 → 并行（甲、乙） → 决策");
    expect(workflowPreview(removeStep(steps, 1))).toEqual("提案 → 乙 → 决策");
    expect(workflowPreview(moveStep(steps, 2, 1))).toEqual("提案 → 并行（乙、甲） → 决策");
    expect(steps[2].parallel).toBe(true);
  });
  it("shows both live reviewers and chooses the latest handoff by completion time", () => {
    const base = { companyId: "c", projectId: "p", title: "策划", status: "in_progress" as const };
    const stats = projectProgress([
      { ...base, id: "a", issueNumber: 3, assigneeAgentId: "flame" },
      { ...base, id: "b", issueNumber: 4, assigneeAgentId: "rock" },
      { ...base, id: "c", issueNumber: 2, assigneeAgentId: "plan", status: "done", completedAt: new Date(8) },
      { ...base, id: "d", issueNumber: 5, assigneeAgentId: "art", status: "done", completedAt: new Date(4) },
    ], "c").get("p");
    expect(progressText(stats, new Map([["flame", "烈火"], ["rock", "玄铁"]]))).toBe("烈火、玄铁正在处理 2 项任务");
    expect(stats?.latest?.id).toBe("c");
  });
  it("summarizes projects in one pass and prioritizes decisions over other live work", () => {
    let reads = 0;
    const tasks = Array.from({length:3000}, (_,i)=>({
      get projectId() {
        if(++reads>12000) throw new Error("Repeated collection scans");
        return "project-"+(i%100);
      },
      id:String(i), issueNumber:i, companyId:"company", title:"Task "+i, status:"done" as const, assigneeAgentId:null,
    }));
    const task = tasks[0];
    const summaries = projectProgress([...tasks, {...task, status:"cancelled"}, {...task,isArchivedForMe:true},
      {...task,companyId:"other"}, {...task,status:"in_progress"}, {...task,status:"in_review",title:"Decision"}], "company");
    expect(summaries.size).toBe(100);
    const first = summaries.get("project-0");
    expect(first).toMatchObject({total:32,done:30,running:1,review:1});
    expect(progressText(first,new Map())).toContain("Decision");
  });
  it("changes team reporting lines without editing company agents or losing work", () => {
    const team = sample();
    expect(projectTeamSchema.safeParse(team).success).toBe(true);
    const changed = withRoster(team,agents,agents[3].id);
    expect(projectTeamSchema.safeParse(changed).success).toBe(true);
    expect(changed.members[3].managerId).toBeNull();
    expect(agents[3].reportsTo).toBe(agents[2].id);
    const fewer = withRoster(team,agents.slice(1));
    expect(fewer.steps[0].agentId).toBe("");
    expect(projectTeamSchema.safeParse(fewer).success).toBe(false);
    expect(team.steps[0].agentId).toBe(agents[0].id);
    expect(reordered([1,2,3], 2, 0)).toEqual([3,1,2]);
  });
  it("rejects circular reporting lines, duplicate agents and invalid first steps", () => {
    const team = sample();
    const bad = structuredClone(team);
    bad.members[1].managerId = agents[3].id;
    expect(projectTeamSchema.safeParse(bad).success).toBe(false);
    expect(projectTeamSchema.safeParse({...team, members:[...team.members,team.members[0]]}).success).toBe(false);
    expect(projectTeamSchema.safeParse({...team,steps:[{...team.steps[0],parallel:true}]}).success).toBe(false);
  });
  it("limits the planner prompt to the directory and never imports permissions or outside agents", () => {
    const team = sample();
    expect(draftPrompt("goal",agents)).not.toContain("DO_NOT_SEND");
    expect(parseDraft("```json\n"+JSON.stringify(team)+"\n```",agents)).toEqual(team);
    expect(()=>parseDraft(JSON.stringify(team),agents.slice(1))).toThrow();
    expect(()=>parseDraft(JSON.stringify({...team,permissions:{admin:true}}),agents)).toThrow();
    expect(()=>parseDraft("no draft",agents)).toThrow();
  });

  it("validates multi-milestone gates, alternate return targets, and SSOT paths", () => {
    const team = sample();
    const [step] = team.steps;
    const steps = [
      { ...step, title: "概念文档", gateLabel: "概念立项" },
      { ...step, title: "并行评审", parallel: true },
      { ...step, title: "正式制作" },
    ];
    // gateLabel cannot sit in the middle of a parallel group.
    expect(projectTeamSchema.safeParse({ ...team, steps }).success).toBe(false);
    const fixed = setStepGateLabel(setStepGateLabel(steps, 0, undefined), 1, "概念立项");
    expect(projectTeamSchema.safeParse({ ...team, steps: fixed }).success).toBe(true);
    expect(hasTeamPhases({ steps: fixed })).toBe(true);
    expect(teamPhases({ steps: fixed }).map(p => [p.phase, p.label, p.start, p.end])).toEqual([
      ["milestone", "概念立项", 0, 1],
      ["production", "正式产品", 2, 2],
    ]);
    // Adding a parallel peer to a gated step moves gateLabel to the new tail of the parallel group.
    const extended = placeStep(fixed, { ...step, title: "补充评审" }, 0, "parallel").steps;
    expect(extended.map(s => s.gateLabel)).toEqual([undefined, undefined, "概念立项", undefined]);
    expect(projectTeamSchema.safeParse({ ...team, steps: extended }).success).toBe(true);

    // SSOT paths reject traversal, absolute paths, and duplicates.
    expect(projectTeamSchema.safeParse({ ...team, ssotPaths: ["docs/GDD.md", "docs/SPEC.md"] }).success).toBe(true);
    expect(projectTeamSchema.safeParse({ ...team, ssotPaths: ["../secret.md"] }).success).toBe(false);
    expect(projectTeamSchema.safeParse({ ...team, ssotPaths: ["/abs/path.md"] }).success).toBe(false);
    expect(projectTeamSchema.safeParse({ ...team, ssotPaths: ["docs/GDD.md", "docs/GDD.md"] }).success).toBe(false);

    // Alternate return targets reject duplicates and reviewer self-routing, and are cleared when a member leaves.
    const routedTeam = {
      ...team,
      steps: [
        step,
        {
          ...step,
          agentId: agents[2].id,
          returnRule: {
            condition: "程序缺陷",
            action: "修复程序缺陷",
            pass: "通过",
            agentId: agents[1].id,
            maxReturns: 3,
            alternateTargets: [{ condition: "策划数值问题", agentId: agents[3].id, action: "修订数值" }],
          },
        },
      ],
    };
    expect(projectTeamSchema.safeParse(routedTeam).success).toBe(true);
    expect(projectTeamSchema.safeParse({
      ...routedTeam,
      steps: [step, { ...routedTeam.steps[1], returnRule: { ...routedTeam.steps[1].returnRule!, alternateTargets: [{ condition: "重复", agentId: agents[1].id, action: "重复" }] } }],
    }).success).toBe(false);
    expect(projectTeamSchema.safeParse({
      ...routedTeam,
      steps: [step, { ...routedTeam.steps[1], returnRule: { ...routedTeam.steps[1].returnRule!, alternateTargets: [{ condition: "自己", agentId: agents[2].id, action: "自己" }] } }],
    }).success).toBe(false);
    const afterLeave = withRoster(routedTeam, agents.filter(a => a.id !== agents[3].id));
    expect(afterLeave.steps[1].returnRule?.alternateTargets?.[0]?.agentId).toBe("");
    expect(projectTeamSchema.safeParse(afterLeave).success).toBe(false);
  });

  it("instantiates all game studio templates into valid drafts and parses structured delivery summaries", () => {
    const studioRoster = [
      "制作人", "主策划", "玩法主程", "UI工程师", "美术TA", "音频设计", "QA测试", "独立试玩员",
    ].map((name, i) => ({
      id: `30000000-0000-4000-8000-00000000000${i}`,
      name,
      title: name,
      role: "general",
    })) as unknown as Agent[];

    for (const template of GAME_STUDIO_TEMPLATES) {
      const assignments = suggestTemplateAssignments(template, studioRoster);
      const draft = instantiateTeamTemplate(template, assignments);
      const parsed = projectTeamSchema.safeParse(draft);
      expect(parsed.success, template.id).toBe(true);
      expect(hasTeamPhases(draft)).toBe(true);
      expect(draft.ssotPaths?.length).toBeGreaterThan(0);
      expect(draft.verificationChecks?.length).toBeGreaterThan(0);
    }

    // With fewer agents than template roles, duplicate role assignments merge cleanly without cycles or reviewer/target collisions.
    const smallRoster = studioRoster.slice(0, 3);
    const prodTemplate = GAME_STUDIO_TEMPLATES.find(t => t.id === "game-production-studio")!;
    const mergedDraft = instantiateTeamTemplate(prodTemplate, suggestTemplateAssignments(prodTemplate, smallRoster));
    expect(mergedDraft.members).toHaveLength(3);
    expect(new Set(mergedDraft.members.map(m => m.agentId)).size).toBe(3);
    expect(projectTeamSchema.safeParse(mergedDraft).success).toBe(true);

    // Removing the last step clears any trailing gateLabel that would otherwise become orphaned.
    const gated = [
      { ...sample().steps[0], title: "概念", gateLabel: "概念立项" },
      { ...sample().steps[0], title: "正式" },
    ];
    expect(removeStep(gated, 1)[0]?.gateLabel).toBeUndefined();

    // Duplicate verificationChecks names are rejected.
    const base = sample();
    expect(projectTeamSchema.safeParse({
      ...base,
      verificationChecks: [
        { name: "构建检查", command: "pnpm build", criteria: "exit 0", required: true },
        { name: "构建检查", criteria: "duplicate", required: false },
      ],
    }).success).toBe(false);

    // Structured team-delivery parser supports raw JSON and fenced markdown, and rejects invalid URLs/empty bodies.
    expect(parseTeamDeliverySummary('```json\n{"previewUrl":"https://demo.example.com","summary":"OK","checkResults":[{"name":"build","status":"pass"}]}\n```')).toMatchObject({
      previewUrl: "https://demo.example.com",
      summary: "OK",
      checkResults: [{ name: "build", status: "pass" }],
    });
    expect(parseTeamDeliverySummary('{"previewUrl":"javascript:alert(1)"}')).toBeNull();
    expect(parseTeamDeliverySummary("{}")).toBeNull();
    expect(parseTeamDeliverySummary("not json")).toBeNull();
  });
});
