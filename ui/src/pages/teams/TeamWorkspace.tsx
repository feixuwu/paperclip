import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowDown, ArrowRight, ArrowUp, Check, ChevronRight, Crown, GitFork, Info,
  Network, Pencil, Plus, Settings2, Trash2, Undo2, UserPlus, Users, Workflow,
} from "lucide-react";
import {
  hasTeamPhases, MAX_TEAM_VERIFICATION_CHECKS, prototypeEnd, shouldStepRunVerification, teamPhases,
  type Agent, type ProjectTeamDraft, type TeamStepWorkspaceMode, type TeamVerificationCheck,
} from "@paperclipai/shared";
import { AgentAvatar } from "@/components/AgentAvatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Link } from "@/lib/router";
import { MemberGraph, StepGraph, TeamDiagram } from "./TeamGraph";
import { TeamReturnPanel } from "./TeamReturnPanel";
import {
  managerCandidates, moveStep, placeStep, removeStep, setPrototypeEnd, setStepGateLabel, stageGroups, withRoster,
  type HumanGate, type Placement, type TeamMember, type TeamStep,
} from "./team-model";

export type TeamFocus = {
  view: "flow" | "org";
  step: number;
  member: string;
  panel?: "settings" | "add" | "overview" | "branch" | HumanGate;
};

export function firstFocus(team: ProjectTeamDraft): TeamFocus {
  return {view:team.members.length ? "flow" : "org", step:0, member:team.leadAgentId,
    panel:team.members.length ? undefined : "settings"};
}

type Update = (draft: ProjectTeamDraft, focus: TeamFocus, field?: string) => void;
interface Props {
  team: ProjectTeamDraft;
  agents: Agent[];
  focus: TeamFocus;
  onFocus: (focus: TeamFocus) => void;
  onChange?: Update;
  onEdit?: () => void;
}
type Roster = ReadonlyMap<string, Agent>;

function agentName(roster: Roster, id: string) {
  return roster.get(id)?.name ?? "成员不可用";
}

function memberLabel(roster: Roster, member: TeamMember) {
  const name = agentName(roster,member.agentId);
  return member.role && member.role !== name ? member.role + " · " + name : name;
}

function StepLinks({ title, indexes, team, onStep, icon }: {
  title: string; indexes?: number[]; team: ProjectTeamDraft; onStep: (i: number) => void; icon: ReactNode;
}) {
  if (!indexes?.length) return null;
  return <section className="flex flex-col gap-1">
    <h4 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">{icon}{title}</h4>
    {indexes.map(i => {
      const step = team.steps[i];
      const owner = team.members.find(m => m.agentId === step.agentId);
      return <button key={i} type="button" onClick={() => onStep(i)}
        className="flex items-center gap-2 rounded-md py-1.5 text-left text-sm hover:bg-accent focus-visible:outline-ring">
        <span className="flex size-6 shrink-0 items-center justify-center rounded bg-muted font-mono text-xs">{String(i+1).padStart(2,"0")}</span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 wrap-anywhere">
          <span>{step.title || "还没有填写名称"}</span>
          <span className="text-xs text-muted-foreground">{owner?.role || "待分配"}</span>
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground"/>
      </button>;
    })}
  </section>;
}

function Overview({team, roster, groups, onMember, onStep, onBranch}: {
  team: ProjectTeamDraft; roster: Roster; groups: number[][];
  onMember:(id:string) => void; onStep:(index:number) => void; onBranch:(index:number) => void;
}) {
  const lead = roster.get(team.leadAgentId);
  const roles = new Map(team.members.map(m => [m.agentId, m.role]));
  const parallel = groups.flatMap((group,i) => group.length > 1 ? [{group, next:groups[i+1]}] : []);
  return <>
    <h3 className="text-lg font-semibold">这支团队怎么工作？</h3>
    {team.purpose && <p className="text-sm leading-relaxed wrap-anywhere md:hidden">{team.purpose}</p>}
    <button type="button" className="flex items-center gap-3 rounded-lg bg-muted/60 p-3 text-left hover:bg-accent"
      onClick={() => onMember(team.leadAgentId)}>
      {lead && <AgentAvatar agent={lead} size={40}/>}
      <span className="min-w-0 flex-1 wrap-anywhere">
        <span className="block font-medium">{roles.get(team.leadAgentId)}负责统筹</span>
        <span className="text-xs text-muted-foreground">查看 {team.members.length} 位成员的汇报关系</span>
      </span>
      <ChevronRight className="size-4 shrink-0"/>
    </button>
    <StepLinks team={team} indexes={groups[0]} onStep={onStep} title="项目开始时" icon={<Workflow className="size-4"/>}/>
    {team.steps.some(s=>s.returnRule) && <section className="flex flex-col gap-2 border-t pt-3">
      <h4 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Undo2 className="size-4"/>哪些情况会退回？</h4>
      {team.steps.map((s,i) => s.returnRule && <button type="button" key={i} onClick={()=>onBranch(i)}
        className="flex items-center gap-2 rounded-md py-1 text-left hover:bg-accent">
        <span className="min-w-0 flex-1 leading-relaxed wrap-anywhere">{s.returnRule.condition}，退给{roles.get(s.returnRule.agentId)}
          <span className="block text-xs text-muted-foreground">交回{roles.get(s.agentId)}复核 · 最多退回 {s.returnRule.maxReturns} 次</span>
        </span><ChevronRight className="size-4 shrink-0"/>
      </button>)}
    </section>}
    {!!parallel.length && <section className="flex flex-col gap-2 border-t pt-3">
      <h4 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <GitFork className="size-4"/>有 {parallel.length} 处可以同时做
      </h4>
      {parallel.map(({group,next}) => <div key={group[0]} className="flex flex-col gap-1">
        {group.map(i => <button key={i} type="button" className="flex min-w-0 items-center gap-2 rounded-md py-1 text-left hover:bg-accent"
          onClick={() => onStep(i)}>
          <span className="flex size-6 shrink-0 items-center justify-center rounded bg-muted font-mono text-xs">{String(i+1).padStart(2,"0")}</span>
          <span className="min-w-0 flex-1 wrap-anywhere">{roles.get(team.steps[i].agentId)}</span>
          <ChevronRight className="size-4 shrink-0 text-muted-foreground"/>
        </button>)}
        {next?.map(i => <button key={"next"+i} type="button" onClick={() => onStep(i)}
          className="flex items-start gap-2 text-left text-xs leading-relaxed text-muted-foreground hover:underline">
          <ArrowRight className="size-4 shrink-0"/>
          <span className="wrap-anywhere">交给{roles.get(team.steps[i].agentId)}，{team.steps[i].title}</span>
        </button>)}
      </div>)}
    </section>}
    {!!team.ssotPaths?.length && <section className="flex flex-col gap-1.5 border-t pt-3">
      <h4 className="text-xs font-medium text-muted-foreground">单一真相源（SSOT）</h4>
      <ul className="space-y-1 font-mono text-xs text-muted-foreground">
        {team.ssotPaths.map(path => <li key={path} className="wrap-anywhere">{path}</li>)}
      </ul>
    </section>}
    {!!team.verificationChecks?.length && <section className="flex flex-col gap-1.5 border-t pt-3">
      <h4 className="text-xs font-medium text-muted-foreground">自动化构建与验收门禁 · {team.verificationChecks.length} 项</h4>
      <ul className="space-y-1.5 text-xs text-muted-foreground">
        {team.verificationChecks.map(check => (
          <li key={check.name} className="rounded-md bg-muted/50 p-2 wrap-anywhere">
            <span className="font-medium text-foreground">[{check.required === false ? "建议" : "必过"}] {check.name}</span>
            {check.command && <code className="ml-1.5 rounded bg-muted px-1 py-0.5 font-mono text-[11px]">{check.command}</code>}
            <span className="mt-0.5 block">{check.criteria}</span>
          </li>
        ))}
      </ul>
    </section>}
    {groups.length > 1 && <div className="border-t pt-3">
      <StepLinks team={team} indexes={groups[groups.length-1]} onStep={onStep} title="最后由谁收尾" icon={<Check className="size-4"/>}/>
    </div>}
  </>;
}

