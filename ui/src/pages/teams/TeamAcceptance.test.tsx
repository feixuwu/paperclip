// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, TeamPhaseReview } from "@paperclipai/shared";
import { queryKeys } from "@/lib/queryKeys";
import { projectTeamsApi, teamReviewsKey } from "@/api/projectTeams";
import { TeamAcceptance } from "./TeamAcceptance";

vi.mock("@/lib/router", async () => import("react-router-dom"));
vi.mock("@/context/ToastContext",()=>({useToastActions:()=>({pushToast:vi.fn()})}));

const project = {id:"city",companyId:"studio",name:"Test"} as Project;
const key = [...teamReviewsKey(project.companyId,project.id),"owner"];
const initial:TeamPhaseReview = {
  id:"review",title:"Demo",idea:"Try a short match",teamRevision:3,ready:true,missing:false,completed:1,
  history:[],files:[{name:"index.html",id:"html",sha256:"abc"}],evidence:"a".repeat(64),
  round:{id:"v1",number:1,phase:"prototype",tasks:[{id:"demo",identifier:"APP-1"}]},
};
let host:HTMLDivElement, root:Root, client:QueryClient;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  client = new QueryClient({defaultOptions:{queries:{staleTime:Infinity,retry:false}}});
  client.setQueryData(queryKeys.auth.session,{user:{id:"owner"}});
  vi.spyOn(projectTeamsApi,"reviews").mockResolvedValue([]);
  vi.spyOn(projectTeamsApi,"decide").mockResolvedValue({tasks:[],warnings:[]});
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function view(review:TeamPhaseReview){
  client.setQueryData(key,[review]);
  act(()=>root.render(<MemoryRouter><QueryClientProvider client={client}>
    <TeamAcceptance project={project}/>
  </QueryClientProvider></MemoryRouter>));
}
const button = (text:string)=>Array.from(document.querySelectorAll("button")).find(b=>b.textContent===text)!;
const feedback = ()=>document.querySelector<HTMLTextAreaElement>('[aria-label="验收意见"]')!;
function fill(value:string){
  const el = feedback();
  act(()=>{
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(el,value);
    el.dispatchEvent(new Event("input",{bubbles:true}));
  });
}

