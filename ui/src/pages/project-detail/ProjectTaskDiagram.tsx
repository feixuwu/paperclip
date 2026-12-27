import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Agent } from "@paperclipai/shared";
import { useQuery } from "@tanstack/react-query";
import { decisionStep, useStepRequests } from "./step-decisions";
import { issuesApi } from "@/api/issues";
import { STEP_GUIDE, stepOwner, stepStatusLabel } from "./project-tasks";
import { ArrowDownLeft, ChevronLeft, ChevronRight, Maximize, Minus, Plus, Search, Workflow } from "lucide-react";
import { StatusIcon } from "@/components/StatusIcon";
import { ToolbarSearch } from "@/components/ToolbarSearch";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn, formatNumber } from "@/lib/utils";
import { projectTaskTitle, type TaskFlowItem } from "@/lib/project-task-flow";
import { resolveTaskStatusPresentation, taskStatusIconProps } from "@/lib/task-status-presentation";
import { taskDiagrams, type DiagramGroup, type DiagramLink, type DiagramNode } from "./task-diagram";

interface Props {
  flow: TaskFlowItem[];
  agents: ReadonlyMap<string, Agent>;
  projectName?: string;
  selected?: string;
  focusId?: string;
  hidden: boolean;
  onSelect: (id: string) => void;
  onCreate: () => void;
}

type Port = { x: number; top: number; bottom: number; level: number };
type Wire = { path: string; kind: DiagramLink["kind"]; active: boolean; heads: string };

// Routes use the rendered button sizes, so labels can wrap and the pane can
// resize without detaching the arrows from their targets.
function diagramWires(canvas: HTMLElement, links: DiagramLink[], activeId: string | undefined) {
  const ports = new Map<string, Port>();
  let gutter = 0;
  for (const button of canvas.querySelectorAll<HTMLElement>("[data-flow-node]")) {
    const layer = button.parentElement!;
    gutter = layer.offsetLeft / 2;
    const top = layer.offsetTop + button.offsetTop;
    const left = layer.offsetLeft + button.offsetLeft;
    ports.set(button.dataset.flowNode!, {
      x: left + button.offsetWidth / 2, top, bottom: top + button.offsetHeight, level: Number(layer.dataset.level),
    });
  }
  const wires: Wire[] = [];
  for (const { from, to, kind } of links) {
    const sources = from.flatMap(id => ports.get(id) ?? []);
    const targets = to.flatMap(id => ports.get(id) ?? []);
    if (!sources.length || !targets.length) continue;
    const active = Boolean(activeId && (from.includes(activeId) || to.includes(activeId)));
    const start = sources[0], end = targets[0];
    const dy = (end.top - start.bottom) / 2;
    const mid = start.bottom + dy;
    let path = "";
    let heads = "";
    if (end.level !== start.level + 1 && sources.length === 1 && targets.length === 1) {
      // Route long and cyclic edges outside intervening rows.
      const y = start.bottom + gutter;
      const dest = end.top - gutter;
      path = `M${start.x} ${start.bottom}V${y}H${gutter}V${dest}H${end.x}V${end.top}`;
    } else {
      const all = [...sources, ...targets];
      const left = Math.min(...all.map(p => p.x)), right = Math.max(...all.map(p => p.x));
      const center = (left + right) / 2;
      for (const port of all) {
        const y = port.level === start.level ? port.bottom : port.top;
        const radius = Math.min(Math.abs(mid - y) / 2, Math.abs(center - port.x) / 2);
        path += `M${port.x} ${y}V${mid + Math.sign(y - mid) * radius}Q${port.x} ${mid} ${port.x + Math.sign(center - port.x) * radius} ${mid}H${center}`;
      }
    }
    for (const port of targets) {
      const size = Math.min((port.bottom - port.top) / 10, Math.abs(dy) / 3);
      heads += `M${port.x - size} ${port.top - size}l${size} ${size}l${size} -${size}`;
    }
    wires.push({ path, heads, kind, active });
  }
  return wires;
}