const selectStyle = "min-w-0 text-base md:text-sm";
const labelStyle = "grid min-w-0 gap-1.5 font-medium";
const noteStyle = "whitespace-pre-line text-sm leading-relaxed wrap-anywhere";

function GateSettings({team,groups,change}:{
  team:ProjectTeamDraft;groups:number[][];change:(index:number)=>void;
}) {
  const boundary = prototypeEnd(team);
  return <div className="flex flex-col gap-2 border-t pt-3">
    <label className={labelStyle}>人工验收安排
      <NativeSelect className={selectStyle} aria-label="原型验收位置" value={boundary} onChange={e=>change(Number(e.target.value))}>
        <option value={-1}>不分原型与正式制作</option>
        {groups.slice(0,-1).map(group=>{
          const end = group[group.length-1];
          return <option key={end} value={end}>第 {end+1} 步后验收原型 · {team.steps[end].title}</option>;
        })}
      </NativeSelect>
    </label>
    <p className="text-xs leading-relaxed text-muted-foreground">{groups.length < 2
      ? "至少要有两组先后执行的步骤，才能分开原型与正式制作。"
      : boundary<0 ? "选定原型最后一步后，流程会增加三个需要人参与的节点。"
        : `由发起人提交创意。原型通过后才会执行第 ${boundary+2} 步起的正式制作，最后再由发起人做发布前验收。`}</p>
  </div>;
}

function GateDetails({gate,team,onStep,edit,children}:{
  gate:HumanGate;team:ProjectTeamDraft;onStep:(step:number)=>void;edit?:()=>void;children:ReactNode;
}) {
  const boundary = prototypeEnd(team);
  const phases = teamPhases(team);
  const lastPhase = phases.at(-1);
  if (gate.startsWith("milestone-")) {
    const end = Number(gate.slice("milestone-".length));
    const phase = phases.find(p => p.end === end);
    const next = phase ? phases[phase.index + 1] : undefined;
    return <>
      <h3 className="text-lg font-semibold">由你验收「{phase?.label ?? "阶段"}」</h3>
      <p className={noteStyle}>
        完成本阶段后由你亲自验收。通过后才会进入{next ? `「${next.label}」` : "下一阶段"}；退回时可选择整阶段重做或定向迭代。
      </p>
      {next && team.steps[next.start] && <StepLinks title={`通过后，从这里开始「${next.label}」`} team={team} indexes={[next.start]} onStep={onStep} icon={<ArrowDown className="size-4"/>}/>}
      {phase && team.steps[phase.start] && <StepLinks title="退回后，默认从这里重做" team={team} indexes={[phase.start]} onStep={onStep} icon={<Undo2 className="size-4"/>}/>}
      {edit && <Button size="sm" variant="outline" onClick={edit}><Pencil/>调整验收安排</Button>}
      {children}
    </>;
  }
  const protoPhase = phases.find(p => p.phase === "prototype");
  const nextAfterProto = protoPhase ? phases[protoPhase.index + 1] : undefined;
  const point = {
    idea:{title:"由你提出创意",text:`在项目页写下你的想法和希望验证的体验。提交后，团队只会启动「${phases[0]?.label ?? "原型"}」阶段。`,start:0},
    prototype:{title:"由你验收原型",text:"你可以先试玩。满意了才进入下一阶段。如果方向不对，写下原因，团队会重做原型或按你的选择定向迭代。旧版本会保留。",start:protoPhase?.start ?? 0},
    release:{title:"由你做发布前验收",text:"不满意就退回正式制作，之前通过的里程碑和原型保持不变。验收通过只标记为可以发布，不会自动对外发布。",start:lastPhase?.start ?? boundary+1},
  }[gate as "idea"|"prototype"|"release"];
  return <>
    <h3 className="text-lg font-semibold">{point.title}</h3>
    <p className={noteStyle}>{point.text}</p>
    {gate==="prototype" && team.steps[nextAfterProto?.start ?? boundary+1] && <StepLinks title={`通过后，从这里开始${nextAfterProto?.label ?? "正式制作"}`} team={team} indexes={[nextAfterProto?.start ?? boundary+1]} onStep={onStep} icon={<ArrowDown className="size-4"/>}/>}
    {team.steps[point.start] && <StepLinks title={gate==="idea"?"提交后交给":"退回后，从这里重做"} team={team}
      indexes={[point.start]} onStep={onStep} icon={gate==="idea"?<ArrowDown className="size-4"/>:<Undo2 className="size-4"/>}/>}
    {edit && <Button size="sm" variant="outline" onClick={edit}><Pencil/>调整验收安排</Button>}
    {children}
  </>;
}

