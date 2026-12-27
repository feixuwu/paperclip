import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import type { Agent } from "@paperclipai/shared";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Check, ChevronDown, ChevronLeft, ChevronRight, GitFork, GitMerge, Plus } from "lucide-react";
import { issuesApi } from "@/api/issues";
import { queryKeys } from "@/lib/queryKeys";
import { useLocation, useNavigate, useSearchParams } from "@/lib/router";
import { useSidebar } from "@/context/SidebarContext";
import { useDialogActions } from "@/context/DialogContext";
import { taskStatusIconProps } from "@/lib/task-status-presentation";
import { cn, formatNumber } from "@/lib/utils";
import { StatusIcon } from "@/components/StatusIcon";
import { EmptyState } from "@/components/EmptyState";
import { PageSkeleton } from "@/components/PageSkeleton";
import { QueryErrorState, useQueryView } from "@/components/QueryView";
import { ToolbarSearch } from "@/components/ToolbarSearch";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ProjectTaskDetail } from "./ProjectTaskDetail";
import { ProjectTaskDiagram } from "./ProjectTaskDiagram";
import { projectReadingTarget, projectTaskRows, stepOwner, stepStatusLabel, type ProjectTaskRow } from "./project-tasks";
import { focusLabel, projectProgress } from "../teams/project-progress";
import { StepDocument } from "./StepDocument";
import { buildTaskFlow, projectTaskTitle, visibleTaskFlow, type TaskFlowItem } from "@/lib/project-task-flow";

const PAGE_SIZE = 50;

