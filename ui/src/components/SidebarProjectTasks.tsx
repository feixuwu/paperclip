import { useId, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Folder, FolderOpen, GitFork } from "lucide-react";
import type { Issue, Project } from "@paperclipai/shared";
import { issuesApi } from "@/api/issues";
import { queryKeys } from "@/lib/queryKeys";
import { cn, projectRouteRef } from "@/lib/utils";
import { Link, useLocation } from "@/lib/router";
import { useSidebar } from "@/context/SidebarContext";
import { taskStatusIconProps } from "@/lib/task-status-presentation";
import { buildTaskFlow, projectTaskTitle } from "@/lib/project-task-flow";
import { TruncatedText } from "./TruncatedText";
import { StatusIcon } from "./StatusIcon";

export function SidebarProjectTasks({ project, userId, renderRow, className, renderTask }: {
  project: Pick<Project, "id" | "companyId" | "name">;
  userId?: string | null;
  renderRow: (toggle: ReactNode) => ReactNode;
  className?: string;
  renderTask?: (task: Issue, link: ReactNode) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const { isMobile, setSidebarOpen } = useSidebar();
  const route = projectRouteRef(project);
  const { pathname, search } = useLocation();
  const activeRef = pathname.match(/\/projects\/([^/]+)/)?.[1];
  const selected = new URLSearchParams(search).get("task");
  const current = activeRef === project.id || activeRef === route;
  const contentId = useId();
  const { data: tasks, isPending, error } = useQuery({
    queryKey: [...queryKeys.issues.listByProject(project.companyId, project.id), "sidebar-tasks", userId ?? "__local_board__"],
    queryFn: ({ signal }) => issuesApi.list(project.companyId, {
      projectId: project.id, includeReadState: true, includeBlockedBy: true, includeAgentCreatedTasks: true,
      inboxArchivedByUserId: "me", includeRoutineExecutions: true,
      limit: 12, sortField: "updated", sortDir: "desc",
    }, { signal }),
    enabled: expanded,
  });
  const rows = useMemo(() => {
    const recent = tasks?.filter(t => t.companyId === project.companyId && t.projectId === project.id) ?? [];
    const byId = new Map(recent.map(t => [t.id, t]));
    return buildTaskFlow(recent).map(({ task, depth, parallel }) => ({
      task: { ...byId.get(task.id)!, title: parallel?.detail ?? projectTaskTitle(task.title, project.name) },
      depth,
      group: parallel?.index === 0
        ? (parallel.heading ? projectTaskTitle(parallel.heading, project.name) : `${parallel.size} 个并行任务`)
        : null,
    }));
  }, [tasks, project.id, project.companyId, project.name]);
  const FolderIcon = current || expanded ? FolderOpen : Folder;
  function taskLink(task: Issue) {
    const active = current && selected === task.id;
    const link = (
      <Link to={`/projects/${route}/issues?view=flow&task=${task.id}`} aria-current={active ? "step" : undefined}
        onClick={() => { if (isMobile) setSidebarOpen(false); }}
        className={cn("design-sidebar-item mx-2 flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-sidebar-accent",
          active && "bg-sidebar-accent font-medium text-sidebar-accent-foreground")}>
        <StatusIcon {...taskStatusIconProps(task)} />
        <TruncatedText className={cn("min-w-0 flex-1 truncate", task.isUnreadForMe && "font-semibold")}>{task.title}</TruncatedText>
      </Link>
    );
    return renderTask ? renderTask(task, link) : link;
  }
  return <div className="design-sidebar-primary">
    {renderRow(
      <div data-active={current} className={cn("design-sidebar-item design-sidebar-project-toggle flex items-center gap-1 rounded-lg", className)}>
        <button type="button" aria-label={`${expanded ? "Collapse" : "Expand"} tasks for ${project.name}`}
          aria-expanded={expanded} aria-controls={expanded ? contentId : undefined}
          onClick={() => setExpanded(previous => !previous)}
          className="-ml-1 flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-foreground/10 focus-visible:outline-ring">
          <ChevronRight aria-hidden className={cn("size-3.5", expanded && "rotate-90")} />
        </button>
        <Link to={`/projects/${route}/issues`} aria-current={current ? "page" : undefined}
          onClick={() => { if (isMobile) setSidebarOpen(false); }}
          className="flex min-w-0 flex-1 items-center gap-2 py-1.5 focus-visible:outline-ring">
          <FolderIcon aria-hidden className="size-4 shrink-0" />
          <TruncatedText className="min-w-0 flex-1 truncate">{project.name}</TruncatedText>
        </Link>
      </div>
    )}
    {expanded && <div id={contentId} className="design-sidebar-primary ms-2">
      {isPending ? <p className="px-3 py-2 text-xs text-muted-foreground" role="status">正在读取任务…</p>
        : error ? <p className="px-3 py-2 text-xs text-muted-foreground" role="alert">暂时无法加载任务。</p>
          : rows.length ? rows.map(({ task, depth, group }) => (
            <div key={task.id} className={cn(depth > 0 && "border-l", depth === 1 ? "ml-3" : depth > 1 && "ml-6")}>
              {group && <div className="flex items-center gap-1.5 px-3 py-1 text-xs text-muted-foreground">
                <GitFork className="size-3.5 shrink-0" /><span className="truncate" title={group}>{group}</span>
              </div>}
              {taskLink(task)}
            </div>
          ))
            : <p className="px-3 py-2 text-xs text-muted-foreground">还没有新任务。</p>}
    </div>}
  </div>;
}