function PlacementOptions({groups, team, selected, onMove}: {
  groups: number[][]; team: ProjectTeamDraft; selected: number; onMove: (index: number, where: Placement) => void;
}) {
  return <NativeSelect className={selectStyle} value="" aria-label="移动到其他位置" onChange={e => {
    const [index, placement] = e.target.value.split("/");
    onMove(Number(index), placement as Placement);
  }}>
    <option value="" disabled>移动到其他位置…</option>
    {groups.map(group => {
      const others = group.filter(i => i !== selected);
      if (!others.length) return null;
      const label = others.map(i => String(i+1).padStart(2,"0")).join("、");
      const index = others[0];
      return <optgroup key={index} label={label + "　" + (team.steps[index].title || "未命名")}>
        <option value={index + "/before"}>放在 {label} 之前</option>
        {!group.includes(selected) && <option value={index + "/parallel"}>和 {label} 同时开始</option>}
        <option value={index + "/after"}>放在 {label} 之后</option>
      </optgroup>;
    })}
  </NativeSelect>;
}

function StepDetails({ team, roster, groups, index, onStep, onMember, change, insert, move, onEdit, onBranch }: {
  team: ProjectTeamDraft; roster: Roster; groups: number[][]; index: number;
  onStep: (i: number) => void; onMember: (id: string) => void;
  change?: (steps: TeamStep[], index: number, field?: string) => void;
  insert: (position: Placement) => void; move: (to: number, where: Placement) => void;
  onEdit?: () => void;
  onBranch: () => void;
}) {
  const step = team.steps[index];
  if (!step) return <p>还没有安排工作。{change && "先添加第一步，写下要做什么、由谁来做。"}</p>;
  const agent = roster.get(step.agentId);
  const member = team.members.find(m => m.agentId === step.agentId);
  const stage = groups.findIndex(group => group.includes(index));
  const peers = groups[stage].filter(i => i !== index);
  const next = groups[stage+1], previous = groups[stage-1];
  const boundary = prototypeEnd(team);
  const phased = hasTeamPhases(team);
  const prevGateStep = previous?.map(i => team.steps[i]).find(s => s?.endsPrototype || s?.gateLabel);
  const currGateStep = groups[stage].map(i => team.steps[i]).find(s => s?.endsPrototype || s?.gateLabel);
  const links = { team, onStep };
  function update(data: Partial<TeamStep>, field?: string) {
    change?.(team.steps.map((s, i) => i === index ? { ...s, ...data } : s), index, field);
  }
  return <>
    <div className="flex items-center justify-between gap-2">
      <h3 className="font-medium text-muted-foreground">步骤 {index+1} / {team.steps.length}{peers.length > 0 && " · 同时进行"}</h3>
      {onEdit && <Button size="sm" variant="outline" onClick={onEdit}><Pencil/> 编辑这一步</Button>}
      {change && <Button variant="ghost" size="sm" className="text-destructive" disabled={step.endsPrototype}
        onClick={() => change(removeStep(team.steps,index), Math.max(0, Math.min(team.steps.length-2,index)))}>
        <Trash2/> 移除步骤
      </Button>}
    </div>
    {change && step.endsPrototype && <p className="text-xs text-muted-foreground">此步骤后需要你验收原型。移除前请在团队设置中调整验收位置。</p>}
    {(step.returnRule || change) && <Button size="sm" variant="outline" onClick={onBranch}>
      <Undo2/>{step.returnRule ? change ? "编辑退回条件" : "查看退回条件" : "添加条件分支"}
    </Button>}
    {change ? <>
      <label className={labelStyle}>步骤名称
        <Input value={step.title} placeholder="例如，评审玩法" maxLength={120} onChange={e => update({title:e.target.value},"title")}/>
      </label>
      <label className={labelStyle}>执行人
        <NativeSelect className={selectStyle} aria-label="执行人" value={step.agentId} onChange={e => update({
          agentId:e.target.value,
          ...(step.returnRule ? {
            returnRule: {
              ...step.returnRule,
              agentId: step.returnRule.agentId === e.target.value ? "" : step.returnRule.agentId,
              ...(step.returnRule.alternateTargets ? {
                alternateTargets: step.returnRule.alternateTargets.map(alt =>
                  alt.agentId === e.target.value ? { ...alt, agentId: "" } : alt),
              } : {}),
            },
          } : {}),
        })}>
          <option value="">选择执行人</option>
          {team.members.map(m => <option value={m.agentId} key={m.agentId}>{memberLabel(roster,m)}</option>)}
        </NativeSelect>
      </label>
      <label className={labelStyle}>执行要求
        <Textarea rows={4} className="max-h-60 min-h-28 font-normal leading-relaxed" value={step.instruction} maxLength={2400}
          placeholder="要参考什么、做哪些事、交给下一步什么结果？" onChange={e => update({instruction:e.target.value},"instruction")}/>
      </label>
      {((!step.endsPrototype && Boolean(next) && groups[stage].at(-1) === index) || Boolean(step.gateLabel)) && (
        <label className={labelStyle}>里程碑验收点（选填）
          <Input value={step.gateLabel ?? ""} maxLength={40} placeholder="留空表示直接继续，例如：概念立项 / 垂直切片"
            onChange={e => change(setStepGateLabel(team.steps, index, e.target.value), index, "gateLabel")}/>
          <span className="text-xs font-normal text-muted-foreground">
            {!next || groups[stage].at(-1) !== index
              ? "当前位置不能设置验收点，请清空名称或在其后补充下一步骤。"
              : "填写后，本组结束时会暂停等待发起人验收，通过后再进入下一阶段。"}
          </span>
        </label>
      )}
      <label className={labelStyle}>工作区隔离（选填）
        <NativeSelect className={selectStyle} aria-label="工作区隔离" value={step.workspaceMode ?? "inherit"}
          onChange={e => {
            const mode = e.target.value as TeamStepWorkspaceMode;
            const { workspaceMode: _old, ...rest } = step;
            change(team.steps.map((s, i) => i === index ? (mode === "inherit" ? rest : { ...rest, workspaceMode: mode }) : s), index);
          }}>
          <option value="inherit">默认（继承项目设置）</option>
          <option value="isolated">独立工作区（Git Worktree，推荐并行开发）</option>
          <option value="shared">共享工作区</option>
        </NativeSelect>
        {peers.length > 0 && step.workspaceMode !== "isolated" && (
          <span className="text-xs font-normal text-muted-foreground">
            提示：本步骤与其他步骤并行。若同时修改同一代码仓库，建议设为「独立工作区（Git Worktree）」或改为串行，避免文件覆盖冲突。
          </span>
        )}
      </label>
      {(team.verificationChecks ?? []).some(c => Boolean(c.command) && c.required !== false) && (
        <label className="flex items-start gap-2 rounded-lg border bg-muted/30 p-2.5 text-xs leading-relaxed">
          <input type="checkbox" className="mt-0.5"
            aria-label="服务端实测自动化门禁"
            checked={shouldStepRunVerification(step, index === team.steps.length - 1)}
            onChange={e => update({ runVerification: e.target.checked })}/>
          <span>
            <strong className="font-medium text-foreground">提测或完成本步前由系统实测必过门禁命令</strong>
            <span className="block text-muted-foreground">开启后，Agent 提交复核或标记完成时由服务端在项目工作区自动执行必过门禁命令，退出码非 0 直接拦截。</span>
          </span>
        </label>
      )}
    </> : <>
      <h3 className="text-lg font-semibold leading-snug wrap-anywhere">{step.title}</h3>
      {step.workspaceMode === "isolated" && (
        <p className="w-fit rounded bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground">独立工作区 · Git Worktree</p>
      )}
      <p className={noteStyle}>{step.instruction}</p>
    </>}
    {member && <button type="button" onClick={() => onMember(step.agentId)}
      className="flex items-center gap-2 rounded-lg bg-muted/60 p-2 text-left hover:bg-accent">
      {agent && <AgentAvatar agent={agent} size={32}/>}
      <span className="min-w-0 flex-1 wrap-anywhere">
        <span className="block font-medium">{member.role || "未填写岗位"}{agent?.status === "paused" && " · 已暂停"}</span>
        {agent?.name !== member.role && <span className="text-xs text-muted-foreground">{agentName(roster,member.agentId)}</span>}
      </span>
      <span className="text-xs text-muted-foreground">查看分工</span><ChevronRight className="size-4 shrink-0"/>
    </button>}
    {change && <section className="flex flex-col gap-2 border-t pt-3">
      <div className="flex flex-wrap gap-2">
        <Button className="flex-1" variant="outline" size="sm" disabled={team.steps.length >= 40} onClick={() => insert("after")}>
          <Plus/> 在这组后加一步
        </Button>
        <Button className="flex-1" variant="outline" size="sm" disabled={team.steps.length >= 40} onClick={() => insert("parallel")}>
          <GitFork/> 添加并行步骤
        </Button>
      </div>
      {team.steps.length > 1 && <div className="flex items-center gap-1">
        <PlacementOptions team={team} groups={groups} selected={index} onMove={move}/>
        {([-1,1] as const).map(d => <Button key={d} size="icon-sm" variant="ghost"
          aria-label={d === -1 ? "前移" : "后移"} title={d === -1 ? "和上一步交换位置" : "和下一步交换位置"}
          disabled={!team.steps[index+d]} onClick={() => change(moveStep(team.steps,index,index+d),index+d)}>
          {d === -1 ? <ArrowUp/> : <ArrowDown/>}
        </Button>)}
      </div>}
    </section>}
    <div className="flex flex-col gap-3 border-t pt-4">
      {!previous && <p className="text-sm text-muted-foreground">{phased ? (boundary >= 0 ? "你提交创意后，团队从这里开始做原型。" : `你提交创意后，团队从这里开始「${teamPhases(team)[0]?.label ?? "第一阶段"}」。`) : "项目启动时，从这里开始。"}</p>}
      <StepLinks {...links} indexes={previous} title={prevGateStep ? (prevGateStep.endsPrototype ? "先等你验收原型，通过后才能开工" : `先等你验收「${prevGateStep.gateLabel}」，通过后才能开工`) : previous?.length > 1 ? "等以下步骤都完成，再开始" : "先等这一步完成"} icon={<ArrowDown className="size-4"/>}/>
      <StepLinks {...links} indexes={peers} title="同时进行的工作" icon={<GitFork className="size-4"/>}/>
      <StepLinks {...links} indexes={next} title={currGateStep ? "你验收通过后，交给" : peers.length ? "这组都做完后，交给谁" : next?.length > 1 ? "完成后，同时交给" : "完成后交给谁"}
        icon={<ArrowRight className="size-4"/>}/>
      {!next && <p className="text-sm text-muted-foreground">{phased ? "完成后交给你做发布前验收。" : "这是最后一组，完成后流程结束。"}</p>}
    </div>
  </>;
}

