import { Fragment, useLayoutEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { ArrowDown, CornerDownRight, Crown, Flag, Gamepad2, GitFork, GripVertical, Lightbulb, Maximize, Minimize, Minus, Plus, Undo2 } from "lucide-react";
import { hasTeamPhases, prototypeEnd, teamPhases, type Agent, type ProjectTeamDraft } from "@paperclipai/shared";
import { AgentAvatar } from "@/components/AgentAvatar";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { managerCandidates, reportsByManager, type HumanGate, type Placement, type TeamMember } from "./team-model";

interface DiagramProps {
  view: "flow" | "org";
  active: string;
  topology: string;
  toolbar: ReactNode;
  children: ReactNode;
  hint: string;
}

/** Keep the inspector stationary when locating a card from another branch. */
export function TeamDiagram({ view, active, topology, toolbar, children, hint }: DiagramProps) {
  const viewport = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(1);
  const [zoom, setZoom] = useState<number | "fit" | null>(null);
  const scale = zoom === "fit" ? fit : zoom ?? Math.max(0.9, fit);
  useLayoutEffect(() => {
    const area = viewport.current, content = canvas.current;
    if (!area || !content || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      if (!content.offsetWidth || !content.offsetHeight) return;
      const ratio = Math.min(1, area.clientWidth / content.offsetWidth, area.clientHeight / content.offsetHeight);
      setFit(Math.max(0.01, Math.floor(ratio * 100) / 100));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    observer.observe(content);
    measure();
    return () => observer.disconnect();
  }, [view]);
  useLayoutEffect(() => {
    const area = viewport.current;
    if (!area) return;
    const reveal = () => {
      const node = area.querySelector<HTMLElement>('[data-team-node][aria-pressed="true"]');
      if (!node) {
        area.scrollTop = 0;
        area.scrollLeft = Math.max(0, (area.scrollWidth-area.clientWidth)/2);
        return;
      }
      const branch = node.parentElement?.querySelector('.team-branch-path[aria-pressed="true"]');
      const bounds = area.getBoundingClientRect(), rect = (branch ? node.parentElement! : node).getBoundingClientRect();
      if (rect.top < bounds.top || rect.bottom > bounds.bottom)
        area.scrollTop += rect.top - bounds.top - (bounds.height - rect.height) / 2;
      if (rect.left < bounds.left || rect.right > bounds.right)
        area.scrollLeft += rect.left - bounds.left - (bounds.width - rect.width) / 2;
    };
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(area);
    return () => observer.disconnect();
  }, [view, active, scale, topology]);
  return <div className="flex min-h-0 min-w-0 flex-1 flex-col">
    <div className="flex flex-wrap items-center justify-between gap-1 border-b bg-card px-2 py-1.5">
      {toolbar}
      <div role="group" aria-label="调整图形大小" className="team-camera flex items-center">
        <Button size="icon-sm" variant="ghost" aria-label="缩小" title="缩小" disabled={scale <= 0.4}
          onClick={() => setZoom(Math.max(0.4, scale - 0.1))}><Minus/></Button>
        <button type="button" className="w-10 text-xs tabular-nums hover:underline" aria-label="恢复原始大小"
          onClick={() => setZoom(1)}>{Math.round(scale * 100)}%</button>
        <Button size="icon-sm" variant="ghost" aria-label="放大" title="放大" disabled={scale >= 1.6}
          onClick={() => setZoom(Math.min(1.6, scale + 0.1))}><Plus/></Button>
        <Button size="icon-sm" variant="ghost" aria-label={zoom === "fit" ? "退出全图" : "查看全图"}
          title={zoom === "fit" ? "退出全图" : "查看全图"} onClick={() => setZoom(zoom === "fit" ? null : "fit")}>
          {zoom === "fit" ? <Minimize/> : <Maximize/>}
        </Button>
      </div>
    </div>
    <div ref={viewport} className="task-diagram-viewport team-map-viewport flex min-h-0 flex-1 flex-col overflow-auto overscroll-contain"
      role="region" aria-label={view === "flow" ? "工作流程图" : "团队组织架构图"}>
      <div ref={canvas} style={{zoom:scale}} className="team-map-canvas m-auto w-max shrink-0 p-4"
        onClickCapture={event => {
          if (zoom === "fit" && (event.target as HTMLElement).closest("[data-team-node]")) setZoom(null);
        }}>
        {children}
      </div>
    </div>
    <p className="team-map-hint border-t bg-card px-3 py-2 text-xs leading-relaxed text-muted-foreground">{hint}</p>
  </div>;
}

interface GraphProps {
  team: ProjectTeamDraft;
  roster: ReadonlyMap<string, Agent>;
}

const placementLabel = { before:"移到这组之前", parallel:"和这组同时做", after:"移到这组之后" };

function dropPosition(event: DragEvent<HTMLButtonElement>): Placement {
  const box = event.currentTarget.getBoundingClientRect();
  const y = (event.clientY - box.top) / box.height;
  return y < 0.3 ? "before" : y > 0.7 ? "after" : "parallel";
}

export function StepGraph({ team, roster, groups, selected, onSelect, onMove, onBranch, editingBranch,gate,onGate }: GraphProps & {
  gate?: HumanGate;
  onGate: (gate:HumanGate)=>void;
  groups: number[][];
  selected: number;
  onSelect: (index: number) => void;
  onMove?: (from: number, to: number, position: Placement) => void;
  onBranch: (index: number) => void;
  editingBranch: boolean;
}) {
  const roles = new Map(team.members.map(m => [m.agentId, m.role]));
  const [drag, setDrag] = useState<number>();
  const [over, setOver] = useState<{index:number; placement:Placement}>();
  const stage = groups.findIndex(group => group.includes(selected));
  const boundary = prototypeEnd(team);
  const phases = teamPhases(team);
  const phased = hasTeamPhases(team);
  const phaseByEnd = new Map(phases.filter(p => !p.isFinal).map(p => [p.end, p]));
  const lastPhase = phases.at(-1);
  function human(kind:HumanGate, milestoneEnd?: number) {
    if (milestoneEnd !== undefined) {
      const p = phaseByEnd.get(milestoneEnd)!;
      const isProto = p.phase === "prototype";
      const Icon = isProto ? Gamepad2 : Flag;
      const nodeKey: HumanGate = isProto ? "prototype" : `milestone-${milestoneEnd}`;
      const label = isProto ? "原型验收" : `${p.label}验收`;
      const title = isProto ? "由你验收原型" : `由你验收「${p.label}」`;
      const nextPhase = phases[p.index + 1];
      const hint = isProto
        ? `通过才进入${nextPhase?.label ?? "正式产品"} · 退回从第 ${p.start + 1} 步重做`
        : `通过后进入${nextPhase?.label ?? "下一阶段"} · 退回从第 ${p.start + 1} 步重做`;
      return <button type="button" className="team-node team-human flex items-center justify-center gap-3 rounded-xl border bg-card px-3 py-2 text-left shadow-xs"
        data-team-node={nodeKey} aria-label={label} aria-pressed={gate===nodeKey} onClick={()=>onGate(nodeKey)}>
        <Icon className="size-5 shrink-0 text-(--flow-selection)"/>
        <span className="flex min-w-0 flex-col gap-1">
          <span className="text-sm font-semibold">{title}</span>
          <span className="text-xs text-muted-foreground">{hint}</span>
        </span>
      </button>;
    }
    const {Icon,label,title,hint} = {
      idea:{Icon:Lightbulb,label:"提出创意",title:"由你提出创意",hint:`你提交创意后，团队开始${phases[0]?.label ?? "原型"}阶段`},
      prototype:{Icon:Gamepad2,label:"原型验收",title:"由你验收原型",hint:"通过才做正式产品 · 退回从第 1 步重做"},
      release:{Icon:Flag,label:"发布前验收",title:"由你做发布前验收",hint:`通过后可以发布 · 退回从第 ${(lastPhase?.start ?? boundary + 1) + 1} 步重做`},
    }[kind as "idea"|"prototype"|"release"];
    return <button type="button" className="team-node team-human flex items-center justify-center gap-3 rounded-xl border bg-card px-3 py-2 text-left shadow-xs"
      data-team-node={kind} aria-label={label} aria-pressed={gate===kind} onClick={()=>onGate(kind)}>
      <Icon className="size-5 shrink-0 text-(--flow-selection)"/>
      <span className="flex min-w-0 flex-col gap-1">
        <span className="text-sm font-semibold">{title}</span>
        <span className="text-xs text-muted-foreground">{hint}</span>
      </span>
    </button>;
  }
  function clearDrag() { setDrag(undefined); setOver(undefined); }
  return <div className="flex flex-col items-center">
    {phased && human("idea")}
    {groups.map((group, g) => <Fragment key={g}><div className="team-stage flex" role="group"
      aria-label={`第 ${g + 1} 组${group.length > 1 ? "，同时进行" : ""}`}>
      {group.map(i => {
        const step = team.steps[i], agent = roster.get(step.agentId), rule = step.returnRule;
        const altTargets = rule?.alternateTargets ?? [];
        const altIds = new Set<string>();
        const altWarning = altTargets.some(alt => {
          if (!roles.has(alt.agentId) || alt.agentId === step.agentId || alt.agentId === rule?.agentId) return true;
          if (!alt.condition.trim() || !alt.action.trim() || altIds.has(alt.agentId)) return true;
          altIds.add(alt.agentId);
          return false;
        });
        const warning = !step.title.trim() || !step.instruction.trim() || !agent ||
          Boolean(rule && (!roles.has(rule.agentId) || rule.agentId === step.agentId || altWarning));
        return <div key={i} className={cn("team-step relative flex flex-col", group.length > 1 && "team-step-peer")}>
          {(phased || g > 0) && <span aria-hidden className="team-wire team-wire-in" data-lit={stage === g || stage === g - 1}><i/></span>}
          <button type="button" data-team-node={i} data-warning={warning} aria-pressed={i === selected}
            aria-label={`步骤 ${i+1} ${step.title || "未命名"} · ${roles.get(step.agentId) || "待分配"}`}
            className={cn("team-node flex w-full flex-1 items-center gap-2 rounded-lg border bg-card px-3 py-2 text-left shadow-xs",
              drag === i && "opacity-50")} onClick={() => onSelect(i)}
            draggable={!!onMove}
            onDragStart={e => { e.dataTransfer.effectAllowed = "move"; setDrag(i); }}
            onDragEnd={clearDrag}
            onDragOver={e => {
              if (drag === undefined || drag === i) return;
              e.preventDefault();
              const placement = dropPosition(e);
              if (over?.index !== i || over.placement !== placement) setOver({index:i, placement});
            }}
            onDragLeave={() => { if (over?.index === i) setOver(undefined); }}
            onDrop={e => {
              if (drag === undefined || drag === i) return;
              e.preventDefault();
              onMove?.(drag, i, dropPosition(e));
              clearDrag();
            }}>
            <span className="team-index flex size-6 shrink-0 items-center justify-center rounded-md bg-muted font-mono text-xs">
              {String(i+1).padStart(2, "0")}
            </span>
            <span className="team-node-content flex min-w-0 flex-1 items-center gap-2">
              <span className="line-clamp-2 min-w-0 flex-1 text-sm font-medium leading-snug wrap-anywhere">{step.title || "写下步骤名称"}</span>
              <span className="team-owner flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
                {agent && <AgentAvatar agent={agent} size={24}/>}
                <span className="truncate">{!step.agentId ? "待分配" : !agent ? "成员不可用" : roles.get(step.agentId) || agent.name}</span>
                {group.length > 1 && <span className="team-peer-label flex shrink-0 items-center gap-1"><GitFork className="size-3"/>并行</span>}
                {step.workspaceMode === "isolated" && <span className="shrink-0 rounded bg-muted px-1 py-0.5 font-mono text-[10px]">Worktree</span>}
              </span>
            </span>
            {onMove && <GripVertical className="team-grip size-4 shrink-0 text-muted-foreground"/>}
            {over?.index === i && <span className="team-drop">{placementLabel[over.placement]}</span>}
          </button>
          {rule && <button type="button" aria-label={`第 ${i+1} 步的退回条件`}
            aria-pressed={editingBranch && selected === i} onClick={() => onBranch(i)}
            className="team-branch-path relative flex min-w-0 flex-col items-center gap-1.5 rounded-md pt-3 text-xs focus-visible:outline-ring">
            <span className="team-return-path relative flex w-full min-w-0 flex-col items-center gap-1 rounded-lg border bg-card px-3 py-1.5">
              <span className="flex max-w-full items-center gap-1 font-medium">
                <Undo2 className="size-3.5 shrink-0"/><span className="truncate">{rule.condition || "退回条件"}</span>
              </span>
              <span className="max-w-full font-medium wrap-anywhere">
                退给{roles.get(rule.agentId) || "待选成员"}
                {rule.alternateTargets?.length ? ` 等 ${rule.alternateTargets.length + 1} 路` : ""}
                {" · 最多 "}{rule.maxReturns} 次
              </span>
              <span className="max-w-full text-muted-foreground wrap-anywhere">交回{roles.get(step.agentId) || "本步"}复核</span>
            </span>
            <span className="team-pass-path flex max-w-full items-center gap-1 rounded-full border bg-card px-2 py-1 font-medium">
              <ArrowDown className="size-3.5 shrink-0"/>
              <span className="truncate">{rule.pass || "通过"} · {phased && (group.some(idx => phaseByEnd.has(idx)) || g === groups.length-1) ? "等你验收" : g < groups.length-1 ? "继续" : "完成"}</span>
            </span>
          </button>}
          {(phased || g < groups.length - 1) && <span aria-hidden className="team-wire team-wire-out" data-lit={stage === g || stage === g + 1}/>}
        </div>;
      })}
    </div>
      {(() => {
        const end = group.find(idx => phaseByEnd.has(idx));
        return end !== undefined ? human(end === boundary ? "prototype" : `milestone-${end}`, end) : null;
      })()}
    </Fragment>)}
    {phased && human("release")}
  </div>;
}

export function MemberGraph({ team, roster, selected, onSelect, onManager }: GraphProps & {
  selected: string;
  onSelect: (id: string) => void;
  onManager?: (id: string, managerId: string) => void;
}) {
  const [drag, setDrag] = useState<string>();
  const [over, setOver] = useState<string>();
  const allowed = new Set(drag ? managerCandidates(team.members, drag).map(m => m.agentId) : []);
  const children = reportsByManager(team.members);
  const counts = new Map<string, number>();
  for (const s of team.steps) counts.set(s.agentId,(counts.get(s.agentId) ?? 0)+1);
  const lead = team.members.find(m => m.agentId === team.leadAgentId);
  function clearDrag() { setDrag(undefined); setOver(undefined); }
  function branch(m: TeamMember): ReactNode {
    const id = m.agentId, agent = roster.get(id), reports = children.get(id);
    const leader = id === team.leadAgentId;
    return <div key={id} className="team-branch relative flex items-center">
      <button type="button" data-team-node={id} data-warning={!agent || !m.role.trim()} aria-pressed={id === selected}
        aria-label={`${m.role} · ${agent?.name ?? "成员不可用"}${leader ? " · 负责人" : ""}`}
        className={cn("team-node flex w-48 items-center gap-2 rounded-lg border bg-card p-3 text-left shadow-xs",
          drag === id && "opacity-50")}
        onClick={() => onSelect(id)} draggable={!!onManager && !leader}
        onDragStart={e => { e.dataTransfer.effectAllowed = "move"; setDrag(id); }}
        onDragEnd={clearDrag}
        onDragOver={e => { if (allowed.has(id)) { e.preventDefault(); setOver(id); } }}
        onDragLeave={() => { if (over === id) setOver(undefined); }}
        onDrop={e => {
          if (!drag || !allowed.has(id)) return;
          e.preventDefault();
          onManager?.(drag, id);
          clearDrag();
        }}>
        {agent && <AgentAvatar agent={agent} size={40}/>}
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="line-clamp-2 text-sm font-semibold leading-snug wrap-anywhere">{m.role || "填写岗位"}</span>
          {agent?.name !== m.role && <span className="line-clamp-2 text-xs wrap-anywhere text-muted-foreground">{agent?.name ?? "成员不可用"}</span>}
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            {leader && <><Crown className="size-3"/>负责人 · </>}{counts.get(id) ?? 0} 步{agent?.status === "paused" && " · 已暂停"}
          </span>
        </span>
        {over === id && <span className="team-drop"><CornerDownRight className="size-4"/>向这位成员汇报</span>}
      </button>
      {reports && <div className="team-reports relative flex flex-col">{reports.map(branch)}</div>}
    </div>;
  }
  return lead ? branch(lead) : null;
}
