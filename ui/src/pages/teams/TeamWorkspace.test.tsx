// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent, ProjectTeam, ProjectTeamDraft } from "@paperclipai/shared";
import { projectTeamsApi } from "@/api/projectTeams";
import { TeamWorkspace, firstFocus, type TeamFocus } from "./TeamWorkspace";
import { TeamEditor } from "./TeamEditor";
import { emptyTeam, teamDraft, withRoster } from "./team-model";

vi.mock("@/lib/router", async () => import("react-router-dom"));

const agents = ["制作人", "主程", "测试", "试玩"].map((name,i) => ({
  id: "20000000-0000-4000-8000-00000000000" + i, name, title:name, reportsTo:null,
})) as Agent[];
const team: ProjectTeam = {
  ...withRoster({...emptyTeam(),name:"工作室"},agents),
  steps: ["做原型", "检查运行", "独立盲玩", "交付"].map((title,i) => ({
    title, instruction:"执行"+title, agentId:agents[(i+1)%4].id, parallel:i === 2,
  })),
  companyId:"studio",id:"studio-team",revision:3,createdAt:new Date(),updatedAt:new Date(),
};

let host:HTMLDivElement, root:Root, client:QueryClient;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  client = new QueryClient();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Preview() {
  const [focus,setFocus] = useState<TeamFocus>({...firstFocus(team),panel:"overview"});
  return <TeamWorkspace team={team} agents={agents} focus={focus} onFocus={setFocus}/>;
}
function render(element: React.ReactNode) {
  act(() => root.render(<MemoryRouter><QueryClientProvider client={client}>{element}</QueryClientProvider></MemoryRouter>));
}
const card = (id:number|string) => document.querySelector<HTMLButtonElement>(`[data-team-node="${id}"]`)!;
const selected = () => document.querySelector<HTMLButtonElement>('[data-team-node][aria-pressed="true"]');
const button = (name:string, area:ParentNode = document) =>
  Array.from(area.querySelectorAll("button")).find(b => (b.getAttribute("aria-label") || b.textContent)?.includes(name))!;
const click = (el:HTMLButtonElement) => act(() => el.click());
const detail = () => document.querySelector("aside")!;
const editor = (startAt = firstFocus(team)) => <TeamEditor initial={teamDraft(team)} current={team} agents={agents} companyId="studio"
  onSaved={vi.fn()} onClose={vi.fn()} startAt={startAt}/>;