function MemberDetails({ team, roster, member, onStep, onBranch, onMember, onEdit, change, remove, makeLead }: {
  team: ProjectTeamDraft; roster: Roster; member: TeamMember;
  onStep: (i: number) => void; onMember: (id: string) => void; onEdit?: () => void;
  onBranch: (i:number) => void;
  change?: (data: Partial<TeamMember>, field?: string) => void; remove: () => void; makeLead: () => void;
}) {
  const agent = roster.get(member.agentId);
  const manager = team.members.find(m => m.agentId === member.managerId);
  const reports = team.members.filter(m => m.managerId === member.agentId);
  const tasks = team.steps.flatMap((s, i) => s.agentId === member.agentId ? [i] : []);
  const returns = team.steps.flatMap((s, i) =>
    (s.returnRule?.agentId === member.agentId ||
      s.returnRule?.alternateTargets?.some(alt => alt.agentId === member.agentId)) ? [i] : []);
  const leader = team.leadAgentId === member.agentId;
  return <>
    <div className="flex items-center gap-3">
      {agent && <AgentAvatar agent={agent} size={48}/>}
      <div className="min-w-0 flex-1 wrap-anywhere">
        <h3 className="text-base font-semibold">{member.role || "填写岗位"}{leader && " · 负责人"}</h3>
        {agent ? <Link className="text-sm text-muted-foreground underline-offset-4 hover:underline"
          to={`/agents/${agent.id}`} target="_blank" rel="noreferrer">{agent.name === member.role ? "查看 Agent" : agent.name} ↗</Link>
          : <span className="text-destructive">成员不可用，请移除后重新分配步骤。</span>}
        {agent?.status === "paused" && <span className="text-xs text-muted-foreground"> · 已暂停</span>}
      </div>
      {onEdit && <Button size="sm" variant="outline" onClick={onEdit}><Pencil/> 编辑分工</Button>}
    </div>
    {change ? <>
      <label className={labelStyle}>团队内的岗位
        <Input value={member.role} maxLength={80} onChange={e => change({role:e.target.value},"role")}/>
      </label>
      {!leader && <label className={labelStyle}>向谁汇报
        <NativeSelect className={selectStyle} aria-label="向谁汇报" value={member.managerId ?? ""} onChange={e => change({managerId:e.target.value})}>
          {managerCandidates(team.members, member.agentId).map(m =>
            <option key={m.agentId} value={m.agentId}>{memberLabel(roster,m)}</option>)}
        </NativeSelect>
      </label>}
      <label className={labelStyle}>具体负责什么
        <Textarea className="max-h-56 min-h-24 font-normal leading-relaxed" value={member.responsibility} maxLength={1200}
          onChange={e => change({responsibility:e.target.value},"responsibility")} placeholder="写明在这支团队里要完成的工作。"/>
      </label>
      <div className="flex flex-wrap justify-between gap-1">
        {!leader && <Button variant="outline" size="sm" disabled={!agent} onClick={makeLead}><Crown/>设为负责人</Button>}
        <Button variant="ghost" className="text-destructive" size="sm" onClick={remove}><Trash2/> 移出团队</Button>
      </div>
      {(tasks.length > 0 || returns.length > 0) && <p className="text-xs text-muted-foreground">
        移出成员后，相关的步骤和退回条件会保留，保存前需要另选成员。
      </p>}
    </> : member.responsibility && <p className={noteStyle}>{member.responsibility}</p>}
    <div className="flex flex-col gap-2 border-t pt-3">
      {manager && <div className="flex flex-wrap items-center gap-2">向谁汇报
        <Button size="sm" variant="secondary" className="max-w-full whitespace-normal wrap-anywhere" onClick={() => onMember(manager.agentId)}>{manager.role}</Button>
      </div>}
      {!!reports.length && <>
        <h4 className="text-xs font-medium text-muted-foreground">直接向我汇报 · {reports.length} 人</h4>
        <div className="flex flex-wrap gap-1">
          {reports.map(m => <Button key={m.agentId} size="sm" variant="secondary" className="h-auto max-w-full py-1.5 whitespace-normal wrap-anywhere"
            onClick={() => onMember(m.agentId)}>{m.role || agentName(roster,m.agentId)}</Button>)}
        </div>
      </>}
    </div>
    {tasks.length ? <StepLinks indexes={tasks} team={team} onStep={onStep} title={`负责的步骤 · ${tasks.length}`} icon={<Workflow className="size-4"/>}/>
      : <p className="text-muted-foreground">还没有由这位成员执行的步骤。</p>}
    <StepLinks indexes={returns} team={team} onStep={onBranch} title="哪些步骤会退回给我" icon={<Undo2 className="size-4"/>}/>
  </>;
}

