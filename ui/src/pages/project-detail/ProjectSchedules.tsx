import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Project, RoutineListItem } from "@paperclipai/shared";
import { CalendarClock, Pencil, Plus } from "lucide-react";
import { describeError } from "@/api/errors";
import { routinesApi } from "@/api/routines";
import { EmptyState } from "@/components/EmptyState";
import { PageSkeleton } from "@/components/PageSkeleton";
import { QueryErrorState, useQueryView } from "@/components/QueryView";
import { RoutineCreateDialog } from "@/components/routine-page/RoutineCreateDialog";
import { describeScheduleTrigger, formatNextRun, nextScheduledRun, routineAutomationState } from "@/components/routine-page/routine-summary";
import { routineEditPath, routinePath } from "@/components/routine-page/routine-routes";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { queryKeys } from "@/lib/queryKeys";
import { Link } from "@/lib/router";

function ScheduledTask({ routine }: { routine: RoutineListItem }) {
  const client = useQueryClient();
  const active = routineAutomationState(routine) === "active";
  const next = active && nextScheduledRun(routine.triggers);
  const schedules = routine.triggers.filter(trigger => trigger.kind === "schedule");
  const toggle = useMutation({
    mutationFn: () => routinesApi.update(routine.id, { status: active ? "paused" : "active" }),
    onSuccess: () => Promise.all([
      client.invalidateQueries({ queryKey: queryKeys.routines.all(routine.companyId) }),
      client.invalidateQueries({ queryKey: queryKeys.routines.detail(routine.id) }),
    ]),
  });
  return (
    <li className="space-y-2 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <Link to={routinePath(routine.id)} className="flex min-w-0 flex-1 items-start gap-3 hover:underline">
          <CalendarClock className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 space-y-1 wrap-anywhere">
            <h3 className="text-sm font-medium">{routine.title}</h3>
            {schedules.map(trigger => (
              <p key={trigger.id} className="text-sm text-muted-foreground">
                {describeScheduleTrigger(trigger)} · {trigger.timezone}{!trigger.enabled && " · Paused"}
              </p>
            ))}
            <p className="text-xs text-muted-foreground">
              {!routine.assigneeAgentId ? "Choose an agent to run automatically" : !active ? "Routine paused"
                : next ? `Next run ${formatNextRun(next)}` : schedules.some(trigger => trigger.enabled) ? "Schedule enabled" : "All schedules paused"}
            </p>
          </div>
        </Link>
        <div className="flex items-center gap-3">
          <ToggleSwitch checked={active} onCheckedChange={() => toggle.mutate()}
            aria-label={`${active ? "Pause" : "Enable"} routine ${routine.title}`} disabled={toggle.isPending || !routine.assigneeAgentId} />
          <Button asChild size="sm" variant="outline">
            <Link to={routineEditPath(routine.id)}><Pencil /> Edit</Link>
          </Button>
        </div>
      </div>
      {toggle.error && <p role="alert" className="text-sm text-destructive">{describeError(toggle.error).body}</p>}
    </li>
  );
}

export function ProjectSchedules({ project }: { project: Project }) {
  const [creating, setCreating] = useState(false);
  const { id: projectId, companyId } = project;
  const routines = useQueryView<RoutineListItem[]>(useQuery({
    queryKey: queryKeys.routines.list(companyId, { projectId }),
    queryFn: () => routinesApi.list(companyId, { projectId }),
    staleTime: 0,
  }));
  if (routines.kind === "error") return (
    <QueryErrorState error={routines.error} action="load scheduled tasks" onRetry={routines.retry} retrying={routines.isFetching} />
  );
  if (!routines.data) return <PageSkeleton variant="list" />;
  const scheduled = routines.data.filter(item => item.projectId === projectId && item.companyId === companyId
    && item.status !== "archived" && item.triggers.some(trigger => trigger.kind === "schedule"));

  return (
    <section className="space-y-3">
      {scheduled.length ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium">Scheduled tasks ({scheduled.length})</h3>
            {!project.archivedAt && <Button size="sm" onClick={() => setCreating(true)}><Plus /> New scheduled task</Button>}
          </div>
          <Card className="gap-0 py-0">
            <ul className="divide-y">{scheduled.map(routine => <ScheduledTask key={routine.id} routine={routine} />)}</ul>
          </Card>
        </>
      ) : (
        <EmptyState title="No scheduled tasks" message="Each scheduled run creates a task in this project."
          action={project.archivedAt ? undefined : "New scheduled task"} onAction={() => setCreating(true)} />
      )}
      {creating && <RoutineCreateDialog open companyId={companyId} scheduleProjectId={projectId} onOpenChange={setCreating} />}
    </section>
  );
}
