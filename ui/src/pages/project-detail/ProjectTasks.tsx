import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import type { Agent } from "@paperclipai/shared";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Check, ChevronDown, ChevronLeft, ChevronRight, GitFork, GitMerge, Plus } from "lucide-react";
import { issuesApi } from "@/api/issues";
import { queryKeys } from "@/lib/queryKeys";
import { useLocation, useNavigate, useSearchParams } from "@/lib/router";
import { useSidebar } from "@/context/SidebarContext";
import { useDialogActions } from "@/context/DialogContext";
import { resolveTaskStatusPresentation, taskStatusIconProps } from "@/lib/task-status-presentation";
import { cn, formatNumber } from "@/lib/utils";
import { StatusIcon } from "@/components/StatusIcon";
import { EmptyState } from "@/components/EmptyState";
import { PageSkeleton } from "@/components/PageSkeleton";
import { QueryErrorState, useQueryView } from "@/components/QueryView";
import { ToolbarSearch } from "@/components/ToolbarSearch";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ProjectTaskDetail } from "./ProjectTaskDetail";
import { ProjectTaskDiagram } from "./ProjectTaskDiagram";
import { projectReadingTarget, projectTaskRows, type ProjectTaskRow } from "./project-tasks";
import { StepDocument } from "./StepDocument";
import { buildTaskFlow, projectTaskTitle, visibleTaskFlow, type TaskFlowItem } from "@/lib/project-task-flow";

const PAGE_SIZE = 50;

interface ProjectTasksProps {
  companyId: string;
  projectId: string;
  projectName?: string;
  diagram?: boolean;
  agents?: Agent[];
  liveIssueIds: ReadonlySet<string>;
  paused: boolean;
}

export function ProjectTasks(props: ProjectTasksProps) {
  const { companyId, projectId } = props;
  const { openNewIssue } = useDialogActions();
  const query = useQuery({
    queryKey: [...queryKeys.issues.listByProject(companyId, projectId), "task-index"],
    queryFn: ({ signal }) => issuesApi.listAllCompact(companyId, {
      projectId, projection: "index", includeBlockedBy: true, includeAgentCreatedTasks: true, includeRoutineExecutions: true,
    }, { signal }),
  });
  const view = useQueryView(query);
  const createTask = () => openNewIssue({ projectId });
  if (view.kind === "error") return (
    <QueryErrorState error={view.error} action="load project tasks" onRetry={view.retry} retrying={view.isFetching} />
  );
  if (!query.data) return <PageSkeleton variant="list" />;
  if (!query.data.length) return (
    <EmptyState title="No tasks yet" message="Create a task to add instructions and assign an agent."
      action="New task" onAction={createTask} />
  );
  return <TaskBrowser {...props} issues={query.data} createTask={createTask} />;
}

function TaskBrowser({ companyId, projectId, projectName, issues, agents, liveIssueIds, paused, createTask, diagram }:
  ProjectTasksProps & { issues: ProjectTaskRow[]; createTask: () => void }) {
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
  const [initialId] = useState(rows[0]?.task.id);
  const selectedId = params.get("task") ?? (isMobile ? null : initialId);
  const selectedIndex = useMemo(() => selectedId ? rows.findIndex(item => item.task.id === selectedId) : -1, [rows, selectedId]);
  const selected = rows[selectedIndex]?.task;
  const lastPage = Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1);
  const page = selected ? Math.floor(selectedIndex / PAGE_SIZE) : Math.min(mobilePage, lastPage);
  const start = page * PAGE_SIZE;
  function select(id: string | null, reading?: { key?: string }) {
    if (reading && reader.current) {
      const history = positions.current;
      if (history.size >= 40) history.delete(history.keys().next().value!);
      history.set(location.key, {
        top: reader.current.scrollTop,
        expanded: Array.from(reader.current.querySelectorAll<HTMLDetailsElement>("details[data-step-source]"), el => el.open),
      });
    }
    const next = new URLSearchParams(params);
    if (reading?.key) next.set("document", reading.key);
    else next.delete("document");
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
      select(target.id, { key: target.key });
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
            <h3 className="text-sm font-medium">Task flow <span className="ml-1 text-muted-foreground">{formatNumber(flow.length)}</span></h3>
            <Button size="sm" variant="outline" onClick={createTask}><Plus /> New task</Button>
          </div>
          <div className="project-task-search px-4 py-3">
            <ToolbarSearch label="Search project tasks" placeholder="Search by title or ID…" query={search}
              onQueryChange={value => { setSearch(value); setMobilePage(0); }} />
          </div>
          <div className="border-t md:max-h-192 md:overflow-y-auto">
            {rows.slice(start, start + PAGE_SIZE).map((item, offset) => {
              const { task, depth, total, done, parallel } = item;
              const current = task.id === selected?.id;
              const folded = collapsed.has(task.id) && !search.trim();
              const owner = task.assigneeAgentId ? agentById.get(task.assigneeAgentId)?.name ?? "Agent"
                : task.assigneeUserId ? "Person" : "Unassigned";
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
                          <GitFork className="size-3.5" /> Parallel · {parallel.size} tasks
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
                          {total > 0 && <span className="ml-auto shrink-0 tabular-nums">{done}/{total} done</span>}
                          {task.status !== "done" && <span className="shrink-0">{resolveTaskStatusPresentation(task).label}</span>}
                        </span>
                      </span>
                      {current && <Check aria-hidden className="mt-0.5 size-4 shrink-0" />}
                    </button>
                  </div>
                </div>
              );
            })}
            {!rows.length && <p className="p-4 text-sm text-muted-foreground">No matching tasks.</p>}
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
          {docKey ? <StepDocument task={selected} docKey={docKey} /> :
            <ProjectTaskDetail row={selected} agents={agentById} live={liveIssueIds.has(selected.id)}
              paused={paused} onRename={() => setSearch("")} flow={byId} onFollow={id => { setSearch(""); select(id, {}); }} />}
        </section>
      ) : !isMobile && (
        <div className="flex flex-1 items-center justify-center p-5 text-sm text-muted-foreground">
          {rows.length ? "Select a task to see its instructions and runs." : "Try a different title or task ID."}
        </div>
      )}
    </Card>
  );
}