function CompletedTasks({ issues, count, total, onSelect }: {
  issues: ProjectTaskRow[]; count: number; total: number; onSelect: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const done = useMemo(() => {
    if (!open) return [];
    const term = query.trim().toLowerCase();
    return issues.filter(t => t.status === "done" && (!term || `${t.title} ${t.identifier}`.toLowerCase().includes(term)))
      .sort((a, b) => new Date(b.completedAt ?? 0).getTime() - new Date(a.completedAt ?? 0).getTime());
  }, [issues, open, query]);
  return <Popover open={open} onOpenChange={next => { setOpen(next); setQuery(""); }}>
    <PopoverTrigger asChild>
      <Button variant="ghost" size="sm" className="tabular-nums" title="查看已完成的任务和交付">
        已完成 {count} / {total}<ChevronDown />
      </Button>
    </PopoverTrigger>
    <PopoverContent className="w-80 space-y-2 p-2" align="start">
      <p className="px-2 pt-1 text-sm font-medium">选择一步，查看交付和执行记录</p>
      <ToolbarSearch label="搜索已完成的任务" placeholder="输入任务名称或编号…" query={query} onQueryChange={setQuery} />
      <div className="max-h-72 overflow-y-auto">
        {done.slice(0, PAGE_SIZE).map(t =>
          <button type="button" key={t.id} onClick={() => { setOpen(false); onSelect(t.id); }}
            className="block w-full space-y-1 rounded-md p-2 text-left text-sm hover:bg-accent">
            <span className="line-clamp-2 wrap-anywhere">{t.title}</span>
            <span className="block text-xs text-muted-foreground">{t.identifier}
              {t.completedAt && ` · ${new Date(t.completedAt).toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short" })}`}
            </span>
          </button>)}
        {!done.length && <p className="p-2 text-sm text-muted-foreground">没有找到相关任务。</p>}
        {done.length > PAGE_SIZE && <p className="p-2 text-xs text-muted-foreground">仅显示最近 {PAGE_SIZE} 项，可搜索更早的记录。</p>}
      </div>
    </PopoverContent>
  </Popover>;
}

interface ProjectTasksProps {
  companyId: string;
  projectId: string;
  projectName?: string;
  diagram?: boolean;
  defaultAgentId?: string;
  agents?: Agent[];
  liveIssueIds: ReadonlySet<string>;
  paused: boolean;
}

export function ProjectTasks(props: ProjectTasksProps) {
  const { companyId, projectId } = props;
  const [params, setParams] = useSearchParams();
  const beforeArchive = useRef<URLSearchParams | null>(null);
  const { openNewIssue } = useDialogActions();
  const query = useQuery({
    queryKey: [...queryKeys.issues.listByProject(companyId, projectId), "task-index"],
    queryFn: ({ signal }) => issuesApi.listAllCompact(companyId, {
      projectId, projection: "index", inboxArchive: "include", includeBlockedBy: true, includeBlockedInboxAttention: true,
      includeAgentCreatedTasks: true, includeRoutineExecutions: true,
    }, { signal }),
  });
  const view = useQueryView(query);
  const split = useMemo(() => {
    const current: ProjectTaskRow[] = [], archived: ProjectTaskRow[] = [];
    for (const task of query.data ?? []) {
      if (task.companyId !== companyId || task.projectId !== projectId) continue;
      (task.isArchivedForMe ? archived : current).push(task);
    }
    return { current, archived, stats: projectProgress(current, companyId).get(projectId) };
  }, [query.data, companyId, projectId]);
  const past = params.get("history") === "archived" || (params.has("task") && split.archived.some(t => t.id === params.get("task")));
  const tasks = past ? split.archived : split.current;
  const { stats } = split;
  const focus = stats?.focus;
  const latest = stats?.latest;
  const following = !!props.diagram && !past && params.get("follow") === "1" && !params.has("document");
  const followTarget = (focus ?? latest)?.id;
  function toggleFollowing() {
    const next = new URLSearchParams(params);
    if (following) {
      next.delete("follow");
      if (followTarget) next.set("task", followTarget);
    } else {
      next.set("follow", "1");
      next.delete("task");
      next.delete("document");
      next.delete("revision");
    }
    setParams(next, { replace: true, preventScrollReset: true });
  }
  const shortcuts = focus ? [focus, ...stats.active.filter(t => t.id !== focus.id)].slice(0, 3) : [];
  const name = (id: string | null) => stepOwner(props.agents?.find(a => a.id === id)?.name);
  function openStep(id: string) {
    const next = new URLSearchParams(params);
    next.delete("follow");
    next.set("view", "flow");
    next.set("task", id);
    next.delete("document");
    next.delete("revision");
    setParams(next, { preventScrollReset: true });
  }
  function toggleArchive() {
    const next = new URLSearchParams(params);
    next.delete("follow");
    next.delete("task");
    next.delete("document");
    next.delete("revision");
    if (past) {
      next.delete("history");
      if (beforeArchive.current?.get("follow") === "1") next.set("follow", "1");
      const id = beforeArchive.current?.get("task");
      if (id && split.current.some(t => t.id === id)) {
        next.set("task", id);
        const doc = beforeArchive.current?.get("document");
        if (doc) next.set("document", doc);
        const revision = beforeArchive.current?.get("revision");
        if (doc && revision) next.set("revision", revision);
      }
    } else {
      beforeArchive.current = new URLSearchParams(params);
      next.set("history", "archived");
    }
    setParams(next, { preventScrollReset: true });
  }
  const createTask = () => openNewIssue({ projectId, assigneeAgentId: props.defaultAgentId });
  if (view.kind === "error") return (
    <QueryErrorState error={view.error} action="load project tasks" onRetry={view.retry} retrying={view.isFetching} />
  );
  if (!query.data) return <PageSkeleton variant="list" />;
  return <>
    {(past || split.archived.length > 0 || (props.diagram && stats)) && <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
      {past ? <span>已归档的任务和交付记录</span> : <>
        {props.diagram && stats?.done ? <CompletedTasks issues={tasks} count={stats.done} total={stats.total} onSelect={openStep} /> :
          <span className="mr-1 tabular-nums">{stats ? `已完成 ${stats.done} / ${stats.total}` : "还没有新任务"}</span>}
        {props.diagram && (focus || following) && <Button size="sm" variant={following ? "default" : "outline"}
          aria-label="跟随执行进度" aria-pressed={following} onClick={toggleFollowing}
          title="交接后自动选中下一步。手动查看步骤时停止跟随，不影响团队运行。">
          {following ? "正在跟随进度" : "跟随执行进度"}
        </Button>}
        {props.diagram && shortcuts.map(step => <Button key={step.id} size="sm" variant="outline" title={step.title}
          className="max-w-full aria-pressed:border-primary aria-pressed:bg-accent" aria-pressed={(following ? followTarget : params.get("task")) === step.id}
          onClick={() => openStep(step.id)}>
          <span className="truncate">{focusLabel(step)}{step.assigneeAgentId && ` · ${name(step.assigneeAgentId)}`}</span>
        </Button>)}
        {props.diagram && stats && stats.active.length > shortcuts.length &&
          <span className="text-xs">另有 {stats.active.length - shortcuts.length} 项，可在图中查看</span>}
        {props.diagram && latest && <Button size="sm" variant="ghost" title={latest.title} onClick={() => openStep(latest.id)}>
          最近完成{latest.assigneeAgentId && ` · ${name(latest.assigneeAgentId)}`}
        </Button>}
      </>}
      {(past || split.archived.length > 0) && <Button className="ml-auto" size="sm" variant="ghost" onClick={toggleArchive}>
        {past ? "返回当前任务" : `查看归档（${split.archived.length}）`}
      </Button>}
    </div>}
    {tasks.length ? <TaskBrowser key={past ? "past" : "active"} {...props} issues={tasks}
      followingId={following ? followTarget : undefined}
      focusId={!past && props.diagram ? focus?.id : undefined} createTask={createTask} /> :
      <EmptyState title={past ? "暂无归档" : "项目还没有新任务"} message={past ? "在这里查看历史任务。" : "分配团队后，可以从上方发起整套流程，也可以单独创建一条任务。"}
        action="新建单个任务" onAction={createTask} />}
  </>;
}

function TaskBrowser({ companyId, projectId, projectName, issues, agents, liveIssueIds, paused, createTask, diagram, focusId, followingId }:
  ProjectTasksProps & { issues: ProjectTaskRow[]; createTask: () => void; focusId?: string; followingId?: string }) {
  const { isMobile } = useSidebar();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const docKey = params.get("document");
  const canReturn = location.state?.readingProject === projectId;
  const reader = useRef<HTMLElement>(null);
  const positions = useRef(new Map<string, { top: number; expanded: boolean[] }>());
  useLayoutEffect(() => {
    const el = reader.current;
    const saved = positions.current.get(location.key);
    if (!el || !saved) return;
    el.querySelectorAll<HTMLDetailsElement>("details[data-step-source]").forEach((section, i) => {
      section.open = Boolean(saved.expanded[i]);
    });
    el.scrollTop = saved.top;
  }, [location.key]);
  const [search, setSearch] = useState("");
  const [mobilePage, setMobilePage] = useState(0);
  const [lastStep, setLastStep] = useState<string>();
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const selectedRow = useRef<HTMLButtonElement>(null);
  const agentById = useMemo(() => new Map(agents?.map(agent => [agent.id, agent])), [agents]);
  const flow = useMemo(() => buildTaskFlow(projectTaskRows(issues, companyId, projectId, "")), [issues, companyId, projectId]);
  const byId = useMemo(() => new Map(flow.map(item => [item.task.id, item])), [flow]);
  const refs = useMemo(() => {
    const ids = new Map<string, string>();
    for (const { task } of flow) {
      ids.set(task.id.toLowerCase(), task.id);
      if (task.identifier) ids.set(task.identifier.toLowerCase(), task.id);
    }
    return ids;
  }, [flow]);
  const rows = useMemo(() => diagram ? flow : visibleTaskFlow(flow, search, collapsed), [diagram, flow, search, collapsed]);
  // New scheduled tasks can arrive while an operator edits the first row.
  // Keep that task selected across refreshes, even before the first click.
  const [initialId] = useState(focusId ?? rows[0]?.task.id);
  const selectedId = followingId ?? params.get("task") ?? (isMobile ? null : initialId);
  const selectedIndex = useMemo(() => selectedId ? rows.findIndex(item => item.task.id === selectedId) : -1, [rows, selectedId]);
  const selected = rows[selectedIndex]?.task;
  const lastPage = Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1);
  const page = selected ? Math.floor(selectedIndex / PAGE_SIZE) : Math.min(mobilePage, lastPage);
  const start = page * PAGE_SIZE;
  function select(id: string | null, reading?: { key?: string; revision?: string }) {
    if (reading && reader.current) {
      const history = positions.current;
      if (history.size >= 40) history.delete(history.keys().next().value!);
      history.set(location.key, {
        top: reader.current.scrollTop,
        expanded: Array.from(reader.current.querySelectorAll<HTMLDetailsElement>("details[data-step-source]"), el => el.open),
      });
    }
    const next = new URLSearchParams(params);
    next.delete("follow");
    if (reading?.key) next.set("document", reading.key);
    else next.delete("document");
    if (reading?.revision) next.set("revision", reading.revision);
    else next.delete("revision");
    if (id) {
      next.set("task", id);
      setLastStep(id);
      if (collapsed.size) {
        const updated = new Set(collapsed);
        let parent = byId.get(id)?.parent;
        while (parent) {
          updated.delete(parent.id);
          parent = byId.get(parent.id)?.parent;
        }
        setCollapsed(updated);
      }
    }
    else next.delete("task");
    setParams(next, { replace: !reading && (!isMobile || !id), preventScrollReset: true,
      state: reading ? { readingProject: projectId } : null });
  }
  useEffect(() => {
    if (selectedId && !isMobile) selectedRow.current?.scrollIntoView?.({ block: "nearest" });
  }, [selectedId, isMobile, selectedIndex]);

  function changePage(next: number) {
    if (isMobile) setMobilePage(next);
    else select(rows[next * PAGE_SIZE]!.task.id);
  }

  function toggle(item: TaskFlowItem) {
    const next = new Set(collapsed);
    if (!next.delete(item.task.id)) {
      let parent = rows[selectedIndex]?.parent;
      while (parent && parent.id !== item.task.id) parent = byId.get(parent.id)?.parent ?? null;
      if (parent) select(item.task.id);
      next.add(item.task.id);
    }
    setCollapsed(next);
  }

  function follow(id: string) {
    setSearch("");
    select(id);
  }

  function readLink(event: MouseEvent<HTMLElement>) {
    if (!selected || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const link = event.target instanceof Element && event.target.closest<HTMLAnchorElement>("a[href]");
    if (!link || link.hasAttribute("download") || link.hasAttribute("data-open-separately")) return;
    const href = link.getAttribute("href")!;
    const target = projectReadingTarget(href, new URL(window.location.origin + location.pathname + location.search), selected.id, refs);
    if (target) {
      event.preventDefault();
      event.stopPropagation();
      setSearch("");
      select(target.id, { key: target.key, revision: target.revision });
    } else if (!href.startsWith("#") && /^https?:$/.test(link.protocol)) {
      // Other projects, individual runs and external sites need their own viewer.
      event.preventDefault();
      event.stopPropagation();
      window.open(link.href, "_blank", "noopener,noreferrer");
    }
  }

  return (
    <Card className={cn("min-w-0 gap-0 overflow-hidden p-0 md:flex-row", diagram && "task-diagram-panel")}>
      {diagram && (
        <ProjectTaskDiagram flow={flow} selected={selected?.id} focusId={lastStep} hidden={isMobile && Boolean(selected)} agents={agentById}
          projectName={projectName} onSelect={follow} onCreate={createTask} />
      )}
      {!diagram && (!isMobile || !selected) && (
        <section aria-label="Project tasks" className="min-w-0 flex-1 md:max-w-md md:basis-2/5 md:border-r">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3">
            <h3 className="text-sm font-medium">任务树 <span className="ml-1 text-muted-foreground">{formatNumber(flow.length)}</span></h3>
            <Button size="sm" variant="outline" onClick={createTask}><Plus /> 新建任务</Button>
          </div>
          <div className="project-task-search px-4 py-3">
            <ToolbarSearch label="Search project tasks" placeholder="输入任务名称或编号…" query={search}
              onQueryChange={value => { setSearch(value); setMobilePage(0); }} />
          </div>
          <div className="border-t md:max-h-192 md:overflow-y-auto">
            {rows.slice(start, start + PAGE_SIZE).map((item, offset) => {
              const { task, depth, total, done, parallel } = item;
              const current = task.id === selected?.id;
              const folded = collapsed.has(task.id) && !search.trim();
              const owner = task.assigneeAgentId ? stepOwner(agentById.get(task.assigneeAgentId)?.name)
                : task.assigneeUserId ? "人工处理" : "尚未分配";
              const title = (!search.trim() && parallel?.detail) || projectTaskTitle(task.title, projectName);
              const split = parallel && !search.trim() && (parallel.index === 0 || offset === 0);
              const dependencies = task.blockedBy?.filter(dep => byId.has(dep.id)) ?? [];
              const showToggle = total > 0 && !search.trim();
              const level = Math.min(depth, 3);
              const rails = Array.from({ length: level }, (_, n) => (
                <span key={n} aria-hidden className="relative w-6 shrink-0">
                  <span className="absolute inset-y-0 left-3 border-l" />
                  {n + 1 === level && <span className="absolute top-5 left-3 w-3 border-t" />}
                </span>
              ));
              return (
                <div key={task.id} className={cn(!depth && offset > 0 && "border-t")}>
                  {split && (
                    <div className="flex border-l-4 border-transparent pl-6 pr-3">
                      {rails}
                      <div className="flex min-w-0 flex-1 items-center gap-2 border-t py-2 pl-1 text-xs">
                        {parallel.heading && <span className="truncate font-semibold">{projectTaskTitle(parallel.heading, projectName)}</span>}
                        <span className="ml-auto flex shrink-0 items-center gap-1 text-muted-foreground">
                          <GitFork className="size-3.5" /> {parallel.size} 个并行任务
                        </span>
                      </div>
                    </div>
                  )}
                  <div className={cn("relative flex items-stretch border-l-4 transition-colors",
                    current ? "border-l-primary bg-accent text-accent-foreground" : "border-l-transparent hover:bg-accent/50",
                    depth === 0 && total && !current && "bg-muted/40", (level || total) && "pl-6")}>
                    {rails}
                    {showToggle && (
                      <button type="button" aria-expanded={!folded} aria-label={`${folded ? "Expand" : "Collapse"} subtasks of ${task.identifier ?? title}`}
                        onClick={() => toggle(item)}
                        className={cn("absolute top-2 flex size-6 items-center justify-center rounded-md hover:bg-muted focus-visible:outline-ring",
                          ["left-0", "left-6", "left-12", "left-18"][level], depth > 0 && (current ? "bg-accent" : "bg-card"))}>
                        {folded ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
                      </button>
                    )}
                    <button type="button" ref={current ? selectedRow : undefined}
                      aria-current={current ? "true" : undefined} onClick={() => select(task.id)}
                      title={task.title}
                      className={cn("flex min-w-0 flex-1 items-start gap-2 py-2.5 pr-3 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                        !depth && !total ? "pl-3" : "pl-1")}>
                      <span className="mt-0.5 shrink-0"><StatusIcon {...taskStatusIconProps(task)} /></span>
                      <span className="min-w-0 flex-1 space-y-1">
                        <span className={cn("line-clamp-2 text-sm wrap-anywhere", total ? "font-semibold" : "font-medium")}>{title}</span>
                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                          <span className="shrink-0 font-mono">{task.identifier}</span>
                          <span className="truncate">{owner}</span>
                          {dependencies.length > 0 && <span className="inline-flex items-center gap-1"
                            title={`Depends on ${dependencies.map(dep => dep.identifier ?? dep.title).join(", ")}`}>
                            <GitMerge className="size-3.5" /><span className="sr-only">Depends on</span>
                            <span className="font-mono">{dependencies.slice(0, 2).map(dep => {
                              const number = byId.get(dep.id)?.task.issueNumber;
                              return number ? `#${number}` : dep.identifier;
                            }).join(", ")}{dependencies.length > 2 && ` +${dependencies.length - 2}`}</span>
                          </span>}
                          {total > 0 && <span className="ml-auto shrink-0 tabular-nums">已完成 {done}/{total}</span>}
                          {task.status !== "done" && <span className="shrink-0">{stepStatusLabel(task, agentById)}</span>}
                        </span>
                      </span>
                      {current && <Check aria-hidden className="mt-0.5 size-4 shrink-0" />}
                    </button>
                  </div>
                </div>
              );
            })}
            {!rows.length && <p className="p-4 text-sm text-muted-foreground">没有匹配的任务。</p>}
          </div>
          {lastPage > 0 && (
            <div className="flex items-center justify-between gap-2 border-t px-3 py-2">
              <Button size="icon-sm" variant="ghost" aria-label="Previous tasks" disabled={!page} onClick={() => changePage(page - 1)}><ChevronLeft /></Button>
              <span className="text-xs tabular-nums text-muted-foreground">{page + 1} / {lastPage + 1}</span>
              <Button size="icon-sm" variant="ghost" aria-label="Next tasks" disabled={page === lastPage} onClick={() => changePage(page + 1)}><ChevronRight /></Button>
            </div>
          )}
        </section>
      )}
      {selected ? (
        <section ref={reader} key={selected.id + (docKey ?? "")} aria-label="Selected task" onClickCapture={readLink}
          className={cn("min-w-0 flex-1 p-4 md:p-5",
          diagram ? "md:basis-5/12 md:overflow-y-auto" : "md:basis-3/5")}>
          {(canReturn || docKey || isMobile) && <div className="sticky top-0 z-10 mb-3 flex flex-wrap gap-1 bg-card py-1">
            {canReturn && <Button size="sm" variant="ghost" onClick={() => navigate(-1)}><ArrowLeft />返回上一页</Button>}
            {docKey && <Button size="sm" variant="outline" onClick={() => follow(selected.id)}>查看这一步</Button>}
            {isMobile && <Button size="sm" variant="ghost" onClick={() => {
              setMobilePage(page); setLastStep(selected.id); select(null);
            }}><ArrowLeft />{diagram ? "返回流转图" : "返回任务列表"}</Button>}
          </div>}
          {docKey ? <StepDocument task={selected} docKey={docKey} revision={params.get("revision")}
            inspector={{ agents: agentById, flow: byId, live: liveIssueIds.has(selected.id), onFollow: id => select(id, {}) }} /> :
            <ProjectTaskDetail row={selected} agents={agentById} live={liveIssueIds.has(selected.id)}
              onBeginEdit={followingId ? () => select(selected.id) : undefined}
              paused={paused} onRename={() => setSearch("")} flow={byId} onFollow={id => { setSearch(""); select(id, {}); }} />}
        </section>
      ) : !isMobile && (
        <div className="flex flex-1 items-center justify-center p-5 text-sm text-muted-foreground">
          {rows.length ? "选择一步，查看指令、交付和执行记录。" : "换个任务名称或编号试试。"}
        </div>
      )}
    </Card>
  );
}