describe("project human review",()=>{
  it("does not offer a verdict while work is in progress",()=>{
    view({...initial,ready:false,completed:0});
    expect(host.textContent).toContain("原型制作中");
    expect(button("验收原型")).toBeUndefined();
    expect(projectTeamsApi.decide).not.toHaveBeenCalled();
  });

  it("restores the owner's draft for a reopened review without submitting any verdict",()=>{
    view({...initial,round:{...initial.round,feedback:"请放慢节奏"}});
    act(()=>button("验收原型").click());
    expect(feedback().value).toBe("请放慢节奏");
    expect(button("退回重做原型").disabled).toBe(false);
    expect(projectTeamsApi.decide).not.toHaveBeenCalled();
  });

  it("preserves feedback and blocks stale decisions until the owner checks the latest delivery",async()=>{
    view(initial);
    act(()=>button("验收原型").click());
    fill("  ");
    expect(button("退回重做原型").disabled).toBe(true);
    fill("  换一种玩法  ");
    const changed = {...initial,evidence:"b".repeat(64)};
    await act(async()=>{
      client.setQueryData(key,[changed]);
      await new Promise(resolve=>setTimeout(resolve,10));
    });
    expect(feedback().value.trim()).toBe("换一种玩法");
    expect(button("退回重做原型").disabled).toBe(true);
    expect(button("通过，开始正式制作").disabled).toBe(true);
    act(()=>button("已核对新版").click());
    await act(async()=>button("退回重做原型").click());
    expect(projectTeamsApi.decide).toHaveBeenCalledWith("studio","city","review",{
      decision:"return",feedback:"换一种玩法",roundId:"v1",evidence:changed.evidence,
    });
  });

  it("returns a product to production and keeps the accepted prototype visible",async()=>{
    view({...initial,history:[{...initial.round,decision:"approve",feedback:"就按这个做"}],
      round:{...initial.round,id:"build",phase:"production"}});
    expect(host.textContent).toContain("原型 · 第 1 轮 · 通过");
    act(()=>button("发布前验收").click());
    expect(button("退回重做原型")).toBeUndefined();
    expect(button("通过发布前验收").disabled).toBe(false);
    fill("改进移动端体验");
    await act(async()=>button("退回正式制作").click());
    expect(projectTeamsApi.decide).toHaveBeenCalledWith("studio","city","review",{
      decision:"return",feedback:"改进移动端体验",roundId:"build",evidence:initial.evidence,
    });
  });

  it("shows final acceptance without offering to publish or decide again",()=>{
    view({...initial,ready:false,round:{...initial.round,phase:"production",decision:"approve"}});
    expect(host.textContent).toContain("发布前验收已通过，尚未发布");
    expect(button("发布前验收")).toBeUndefined();
    expect(projectTeamsApi.decide).not.toHaveBeenCalled();
  });

  it("supports directed iteration from a chosen non-parallel step on return",async()=>{
    view({
      ...initial,
      phaseSteps:[
        {index:0,title:"研究同类游戏",role:"运营",parallel:false},
        {index:1,title:"设计核心玩法",role:"主策划",parallel:false},
        {index:2,title:"评审体验",role:"评审策划",parallel:true},
        {index:3,title:"制作可试玩原型",role:"主程",parallel:false},
      ],
    });
    act(()=>button("验收原型").click());
    fill("保留玩法，直接优化士兵模型和攻击范围显示");
    act(()=>button("定向迭代（跳过前期步骤）").click());
    const select = document.querySelector<HTMLSelectElement>('[aria-label="定向迭代起始步骤"]')!;
    expect(Array.from(select.options).map(o=>o.value)).toEqual(["1","3"]);
    act(()=>{
      select.value = "3";
      select.dispatchEvent(new Event("change",{bubbles:true}));
    });
    await act(async()=>button("退回定向迭代").click());
    expect(projectTeamsApi.decide).toHaveBeenCalledWith("studio","city","review",{
      decision:"return",feedback:"保留玩法，直接优化士兵模型和攻击范围显示",
      roundId:"v1",evidence:initial.evidence,restartFromStep:3,
    });
  });

  it("renders multi-milestone phases and lets the owner opt in to upgrading to the latest team revision",async()=>{
    view({
      ...initial,
      latestTeamRevision:5,
      canUpgradeTeamRevision:true,
      phases:[
        {index:0,phase:"milestone",label:"概念立项",start:0,end:0,isFinal:false},
        {index:1,phase:"prototype",label:"原型",start:1,end:2,isFinal:false},
        {index:2,phase:"production",label:"正式产品",start:3,end:4,isFinal:true},
      ],
      phaseSteps:[
        {index:0,title:"编写概念文档",role:"策划",parallel:false},
      ],
      round:{id:"m1",number:1,phase:"milestone",phaseIndex:0,phaseLabel:"概念立项",tasks:[{id:"doc",identifier:"APP-1"}]},
    });
    expect(host.textContent).toContain("概念立项验收");
    expect(host.textContent).toContain("原型验收");
    expect(host.textContent).toContain("发布前验收");
    act(()=>button("验收「概念立项」").click());
    const checkbox = document.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(checkbox.checked).toBe(false);
    act(()=>checkbox.click());
    expect(checkbox.checked).toBe(true);
    await act(async()=>button("通过，开始「原型」").click());
    expect(projectTeamsApi.decide).toHaveBeenCalledWith("studio","city","review",{
      decision:"approve",feedback:"",roundId:"m1",evidence:initial.evidence,useLatestTeamRevision:true,
    });
  });

  it("surfaces structured delivery checklist, playtest guide, failed-gate warning, and inline media preview",()=>{
    view({
      ...initial,
      files:[
        {name:"index.html",id:"html",sha256:"abc"},
        {name:"playtest.mp4",id:"vid",sha256:"def"},
      ],
      round:{...initial.round,previewUrl:"http://127.0.0.1:4173/demo"},
      verificationChecks:[
        {name:"无头构建",command:"pnpm build",criteria:"无编译错误",required:true},
        {name:"美术规范",criteria:"面数达标",required:true},
      ],
      deliverySummary:{
        summary:"首版可玩战斗原型已就绪",
        playtestGuide:"方向键移动，空格攻击，体验 3 分钟攻城循环。",
        highlights:["帧率稳定 60fps","支持手柄与键鼠"],
        checkResults:[
          {name:"无头构建",status:"pass",detail:"exit 0",verifiedBy:"server"},
          {name:"美术规范",status:"fail",detail:"Boss 贴图超过 2048px",verifiedBy:"agent"},
        ],
      },
    });
    expect(host.textContent).toContain("首版可玩战斗原型已就绪");
    expect(host.textContent).toContain("方向键移动");
    expect(host.textContent).toContain("无头构建");
    expect(host.textContent).toContain("系统实测通过");
    expect(host.textContent).toContain("Agent 自报未通过");
    const previewLink = host.querySelector<HTMLAnchorElement>('a[href="http://127.0.0.1:4173/demo"]');
    expect(previewLink?.textContent).toContain("打开试玩");
    const mediaLink = host.querySelector<HTMLAnchorElement>('a[href="/api/attachments/vid/content"]');
    expect(mediaLink?.textContent).toContain("查看演示");
    act(()=>button("验收原型").click());
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("未通过的自动化门禁");
  });
});