function MemberPicker({ agents, team, onAdd, onSelect }: {
  agents: Agent[]; team: ProjectTeamDraft; onAdd: (people: Agent[]) => void; onSelect: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const selected = new Set(team.members.map(m => m.agentId));
  const needle = query.trim().toLocaleLowerCase();
  const matches = needle ? agents.filter(a => `${a.name} ${a.title ?? ""}`.toLocaleLowerCase().includes(needle)) : agents;
  const available = matches.filter(a => !selected.has(a.id));
  const room = 50-team.members.length;
  return <div className="flex min-w-0 flex-col gap-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-medium">从已有 Agent 里选人</h3>
      <Link to="/agents/new" target="_blank" rel="noreferrer" className="text-xs underline">新增 Agent ↗</Link>
    </div>
    <Input type="search" placeholder="搜索姓名、岗位" aria-label="搜索成员" value={query} onChange={e => setQuery(e.target.value)}/>
    {!!available.length && available.length <= room &&
      <Button variant="outline" size="sm" onClick={() => onAdd(available)}><UserPlus/> 全部加入（{available.length} 人）</Button>}
    {!room && <p className="text-muted-foreground">团队最多加入 50 人。</p>}
    {!matches.length && <p className="text-muted-foreground">没有找到匹配的成员。</p>}
    {matches.slice(0,50).map(a => <button type="button" aria-label={selected.has(a.id) ? "查看 " + a.name : "加入 " + a.name}
      className="flex w-full items-center gap-2 rounded-md p-2 text-left hover:bg-accent disabled:opacity-50" key={a.id}
      disabled={!selected.has(a.id) && !room} onClick={() => selected.has(a.id) ? onSelect(a.id) : onAdd([a])}>
      <AgentAvatar agent={a} size={32}/>
      <span className="min-w-0 flex-1 wrap-anywhere">{a.name}{a.status === "paused" && " · 已暂停"}</span>
      {selected.has(a.id) ? <Check className="size-4"/> : <Plus className="size-4"/>}
    </button>)}
    {matches.length > 50 && <p className="text-xs text-muted-foreground">显示前 50 人，可以输入姓名继续查找。</p>}
  </div>;
}

/** The same selection, topology and handoff details drive preview and editing. */
export function TeamWorkspace({team, agents, focus, onFocus, onChange, onEdit}: Props) {
  const roster = useMemo(() => new Map(agents.map(a => [a.id,a])), [agents]);
  const groups = stageGroups(team.steps);
  const {view, panel} = focus;
  const step = Math.max(0,Math.min(focus.step,team.steps.length-1));
  const member = team.members.find(m => m.agentId === focus.member) ?? team.members.find(m => m.agentId === team.leadAgentId);
  const boundary = prototypeEnd(team);
  const phased = hasTeamPhases(team);
  const gate = phased && (panel==="idea" || panel==="prototype" || panel==="release" || panel?.startsWith("milestone-"))
    ? panel as HumanGate : undefined;
  const active = gate ?? (panel === "overview" ? "overview" : view === "flow" ? String(step) : member?.agentId ?? "");
  const inspector = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (inspector.current) inspector.current.scrollTop = 0;
  }, [view, active, panel]);

  const stepFocus = (index: number, steps = team.steps): TeamFocus =>
    ({view:"flow",step:index,member:steps[index]?.agentId || focus.member});
  function memberFocus(id: string): TeamFocus {
    const assigned = team.steps[step]?.agentId === id ? step : team.steps.findIndex(s => s.agentId === id);
    return {view:"org",member:id,step:assigned < 0 ? step : assigned};
  }
  const onStep = (index: number) => onFocus(stepFocus(index));
  const onGate = (point:HumanGate) => {
    const targetStep = point === "idea" ? 0
      : point === "prototype" ? Math.max(0, boundary)
      : point.startsWith("milestone-") ? Number(point.slice("milestone-".length))
      : team.steps.length - 1;
    onFocus({...stepFocus(targetStep),panel:point});
  };
  const settings = onChange && <GateSettings team={team} groups={groups} change={index=>
    onChange({...team,steps:setPrototypeEnd(team.steps,index)},index<0 ? {...focus,panel:"settings"} : {...stepFocus(index),panel:"prototype"})}/>;
  function onBranch(index: number) {
    const next: TeamFocus = {...stepFocus(index),panel:"branch"};
    if (team.steps[index].returnRule) { onFocus(next); return; }
    if (!onChange) return;
    const steps = team.steps.map((s,i) => i !== index ? s : {...s,returnRule:{
      agentId:"",condition:"未通过",pass:"通过",maxReturns:2,action:"核对反馈，处理问题并提交证据。如有异议，说明理由和需要补充的信息。",
    }});
    onChange({...team,steps},next);
  }
  const onMember = (id: string) => onFocus(memberFocus(id));
  const showPicker = () => onFocus({...focus,view:"org",panel:"add"});
  const changeSteps = (steps: TeamStep[], index: number, field?: string) => {
    onChange?.({...team,steps},stepFocus(index,steps),field);
  };
  function place(source: TeamStep | number, target: number, where: Placement) {
    const {steps, index} = placeStep(team.steps,source,target,where);
    changeSteps(steps,index);
  }
  function insert(where: Placement, target = step) {
    if (!team.members.length) { showPicker(); return; }
    const agentId = where === "parallel" ? "" : team.leadAgentId;
    place({agentId,title:"",instruction:"",parallel:false},target,where);
  }
  function changeMember(id: string, data: Partial<TeamMember>, field?: string) {
    onChange?.({...team, members:team.members.map(m => m.agentId === id ? {...m,...data} : m)},memberFocus(id),field);
  }
  // A missing agent stays visible until explicitly removed, even when another
  // member is added. Never silently drop assignments during roster refreshes.
  function rosterSelection(exclude?: string) {
    return team.members.filter(m => m.agentId !== exclude).map(m =>
      roster.get(m.agentId) ?? {id:m.agentId, name:m.role, title:m.role, reportsTo:m.managerId});
  }
  function add(people: Agent[]) {
    const next = withRoster(team,[...rosterSelection(),...people]);
    onChange?.(next,{...focus,view:"org", member:people.length === 1 ? people[0].id : next.leadAgentId, panel:"add"});
  }
  function remove(id: string) {
    const next = withRoster(team,rosterSelection(id));
    onChange?.(next,next.members.length ? memberFocus(next.leadAgentId) : {...memberFocus(""),panel:"add"});
  }
  function setLead(id: string) {
    onChange?.(withRoster(team,rosterSelection(),id),memberFocus(id));
  }
  const tabs = <div role="group" aria-label="查看团队" className="team-tabs flex max-w-full flex-wrap items-center gap-1">
    <Button variant={view === "flow" && panel !== "overview" ? "secondary" : "ghost"} size="sm" aria-pressed={view === "flow" && panel !== "overview"}
      onClick={() => onStep(step)}><Workflow/>工作流程 <span className="team-count text-xs tabular-nums">{team.steps.length}</span></Button>
    <Button variant={view === "org" ? "secondary" : "ghost"} size="sm" aria-pressed={view === "org"}
      onClick={() => onMember(member?.agentId ?? "")}><Network/>组织架构 <span className="team-count text-xs tabular-nums">{team.members.length}</span></Button>
    {!onChange && <Button size="sm" variant={panel === "overview" ? "secondary" : "ghost"} aria-pressed={panel === "overview"}
      onClick={() => onFocus({...focus,view:"flow",panel:"overview"})}><Info/>团队概览</Button>}
    {onChange && (view === "flow"
      ? <Button size="sm" variant="outline" disabled={team.steps.length >= 40} onClick={() => insert("after",team.steps.length-1)}><Plus/>添加步骤</Button>
      : <Button size="sm" variant="outline" onClick={showPicker}><UserPlus/>添加成员</Button>)}
  </div>;
  const hint = view === "org"
    ? onChange ? "把成员拖到新上级身上，或在分工里选择上级。调整只在本团队生效。"
      : "从负责人开始，连线表示谁向谁汇报。点成员可以查看分工和负责的步骤。"
    : onChange ? "拖到另一张卡片的上沿或下沿可调整先后，拖到中间可并行。也可以选中步骤后调整。"
      : "沿箭头往下看。分叉的步骤可以同时做，合并后再往下走。点步骤查看交接和执行要求。";
  const graph = {team, roster};
  const topology = view === "flow" ? groups.map(g => g.length).join(",") + (panel === "branch" ? ":branch" : "")
    : team.members.map(m => m.agentId + "/" + m.managerId).join(",");
  const showSettings = panel === "settings";
  const picker = onChange && <MemberPicker team={team} agents={agents} onAdd={add} onSelect={onMember}/>;
  const empty = view === "flow" ? !team.steps.length : !team.members.length;
  return <div className="team-map-layout flex min-h-0 flex-1">
    <TeamDiagram key={view} view={view} active={active} topology={topology} toolbar={tabs} hint={hint}>
      {empty ? <div className="flex w-64 flex-col items-center gap-3 text-center text-sm">
        <Users className="size-8 text-muted-foreground"/>
        <p>{team.members.length ? "从团队接到项目后的第一件事开始。" : "选好第一位成员后，组织架构会显示在这里。负责人稍后可以更换。"}</p>
        {onChange && (team.members.length ?
          <Button onClick={() => insert("after")}><Plus/>添加第一步</Button> :
          <Button onClick={showPicker}><UserPlus/>选择团队成员</Button>)}
      </div> : view === "flow"
        ? <StepGraph {...graph} groups={groups} selected={panel === "overview" || gate ? -1 : step} onSelect={onStep} onMove={onChange && place}
          gate={gate} onGate={onGate}
          onBranch={onBranch} editingBranch={panel === "branch"}/>
        : <MemberGraph {...graph} selected={active} onSelect={onMember} onManager={onChange && ((id,managerId) => changeMember(id,{managerId}))}/>}
    </TeamDiagram>
    <aside ref={inspector} aria-label="团队详情" className="team-map-inspector flex min-h-0 min-w-0 shrink-0 flex-col gap-4 overflow-y-auto overscroll-contain border-l bg-card p-4 text-sm sm:p-5">
      <div className="flex flex-col gap-4">
        {panel === "overview" && phased && (() => {
          const phases = teamPhases(team);
          const checkpoints: Array<{ gate: HumanGate; label: string }> = [
            { gate: "idea", label: "提出创意" },
            ...phases.map((p): { gate: HumanGate; label: string } =>
              p.isFinal
                ? { gate: "release", label: "发布前验收" }
                : p.phase === "prototype"
                  ? { gate: "prototype", label: "原型验收" }
                  : { gate: `milestone-${p.end}`, label: `${p.label}验收` },
            ),
          ];
          return <section className="flex flex-col gap-2">
            <h3 className="font-semibold">{checkpoints.length === 3 ? "需要你参与的三个环节" : `需要你参与的 ${checkpoints.length} 个环节`}</h3>
            <div className="flex flex-wrap gap-1">
              {checkpoints.map((cp, i) =>
                <Button key={cp.gate} variant="outline" size="sm" onClick={() => onGate(cp.gate)}>{i + 1} {cp.label}</Button>)}
            </div>
          </section>;
        })()}
        {gate ? <GateDetails gate={gate} team={team} onStep={onStep} edit={onEdit}>{settings}</GateDetails> :
          panel === "overview" ? <Overview {...graph} groups={groups} onMember={onMember} onStep={onStep} onBranch={onBranch}/> :
          panel === "branch" && team.steps[step]?.returnRule ? <TeamReturnPanel {...graph} index={step} onBack={()=>onStep(step)} onEdit={onEdit}
            onChange={onChange && ((returnRule,field)=>{
              const steps = team.steps.map((s,i)=>i===step ? {...s,returnRule} : s);
              onChange({...team,steps},returnRule ? focus : stepFocus(step),field);
            })}/> : showSettings && onChange ? <>
          <h3 className="flex items-center gap-2 font-semibold"><Settings2 className="size-4"/>团队设置</h3>
            <label className={labelStyle}>团队名称
              <Input value={team.name} maxLength={80} placeholder="例如 GameStudio" onChange={e => onChange({...team,name:e.target.value},focus,"name")}/>
            </label>
            <label className={labelStyle}>团队负责什么
              <Textarea value={team.purpose} maxLength={1500} className="max-h-60 min-h-24 font-normal leading-relaxed" placeholder="适合什么项目，需要交付什么？"
                onChange={e => onChange({...team,purpose:e.target.value},focus,"purpose")}/>
            </label>
            {team.members.length ? <label className={labelStyle}>团队负责人
              <NativeSelect className={selectStyle} aria-label="团队负责人" value={team.leadAgentId} onChange={e => setLead(e.target.value)}>
                {team.members.map(m => <option value={m.agentId} disabled={!roster.has(m.agentId)} key={m.agentId}>{memberLabel(roster,m)}</option>)}
              </NativeSelect>
            </label> : picker}
            <label className={labelStyle}>单一真相源文档（SSOT，选填）
              <Textarea rows={3} className="max-h-40 min-h-20 font-mono text-xs font-normal leading-relaxed"
                aria-label="单一真相源文档"
                value={(team.ssotPaths ?? []).join("\n")}
                placeholder={"每行一个仓库相对路径，例如：\ndocs/GDD.md\ndocs/TECH-SPEC.md\ndocs/ASSET-MANIFEST.md"}
                onChange={e => {
                  const paths = e.target.value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
                  const { ssotPaths: _old, ...rest } = team;
                  onChange(paths.length ? { ...rest, ssotPaths: paths } : rest, focus, "ssotPaths");
                }}/>
              <span className="text-xs font-normal text-muted-foreground">发起工作时会自动要求团队维护这些权威文档，并把临时产物放入 .paperclip-tmp/。</span>
            </label>
            <section className="flex flex-col gap-2 border-t pt-3">
              <div className="flex items-center justify-between gap-2">
                <h4 className="font-medium">自动化构建与验收门禁（选填）</h4>
                {(team.verificationChecks?.length ?? 0) < MAX_TEAM_VERIFICATION_CHECKS && (
                  <Button type="button" size="sm" variant="outline" onClick={() => {
                    const checks: TeamVerificationCheck[] = [
                      ...(team.verificationChecks ?? []),
                      { name: `构建检查 ${(team.verificationChecks?.length ?? 0) + 1}`, command: "pnpm build", criteria: "无编译错误且主流程可运行", required: true },
                    ];
                    onChange({ ...team, verificationChecks: checks }, focus);
                  }}><Plus className="size-3.5"/>添加门禁</Button>
                )}
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">定义团队在提交复核与阶段交付前必须验证的构建、静态检查、资产规范或性能红线。</p>
              {(team.verificationChecks ?? []).map((check, checkIdx) => {
                const updateCheck = (patch: Partial<TeamVerificationCheck>, field?: string) => {
                  const next = (team.verificationChecks ?? []).map((item, i) => {
                    if (i !== checkIdx) return item;
                    const merged = { ...item, ...patch };
                    if (merged.command !== undefined && !merged.command.trim()) {
                      const { command: _empty, ...withoutCmd } = merged;
                      return withoutCmd;
                    }
                    return merged;
                  });
                  onChange({ ...team, verificationChecks: next }, focus, field);
                };
                const removeCheck = () => {
                  const next = (team.verificationChecks ?? []).filter((_, i) => i !== checkIdx);
                  const { verificationChecks: _old, ...rest } = team;
                  onChange(next.length ? { ...rest, verificationChecks: next } : rest, focus);
                };
                return <div key={checkIdx} className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-muted-foreground">门禁 {checkIdx + 1}</span>
                    <Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-xs text-destructive" onClick={removeCheck}>移除</Button>
                  </div>
                  <label className="grid gap-1 text-xs font-medium">名称
                    <Input aria-label={`门禁 ${checkIdx + 1} 名称`} value={check.name} maxLength={80}
                      placeholder="例如：无头构建 / 美术资产规范"
                      onChange={e => updateCheck({ name: e.target.value }, `check-${checkIdx}-name`)}/>
                  </label>
                  <label className="grid gap-1 text-xs font-medium">检查命令（选填）
                    <Input aria-label={`门禁 ${checkIdx + 1} 命令`} className="font-mono text-xs" value={check.command ?? ""} maxLength={300}
                      placeholder="例如：pnpm build 或 scripts/check-assets.mjs"
                      onChange={e => updateCheck({ command: e.target.value }, `check-${checkIdx}-command`)}/>
                  </label>
                  <label className="grid gap-1 text-xs font-medium">通过标准
                    <Input aria-label={`门禁 ${checkIdx + 1} 标准`} value={check.criteria} maxLength={400}
                      placeholder="例如：退出码 0，无控制台错误，帧率 ≥ 60fps"
                      onChange={e => updateCheck({ criteria: e.target.value }, `check-${checkIdx}-criteria`)}/>
                  </label>
                  <label className="flex items-center gap-2 text-xs font-normal text-muted-foreground">
                    <input type="checkbox" checked={check.required !== false}
                      onChange={e => updateCheck({ required: e.target.checked })}/>
                    <span>设为必过红线（未通过不得放行）</span>
                  </label>
                </div>;
              })}
            </section>
            {settings}
        </> : panel === "add" ? picker :
          view === "flow" ? <StepDetails {...graph} index={step} groups={groups} onStep={onStep} onMember={onMember}
            change={onChange && changeSteps} insert={insert} move={(to,where) => place(step,to,where)} onEdit={onEdit} onBranch={()=>onBranch(step)}/> :
          member && <MemberDetails {...graph} member={member} onStep={onStep} onBranch={onBranch} onMember={onMember} onEdit={onEdit}
            change={onChange && ((data,field) => changeMember(member.agentId,data,field))}
            makeLead={() => setLead(member.agentId)} remove={() => remove(member.agentId)}/>}
        {(panel === "settings" || panel === "add") && !!team.members.length && <Button size="sm" variant="outline" onClick={() => onFocus({...focus,panel:undefined})}>
          {view === "org" ? "查看成员分工" : "返回步骤详情"}<ArrowRight/>
        </Button>}
      </div>
      {view === "flow" && (!panel || panel === "overview") && <div className="flex items-start gap-2 border-t pt-3 text-xs leading-relaxed text-muted-foreground">
        <Info className="mt-0.5 size-4 shrink-0"/>
        <p>{team.steps.some(s=>s.returnRule)
          ? "有退回条件的步骤要复核通过才算完成。并行的工作分别判断，全部通过后再向下交接。点击图里的退回路线可以查看条件。"
          : "按步骤派单时，上一组全部完成才会自动交接。由负责人统筹时，他会根据结果安排返修、复测等额外工作。实际进展见项目流转图。"}</p>
      </div>}
    </aside>
  </div>;
}