describe("visual team workspace", () => {
  it("places the three human checkpoints between groups and shows the two distinct return paths", async () => {
    const update = vi.spyOn(projectTeamsApi,"update").mockImplementation(async (_company,current,draft)=>({...current,...draft,revision:4}));
    render(editor());
    click(button("团队设置"));
    const selector = detail().querySelector<HTMLSelectElement>('[aria-label="原型验收位置"]')!;
    expect([...selector.options].map(o=>o.value)).toEqual(["-1","0","2"]);
    act(()=>{selector.value="2";selector.dispatchEvent(new Event("change",{bubbles:true}));});
    expect(selected()).toBe(card("prototype"));
    expect(detail().textContent).toContain("做原型");
    expect(detail().textContent).toContain("交付");
    click(card("release"));
    expect(detail().textContent).toContain("退回正式制作");
    expect(button("做原型",detail())).toBeUndefined();
    expect(button("交付",detail())).toBeDefined();
    click(card("idea"));
    expect(detail().textContent).toContain("提交后");
    click(button("撤销"));
    expect(card("idea")).toBeNull();
    click(button("重做"));
    await act(async()=>button("保存新版本").click());
    expect(update.mock.calls[0][2].steps.map(s=>!!s.endsPrototype)).toEqual([false,false,true,false]);
  });

  it("edits a bounded return path on the diagram, preserves it on undo and requires a different submitter", async () => {
    const update = vi.spyOn(projectTeamsApi,"update").mockImplementation(async (_company,current,draft)=>({...current,...draft,revision:4}));
    render(editor({...firstFocus(team),step:1}));
    click(button("添加条件分支"));
    click(button("保存新版本"));
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("退回");
    expect(update).not.toHaveBeenCalled();
    const receiver = detail().querySelector<HTMLSelectElement>('[aria-label="退回给谁"]')!;
    expect([...receiver.options].some(option=>option.value === agents[2].id)).toBe(false);
    act(()=>{receiver.value=agents[1].id; receiver.dispatchEvent(new Event("change",{bubbles:true}));});
    const limit = detail().querySelector<HTMLSelectElement>('[aria-label="自动退回上限"]')!;
    expect(limit.options.length).toBe(10);
    act(()=>{limit.value="10"; limit.dispatchEvent(new Event("change",{bubbles:true}));});
    const branch = () => button("第 2 步的退回条件");
    expect(branch().textContent).toContain("退给主程");
    expect(branch().textContent).toContain("10 次");
    click(button("移除分支"));
    expect(branch()).toBeUndefined();
    click(button("撤销"));
    click(card(2));
    click(branch());
    expect(detail().querySelector<HTMLSelectElement>('[aria-label="自动退回上限"]')?.value).toBe("10");
    await act(async()=>button("保存新版本").click());
    const draft = update.mock.calls[0][2];
    expect(draft.steps[1].returnRule).toMatchObject({agentId:agents[1].id,maxReturns:10});
    expect(draft.steps[2].parallel).toBe(true);
    expect(draft.steps[2].returnRule).toBeUndefined();
  });
  it("traces both inputs of a handoff, follows an owner to the org chart and returns to their exact task", () => {
    render(<Preview/>);
    const canvas = host.querySelector(".team-map-canvas");
    expect(detail().textContent).toContain("1 处");
    click(card(3));
    expect(button("检查运行",detail())).toBeTruthy();
    click(button("独立盲玩",detail()));
    expect(host.querySelector(".team-map-canvas")).toBe(canvas);
    expect(selected()).toBe(card(2));
    for (const title of ["做原型","检查运行","交付"]) expect(button(title,detail())).toBeTruthy();
    click(button("查看分工",detail()));
    expect(selected()).toBe(card(agents[3].id));
    expect(detail().querySelector("input, textarea, select")).toBeNull();
    click(button("独立盲玩",detail()));
    expect(selected()).toBe(card(2));
    expect(detail().textContent).toContain("执行独立盲玩");
  });

  it("keeps the selected card across the chart tabs, undo and redo, and sends the edited grouping to the right revision", async () => {
    const update = vi.spyOn(projectTeamsApi,"update").mockImplementation(async (_company,current,draft) => ({...current,...draft,revision:4}));
    render(editor({...firstFocus(team),step:2,member:agents[3].id}));
    click(button("组织架构"));
    click(card(agents[2].id));
    click(button("工作流程"));
    expect(selected()).toBe(card(1));
    const select = detail().querySelector<HTMLSelectElement>('[aria-label="移动到其他位置"]')!;
    act(() => { select.value = "2/after"; select.dispatchEvent(new Event("change",{bubbles:true})); });
    expect(selected()?.textContent).toContain("检查运行");
    expect(card(1).parentElement?.parentElement?.childElementCount).toBe(1);
    click(button("撤销"));
    expect(card(1).parentElement?.parentElement?.childElementCount).toBe(2);
    click(button("重做"));
    await act(async () => button("保存新版本").click());
    expect(update).toHaveBeenCalledTimes(1);
    const [company, current, draft] = update.mock.calls[0];
    expect([company,current.revision]).toEqual(["studio",3]);
    expect(draft.steps.map(s => s.title)).toEqual(["做原型","独立盲玩","检查运行","交付"]);
    expect(draft.steps.some(s => s.parallel)).toBe(false);
    expect(team.steps[2].parallel).toBe(true);
  });

  it("retains orphaned work and navigates to it before saving, with undo available", () => {
    const update = vi.spyOn(projectTeamsApi,"update");
    render(editor({view:"org",member:agents[1].id,step:0}));
    click(button("移出团队"));
    click(button("保存新版本"));
    expect(selected()?.textContent).toContain("待分配");
    expect(detail().querySelector("textarea")?.value).toBe("执行做原型");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("第 1 步");
    expect(update).not.toHaveBeenCalled();
    click(button("撤销"));
    expect(selected()).toBe(card(agents[1].id));
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it("allows search beyond the first page of the company directory without rendering all candidates", () => {
    let reads = 0;
    const directory = Array.from({length:1200},(_,i) => ({
      ...agents[0],id:"a"+i,get name() {
        if (++reads > 5000) throw new Error("Repeated scans of the company directory");
        return "Person-"+i;
      },
    }));
    const focus:TeamFocus = {view:"org",member:"",step:0,panel:"add"};
    const add = vi.fn<(draft: ProjectTeamDraft, next: TeamFocus) => void>();
    render(<TeamWorkspace team={emptyTeam()} agents={directory} onChange={add} focus={focus} onFocus={vi.fn()}/>);
    expect(detail().querySelectorAll('button[aria-label^="加入"]')).toHaveLength(50);
    const input = detail().querySelector("input")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(input,"Person-1199");
      input.dispatchEvent(new Event("input",{bubbles:true}));
    });
    click(button("加入 Person-1199"));
    expect(add.mock.calls[0][0].leadAgentId).toBe("a1199");
  });

  it("edits multi-target return routing, milestone gate labels, and SSOT paths", async () => {
    const update = vi.spyOn(projectTeamsApi, "update").mockImplementation(async (_company, current, draft) => ({ ...current, ...draft, revision: 4 }));
    render(editor({ ...firstFocus(team), step: 0 }));

    // Set a custom milestone gateLabel on step 0 ("做原型").
    const gateInput = detail().querySelector<HTMLInputElement>('input[placeholder*="概念立项"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(gateInput, "概念立项");
      gateInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(card("milestone-0")).not.toBeNull();

    // Add a return rule with an alternate route on step 1 ("检查运行", reviewer = agents[2]).
    click(card(1));
    click(button("添加条件分支"));
    const receiver = detail().querySelector<HTMLSelectElement>('[aria-label="退回给谁"]')!;
    act(() => { receiver.value = agents[1].id; receiver.dispatchEvent(new Event("change", { bubbles: true })); });
    click(button("添加分流"));
    const altCond = detail().querySelector<HTMLInputElement>('input[placeholder*="策划规则矛盾"]')!;
    const altTarget = detail().querySelector<HTMLSelectElement>('[aria-label="分流 1 退给谁"]')!;
    const altAction = Array.from(detail().querySelectorAll<HTMLTextAreaElement>("textarea")).at(-1)!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(altCond, "玩法体验问题");
      altCond.dispatchEvent(new Event("input", { bubbles: true }));
      altTarget.value = agents[0].id;
      altTarget.dispatchEvent(new Event("change", { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(altAction, "调整玩法规则后复测");
      altAction.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(button("第 2 步的退回条件").textContent).toContain("等 2 路");

    // Set SSOT paths in Team Settings.
    click(button("团队设置"));
    const ssotArea = detail().querySelector<HTMLTextAreaElement>('[aria-label="单一真相源文档"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(ssotArea, "docs/GDD.md\ndocs/ARCHITECTURE.md");
      ssotArea.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () => button("保存新版本").click());
    const draft = update.mock.calls[0][2];
    expect(draft.steps[0].gateLabel).toBe("概念立项");
    expect(draft.steps[1].returnRule?.alternateTargets).toEqual([
      { condition: "玩法体验问题", agentId: agents[0].id, action: "调整玩法规则后复测" },
    ]);
    expect(draft.ssotPaths).toEqual(["docs/GDD.md", "docs/ARCHITECTURE.md"]);
  });

  it("configures step isolated worktree mode and team verificationChecks gates", async () => {
    const update = vi.spyOn(projectTeamsApi, "update").mockImplementation(async (_company, current, draft) => ({ ...current, ...draft, revision: 4 }));
    render(editor({ ...firstFocus(team), step: 0 }));

    // Enable isolated Git worktree mode on step 0.
    const wsSelect = detail().querySelector<HTMLSelectElement>('[aria-label="工作区隔离"]')!;
    act(() => {
      wsSelect.value = "isolated";
      wsSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(card(0).textContent).toContain("Worktree");

    // Add and customize a verificationChecks gate in Team Settings.
    click(button("团队设置"));
    click(button("添加门禁"));
    const checkName = detail().querySelector<HTMLInputElement>('[aria-label="门禁 1 名称"]')!;
    const checkCmd = detail().querySelector<HTMLInputElement>('[aria-label="门禁 1 命令"]')!;
    const checkCriteria = detail().querySelector<HTMLInputElement>('[aria-label="门禁 1 标准"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(checkName, "无头构建检查");
      checkName.dispatchEvent(new Event("input", { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(checkCmd, "pnpm build");
      checkCmd.dispatchEvent(new Event("input", { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(checkCriteria, "退出码为 0");
      checkCriteria.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () => button("保存新版本").click());
    const draft = update.mock.calls[0][2];
    expect(draft.steps[0].workspaceMode).toBe("isolated");
    expect(draft.verificationChecks).toEqual([
      { name: "无头构建检查", command: "pnpm build", criteria: "退出码为 0", required: true },
    ]);
  });
});