function TaskPicker({ flow, onSelect, titles }: Pick<Props, "flow" | "onSelect"> & { titles?: ReadonlyMap<string, string> }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const results = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return flow.filter(({ task }) => !term ||
      `${task.identifier} ${task.title} ${titles?.get(task.id) ?? ""}`.toLocaleLowerCase().includes(term)).slice(0, 50);
  }, [flow, query, titles]);
  return (
    <Popover open={open} onOpenChange={next => { setOpen(next); setQuery(""); }}>
      <PopoverTrigger asChild>
        <Button size="icon-sm" variant="ghost" title="查找任务" aria-label="Find task"><Search /></Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="project-task-search w-72 space-y-2 p-2">
        <ToolbarSearch query={query} onQueryChange={setQuery} label="Find task" placeholder="输入任务名称或编号…" />
        <div className="max-h-72 overflow-auto">
          {results.map(({ task }) => (
            <button key={task.id} type="button" onClick={() => { setOpen(false); setQuery(""); onSelect(task.id); }}
              className="flex w-full items-center gap-2 rounded-md p-2 text-left text-sm hover:bg-accent focus-visible:outline-ring">
              <span className="font-mono text-xs text-muted-foreground">{task.identifier}</span>
              <span className="line-clamp-2 min-w-0 wrap-anywhere">{titles?.get(task.id) ?? task.title}</span>
            </button>
          ))}
          {!results.length && <p className="p-2 text-sm text-muted-foreground">没有找到匹配的任务。</p>}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function Step({ node, current, agents, projectName, onPick, guide }: Pick<Props, "agents" | "projectName"> & {
  node: DiagramNode; current: boolean; guide?: string; onPick: (node: DiagramNode) => void;
}) {
  const { task, parallel } = node.item;
  const owner = task.assigneeAgentId ? stepOwner(agents.get(task.assigneeAgentId)?.name) : task.assigneeUserId ? "人工处理" : "还未分配";
  const status = resolveTaskStatusPresentation(task);
  const title = guide || parallel?.detail || projectTaskTitle(task.title, projectName);
  const label = stepStatusLabel(task, agents);
  if (node.decision) {
    const decision = node.decision;
    const result = decision.state === "approved" ? "已批准" : decision.state === "pending" ? "等待确认" : "已退回";
    return (
      <button type="button" data-flow-node={node.id} aria-current={current ? "step" : undefined}
        onClick={() => onPick(node)} title={decision.title}
        className="task-diagram-node flex min-w-0 flex-1 flex-col items-center gap-1 rounded-lg border bg-accent px-3 py-2 text-center hover:border-foreground">
        <span className="text-sm font-semibold">{result} · {decision.at.toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short" })}</span>
        <span className="line-clamp-2 text-xs wrap-anywhere">{decision.title}</span>
      </button>
    );
  }
  return (
    <button type="button" data-flow-node={node.id} data-return={node.returning} aria-current={current ? "step" : undefined}
      aria-label={`${node.returning ? "交回 " : ""}${task.identifier ?? ""} ${title} · ${owner} · ${label}`}
      title={`${task.title} · ${status.ariaLabel}`} onClick={() => onPick(node)}
      className={cn("task-diagram-node flex min-w-0 items-center gap-2 border bg-card px-3 py-2 text-left shadow-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring",
        node.returning ? "max-w-full rounded-full" : "flex-1 rounded-lg",
        !current && "hover:border-foreground/60 hover:bg-accent")}>
      {node.returning ? <>
        <ArrowDownLeft aria-hidden className="size-4 shrink-0" />
        <span className="truncate text-sm font-medium">交回{owner}</span>
        <StatusIcon {...taskStatusIconProps(task)} />
        <span className="shrink-0 text-xs">{label}</span>
      </> : <>
        <StatusIcon {...taskStatusIconProps(task)} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="line-clamp-3 text-sm font-medium leading-snug wrap-anywhere">{title}</span>
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <span className="truncate">{owner} · {label}</span>
            <span className="ml-auto font-mono">{task.identifier}</span>
          </span>
        </span>
      </>}
    </button>
  );
}

const PAGE_SIZE = 60;

function pageLayers(group: DiagramGroup, page: number) {
  const start = page * PAGE_SIZE;
  const layers: DiagramNode[][] = [];
  let offset = 0;
  for (const row of group.layers) {
    if (offset >= start + PAGE_SIZE) break;
    if (offset + row.length > start) layers.push(row.slice(Math.max(0, start - offset), start + PAGE_SIZE - offset));
    offset += row.length;
  }
  return layers;
}

export function ProjectTaskDiagram({ flow, selected, agents, projectName, onSelect, onCreate, focusId, hidden }: Props) {
  const target = selected ?? focusId;
  // One read for the dispatcher of the visible branch, never one per node.
  const root = useMemo(() => {
    const index = target ? flow.findIndex(item => item.task.id === target) : 0;
    let start = Math.max(0, index);
    while (start > 0 && flow[start].depth > 0) start--;
    return flow[start];
  }, [flow, target]);
  const dispatcher = root?.total ? root.task.id : undefined;
  const { interactions, approvals } = useStepRequests(root?.task.companyId ?? "", dispatcher);
  const decision = useMemo(() => dispatcher ? decisionStep(dispatcher, interactions, approvals,
    flow.filter(item => item.parent?.id === dispatcher).map(item => item.task)) : undefined,
    [dispatcher, interactions, approvals, flow]);
  const { groups, groupFor } = useMemo(() => taskDiagrams(flow, decision), [flow, decision]);
  const index = groupFor.get(target ?? "") ?? 0;
  const group = groups[index];
  const [lastPick, setLastPick] = useState<string>();
  const nodes = useMemo(() => group?.layers.flat() ?? [], [group]);
  // Opening the dispatcher's task should show the handoff instead of scrolling
  // to its original brief, which can be several screens above the new work.
  const activeId = nodes.find(n => n.id === lastPick && n.item.task.id === target)?.id
    ?? nodes.find(n => n.decision && n.item.task.id === target)?.id ?? target;
  const page = Math.max(0, Math.floor(nodes.findIndex(n => n.id === activeId) / PAGE_SIZE));
  const layers = useMemo(() => group ? pageLayers(group, page) : [], [group, page]);
  const ids = useMemo(() => [...new Set(layers.flat().map(node => node.item.task.id))], [layers]);
  const company = flow[0]?.task.companyId;
  const guides = useQuery({
    queryKey: ["issues", "step-guides", company, ids],
    queryFn: ({ signal }) => issuesApi.documentSummariesByKey(company, ids, STEP_GUIDE, { signal }),
    enabled: Boolean(company && ids.length && !hidden),
    retry: false,
    select: batch => new Map(batch.items.flatMap(({ issueId, document }) => document?.title &&
      document.companyId === company && document.issueId === issueId && document.key === STEP_GUIDE
      ? [[issueId, document.title] as const] : [])),
  });
  const [wires, setWires] = useState<Wire[]>([]);
  const [zoom, setZoom] = useState<number | null>(null);
  const [fit, setFit] = useState(1);
  const [canvasWidth, setCanvasWidth] = useState<number>();
  const canvas = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const scale = zoom ?? Math.max(0.84, fit);
  useLayoutEffect(() => {
    const el = canvas.current, view = viewport.current;
    if (!el || !view || !group || hidden) return;
    function measure() {
      if (!el || !view) return;
      setWires(diagramWires(el, group.links, activeId));
      if (el.offsetHeight && el.offsetWidth && view.clientWidth && view.clientHeight) {
        // Keep the unscaled layout stable while zooming, including line wraps.
        setCanvasWidth(view.clientWidth);
        const ratio = Math.min(1, view.clientHeight / el.offsetHeight, view.clientWidth / el.offsetWidth);
        setFit(Math.floor(ratio * 100) / 100);
      }
    }
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(view);
    return () => observer.disconnect();
  }, [group, layers, activeId, scale, canvasWidth, hidden, guides.dataUpdatedAt]);
  useLayoutEffect(() => {
    const view = viewport.current;
    if (!view || hidden) return;
    const node = view.querySelector<HTMLElement>('[aria-current="step"]');
    if (!node) return;
    const bounds = view.getBoundingClientRect(), rect = node.getBoundingClientRect();
    if (rect.top < bounds.top || rect.bottom > bounds.bottom) view.scrollTop += rect.top - bounds.top - (bounds.height - rect.height) / 2;
    if (rect.left < bounds.left || rect.right > bounds.right) view.scrollLeft += rect.left - bounds.left - (bounds.width - rect.width) / 2;
  }, [activeId, layers, scale, hidden, canvasWidth]);
  if (!group) return null;
  function pick(node: DiagramNode) {
    setLastPick(node.id);
    onSelect(node.item.task.id);
  }
  return (
    <section aria-label="Task flow diagram" className={cn("task-diagram-body flex min-w-0 flex-1 flex-col md:basis-7/12 md:border-r", hidden && "hidden")}>
      <div className="flex flex-wrap items-center justify-between gap-1 border-b px-2 py-2">
        <div className="flex items-center gap-1">
          <Workflow className="mx-1 size-4 text-muted-foreground" />
          {groups.length > 1 && <Button type="button" size="icon-sm" variant="ghost" aria-label="Previous flow"
            disabled={!index} onClick={() => pick(groups[index-1].layers[0][0])}><ChevronLeft /></Button>}
          <span className="text-xs font-medium tabular-nums">{groups.length > 1
            ? `${index + 1} / ${formatNumber(groups.length)}`
            : `共 ${formatNumber(group.count)} 个任务`}</span>
          {groups.length > 1 && <Button type="button" size="icon-sm" variant="ghost" aria-label="Next flow"
            disabled={index === groups.length - 1} onClick={() => pick(groups[index+1].layers[0][0])}><ChevronRight /></Button>}
          <TaskPicker flow={flow} titles={guides.data} onSelect={id => { setLastPick(undefined); onSelect(id); }} />
        </div>
        <div className="flex items-center gap-0.5">
          <Button size="icon-sm" variant="ghost" aria-label="Zoom out" disabled={scale <= 0.5}
            onClick={() => setZoom(Math.max(0.5, scale - 0.1))}><Minus /></Button>
          <button className="w-10 text-xs tabular-nums" type="button" title="Actual size" onClick={() => setZoom(1)}>{Math.round(scale * 100)}%</button>
          <Button size="icon-sm" variant="ghost" aria-label="Zoom in" disabled={scale >= 1.5}
            onClick={() => setZoom(Math.min(1.5, scale + 0.1))}><Plus /></Button>
          <Button size="icon-sm" variant="ghost" title="显示完整流程" aria-label="Fit diagram" onClick={() => setZoom(Math.max(0.5, fit))}><Maximize /></Button>
          <Button variant="outline" size="sm" className="ml-1" aria-label="New task" onClick={onCreate}><Plus /><span className="hidden lg:inline">新建任务</span></Button>
        </div>
      </div>
      {guides.isError && <p role="alert" className="p-2 text-sm text-muted-foreground">步骤解读暂时无法加载，当前显示原始标题。 <button className="underline" onClick={() => void guides.refetch()}>重试</button></p>}
      <div ref={viewport} className="task-diagram-viewport min-h-0 flex-1 overflow-auto">
        <div ref={canvas} style={{ zoom: scale, width: canvasWidth }} className="task-diagram-canvas relative mx-auto flex w-full flex-col gap-8 px-4 py-4">
          <svg aria-hidden="true" width="100%" height="100%" className="pointer-events-none absolute inset-0">
            {wires.map(({ path, heads, active, kind }, i) => (
              <g key={i} className="task-diagram-wire" data-kind={kind} data-active={active}>
                <path d={path} /><path d={heads} />
              </g>
            ))}
          </svg>
          {layers.map((row, i) => {
            const parallel = row[0].item.parallel;
            const grouped = parallel && row.every(node => node.item.task.originRunId === row[0].item.task.originRunId);
            return (
              <div key={row[0].id} data-level={i} className="task-diagram-layer relative flex justify-center gap-4">
                {grouped && <span className="task-diagram-label absolute -top-4 left-1/2 max-w-full -translate-x-1/2 -translate-y-1/2 truncate rounded-full border px-2 text-xs font-medium">
                  {parallel.heading ? projectTaskTitle(parallel.heading, projectName).replace(/^Round (\d+)\s*/i, "第 $1 轮") : "同时进行"}
                </span>}
                {row.map(node => <Step key={node.id} node={node} agents={agents} projectName={projectName}
                  current={node.id === activeId} guide={guides.data?.get(node.item.task.id)} onPick={pick} />)}
              </div>
            );
          })}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 border-t px-3 py-2 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5"><span className="w-5 border-t border-current" />派发、依赖或交回</span>
        <span className="flex items-center gap-1.5"><span className="w-5 border-t border-dashed border-current" />按实际执行时间先后排列</span>
        {nodes.length > PAGE_SIZE && <span className="flex items-center gap-1">
          <Button size="icon-sm" variant="ghost" aria-label="Previous steps" disabled={!page}
            onClick={() => pick(nodes[(page-1)*PAGE_SIZE])}><ChevronLeft /></Button>
          {page + 1} / {Math.ceil(nodes.length / PAGE_SIZE)}
          <Button size="icon-sm" variant="ghost" aria-label="Next steps" disabled={(page+1)*PAGE_SIZE >= nodes.length}
            onClick={() => pick(nodes[(page+1)*PAGE_SIZE])}><ChevronRight /></Button>
        </span>}
      </div>
    </section>
  );
}
