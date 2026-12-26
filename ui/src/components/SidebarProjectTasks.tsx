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
import { RecentTaskNavItem } from "./RecentTaskNavItem";
import { TruncatedText } from "./TruncatedText";
import { StatusIcon } from "./StatusIcon";

export function SidebarProjectTasks({ project, userId, renderRow, className, renderTask }: {
  project: Pick<Project, "id" | "companyId" | "name">;
  userId?: string | null;
  renderRow: (toggle: ReactNode) => ReactNode;
  className?: string;
  renderTask?: (task: Issue) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const { isMobile, setSidebarOpen } = useSidebar();
  const route = projectRouteRef(project);
  const activeRef = useLocation().pathname.match(/\/projects\/([^/]+)/)?.[1];
  const current = activeRef === project.id || activeRef === route;
  const contentId = useId();
  const { data: tasks, isPending, error } = useQuery({
    queryKey: [...queryKeys.issues.listByProject(project.companyId, project.id), "sidebar-tasks", userId ?? "__local_board__"],
    queryFn: ({ signal }) => issuesApi.list(project.companyId, {
      projectId: project.id, includeReadState: true, includeBlockedBy: true, includeAgentCreatedTasks: true,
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
        ? (parallel.heading ? projectTaskTitle(parallel.heading, project.name) : `Parallel · ${parallel.size} tasks`)
        : null,
    }));
  }, [tasks, project.id, project.companyId, project.name]);
  const FolderIcon = current || expanded ? FolderOpen : Folder;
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
      {isPending ? <p className="px-3 py-2 text-xs text-muted-foreground" role="status">Loading tasks…</p>
        : error ? <p className="px-3 py-2 text-xs text-muted-foreground" role="alert">Couldn’t load tasks.</p>
          : rows.length ? rows.map(({ task, depth, group }) => (
            <div key={task.id} className={cn(depth > 0 && "border-l", depth === 1 ? "ml-3" : depth > 1 && "ml-6")}>
              {group && <div className="flex items-center gap-1.5 px-3 py-1 text-xs text-muted-foreground">
                <GitFork className="size-3.5 shrink-0" /><span className="truncate" title={group}>{group}</span>
              </div>}
              {renderTask ? renderTask(task) : (
                <RecentTaskNavItem className="design-sidebar-item" task={task} label={task.title}
                  iconNode={<StatusIcon {...taskStatusIconProps(task)} />} />
              )}
            </div>
          ))
            : <p className="px-3 py-2 text-xs text-muted-foreground">No tasks yet.</p>}
    </div>}
  </div>;
}
