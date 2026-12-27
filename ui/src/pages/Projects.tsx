import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Project } from "@paperclipai/shared";
import { useCompany } from "../context/CompanyContext";
import { useDialogActions } from "../context/DialogContext";
import { useBreadcrumbs } from "../context/BreadcrumbContext";
import { EntityRow } from "../components/EntityRow";
import { NavigationPinButton } from "../components/NavigationPinButton";
import { useCoordinatorWorkspaceEnabled } from "../hooks/useCoordinatorWorkspaceEnabled";
import { projectPinKey, usePinnedNavigation } from "../hooks/usePinnedNavigation";
import { ProjectTile } from "../components/ProjectTile";
import { StatusBadge } from "../components/StatusBadge";
import { MembershipAction } from "../components/MembershipAction";
import { StarToggle } from "../components/StarToggle";
import { ArtifactEmptyGraphic } from "@/components/artifacts/v1/ArtifactEmptyGraphic";
import { EmptyState } from "../components/EmptyState";
import { PageSkeleton } from "../components/PageSkeleton";
import { QueryErrorState, useQueryView } from "../components/QueryView";
import { formatDate, formatProjectBudget, projectUrl } from "../lib/utils";
import {
  isStarred,
  resourceMembershipState,
  useResourceMembershipMutation,
  useResourceMemberships,
} from "../hooks/useResourceMemberships";
import { ProjectsToolbar, type ProjectSortField, type ProjectSortDir } from "@/components/ProjectsToolbar";
import { Link, useNavigate } from "@/lib/router";
import { NativeSelect } from "@/components/ui/select";
import { agentsApi } from "@/api/agents";
import { projectProgress, progressText } from "./teams/project-progress";
import { stepOwner, stepStatuses } from "./project-detail/project-tasks";
import { issuesApi } from "@/api/issues";
import { describeError } from "@/api/errors";
import { projectTeamsQuery } from "@/api/projectTeams";
import { queryKeys } from "@/lib/queryKeys";
import { AssignProjectTeam } from "./teams/ProjectTeamControls";
import { Hexagon, Lock, Trash2, Users, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DeleteProjectDialog } from "./project-detail/ProjectMenu";
import { Card } from "@/components/ui/card";
import { companyProjectsQuery } from "@/lib/company-projects-query";

function compareProjectNames(left: Project, right: Project) {
  const nameDiff = left.name.localeCompare(right.name, undefined, { sensitivity: "base" });
  return nameDiff !== 0 ? nameDiff : left.id.localeCompare(right.id);
}

function projectTime(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

function compareOptionalTime(
  left: Date | string | null | undefined,
  right: Date | string | null | undefined,
  sortDir: ProjectSortDir,
) {
  const leftTime = projectTime(left);
  const rightTime = projectTime(right);
  if (leftTime === null && rightTime === null) return 0;
  if (leftTime === null) return 1;
  if (rightTime === null) return -1;
  return sortDir === "asc" ? leftTime - rightTime : rightTime - leftTime;
}

function sortProjects(projects: Project[], sortField: ProjectSortField, sortDir: ProjectSortDir) {
  return [...projects].sort((left, right) => {
    let comparison = 0;
    if (sortField === "name") {
      comparison = compareProjectNames(left, right);
      return sortDir === "asc" ? comparison : -comparison;
    }

    if (sortField === "updated") comparison = compareOptionalTime(left.updatedAt, right.updatedAt, sortDir);
    else if (sortField === "created") comparison = compareOptionalTime(left.createdAt, right.createdAt, sortDir);
    else comparison = compareOptionalTime(left.targetDate, right.targetDate, sortDir);

    if (comparison === 0) comparison = compareProjectNames(left, right);
    return comparison;
  });
}

export function Projects() {
  const { companies, selectedCompanyId, setSelectedCompanyId } = useCompany();
  const navigate = useNavigate();
  const workspace = useCoordinatorWorkspaceEnabled();
  const pins = usePinnedNavigation(workspace.enabled && workspace.loaded ? workspace.userId : null);
  const { openNewProject } = useDialogActions();
  const { setBreadcrumbs } = useBreadcrumbs();
  const [query, setQuery] = useState("");
  const [assigning, setAssigning] = useState<Project | null>(null);
  const [teamFilter,setTeamFilter] = useState("");
  const teams = useQuery(projectTeamsQuery(selectedCompanyId ?? ""));
  const names = useMemo(() => new Map(teams.data?.teams.map(t => [t.id,t.name])), [teams.data]);
  const activity = useQuery({
    queryKey: [...queryKeys.issues.list(selectedCompanyId ?? ""), "project-desk"],
    queryFn: ({signal}) => issuesApi.listAllCompact(selectedCompanyId!, {
      projection: "index", includeBlockedBy: true, includeBlockedInboxAttention: true,
      includeAgentCreatedTasks: true, includeRoutineExecutions: true, inboxArchivedByUserId: "me",
    }, {signal}),
    enabled: Boolean(selectedCompanyId),
  });
  const directory = useQuery({
    queryKey: queryKeys.agents.list(selectedCompanyId ?? ""),
    queryFn: () => agentsApi.list(selectedCompanyId!),
    enabled: Boolean(selectedCompanyId),
  });
  const owners = useMemo(() => new Map(directory.data?.map(a=>[a.id,stepOwner(a.name)])), [directory.data]);
  const progress = useMemo(() => projectProgress(activity.data ?? [], selectedCompanyId), [activity.data, selectedCompanyId]);
  const [deleting, setDeleting] = useState<Project | null>(null);
  const [sortField, setSortField] = useState<ProjectSortField>("name");
  const [sortDir, setSortDir] = useState<ProjectSortDir>("asc");

  useEffect(() => {
    setBreadcrumbs([{ label: "项目" }]);
  }, [setBreadcrumbs]);

  const projectsQuery = useQuery({
    ...companyProjectsQuery(selectedCompanyId!),
    enabled: !!selectedCompanyId,
  });
  const { data: allProjects, isLoading } = projectsQuery;
  const projectsView = useQueryView(projectsQuery);
  const membershipsQuery = useResourceMemberships(selectedCompanyId);
  const membershipMutation = useResourceMembershipMutation(selectedCompanyId);
  const projects = useMemo(
    // The personal inbox is created automatically for private jobs, including
    // team drafts. Keep it reachable without counting it as unassigned work.
    () => (allProjects ?? []).filter(p => !p.personalOwnerUserId || p.teamId),
    [allProjects],
  );
  const privateInbox = allProjects?.find(p => p.personalOwnerUserId && !p.teamId);
  const activeFilter = teamFilter === "none" || names.has(teamFilter) ? teamFilter : "";
  const sortedProjects = useMemo(
    () => {
      const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
      const matching = projects.filter(project => {
        if(activeFilter && (project.teamId ?? "none") !== activeFilter) return false;
        const text = `${project.name} ${project.description ?? ""} ${names.get(project.teamId ?? "") ?? ""}`.toLocaleLowerCase();
        return words.every(word => text.includes(word));
      });
      return sortProjects(matching, sortField, sortDir);
    },
    [projects, query, sortDir, sortField, activeFilter, names],
  );
  const groupedProjects = useMemo(() => {
    const groups = {
      mine: [] as typeof sortedProjects,
      other: [] as typeof sortedProjects,
    };

    for (const project of sortedProjects) {
      const state = resourceMembershipState(membershipsQuery.data, "project", project.id);
      if (state === "left") groups.other.push(project);
      else groups.mine.push(project);
    }

    return groups;
  }, [membershipsQuery.data, sortedProjects]);

  if (!selectedCompanyId) {
    return <EmptyState icon={Hexagon} message="Select an organization to view projects." />;
  }

  // Keep a loaded list on screen through a failed refetch; only a real
  // failure, or an outage before the first load, replaces the page.
  if (isLoading || projectsView.kind === "reconnecting") {
    return <PageSkeleton variant="list" />;
  }
  if (projectsView.kind === "error") {
    return (
      <QueryErrorState
        size="page"
        error={projectsView.error}
        action="load projects"
        onRetry={projectsView.retry}
        retrying={projectsView.isFetching}
      />
    );
  }

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold">项目进展</h1>
            {companies.length > 1 && <NativeSelect aria-label="切换组织" className="w-auto max-w-56 border-transparent text-muted-foreground"
              value={selectedCompanyId} onChange={event => {
                const target = companies.find(c => c.id === event.target.value);
                if (!target || target.id === selectedCompanyId) return;
                setQuery("");
                setTeamFilter("");
                setSelectedCompanyId(target.id);
                navigate(`/${target.issuePrefix}/projects`);
              }}>
              {companies.filter(c => c.status !== "archived" || c.id === selectedCompanyId)
                .map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </NativeSelect>}
          </div>
          <p className="text-sm text-muted-foreground">{projects.length} 个项目 · {names.size} 支团队 · {projects.filter(p=>!p.teamId).length} 个项目待分配</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {privateInbox && <Button asChild variant="ghost"><Link to={projectUrl(privateInbox) + "/issues"}><Lock />个人任务</Link></Button>}
          <Button asChild variant="outline"><Link to="/teams"><Users/>管理团队</Link></Button>
        </div>
      </header>
      {(teams.error || activity.error || directory.error) && <p role="alert" className="text-sm text-destructive">{describeError(teams.error || activity.error || directory.error).body}</p>}
      <div className="flex flex-wrap gap-1 border-b pb-3" aria-label="按团队筛选">
        {([["","全部项目"], ...names.entries(), ["none","待分配"]]).map(([id,label])=>
          <Button key={id} variant={activeFilter===id ? "secondary":"ghost"} size="sm"
            aria-pressed={activeFilter===id} onClick={()=>setTeamFilter(id)}>{label}</Button>)}
      </div>
      {assigning?.companyId===selectedCompanyId && teams.data && <AssignProjectTeam project={assigning} teams={teams.data.teams} onClose={()=>setAssigning(null)}/>}
      <ProjectsToolbar query={query} onQueryChange={setQuery} sortField={sortField} sortDir={sortDir}
        onSortChange={(field, direction) => { setSortField(field); setSortDir(direction); }} onNewProject={openNewProject} />
      {deleting?.companyId === selectedCompanyId && (
        <DeleteProjectDialog project={deleting} onClose={() => setDeleting(null)} onDeleted={() => setDeleting(null)} />
      )}

      {pins.error && <p role="alert" className="text-sm text-destructive">{pins.error}</p>}

      {!isLoading && projects.length === 0 && (
        <EmptyState
          icon={Hexagon}
          graphic={<ArtifactEmptyGraphic stack />}
          message="新建项目后，可以选择负责团队，直接发起一次工作。"
          action="新建项目"
          hideActionIcon
          onAction={openNewProject}
        />
      )}

      {projects.length > 0 && sortedProjects.length === 0 && <p className="text-sm text-muted-foreground">当前筛选条件下没有项目。</p>}

      {sortedProjects.length > 0 && (
        <div className="space-y-6">
          {([
            ["我参与的项目", groupedProjects.mine],
            ["其他项目", groupedProjects.other],
          ] as const).map(([label, sectionProjects]) => {
            if (sectionProjects.length === 0) return null;

            return (
              <section key={label} className="space-y-2">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-medium">{label}</h2>
                  <span className="text-xs text-muted-foreground">
                    {sectionProjects.length} 个项目
                  </span>
                </div>
                <Card className="block py-0 overflow-hidden divide-y divide-border">
                  {sectionProjects.map((project) => {
                    const state = resourceMembershipState(membershipsQuery.data, "project", project.id);
                    const pending = membershipMutation.isPending &&
                      membershipMutation.variables?.resourceType === "project" &&
                      membershipMutation.variables.resourceId === project.id;
                    const starPending = pending && membershipMutation.variables?.starred !== undefined;
                    const joinLeavePending = pending && membershipMutation.variables?.starred === undefined;
                    const stats = progress.get(project.id);
                    const landingTask = stats?.focus ?? stats?.latest;
                    const report = stats ? [
                      `已完成 ${stats.done} / ${stats.total}`,
                      stats.running && `${stats.running} 项执行中`,
                      stats.review && `${stats.review} 项待审核`,
                      stats.waiting && `${stats.waiting} 项等待中`,
                    ].filter(Boolean).join(" · ") : activity.data ? "还没有新任务" : "正在读取进展…";
                    const starred = isStarred(membershipsQuery.data, "project", project.id);
                    return (
                      <EntityRow
                        key={project.id}
                        leading={<ProjectTile color={project.color ?? null} icon={project.icon ?? null} size="sm" />}
                        title={project.name}
                        subtitle={progressText(stats, owners) || project.description?.trim() || undefined}
                        subtitleClassName="line-clamp-2 wrap-anywhere sm:line-clamp-1"
                        secondaryRow={<div className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-1 text-xs text-muted-foreground">
                          <button type="button" className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-1 font-medium text-foreground hover:underline"
                            aria-label={`分配团队 ${project.name}`} onClick={event=>{
                              event.preventDefault();event.stopPropagation();setAssigning(project);
                            }}><Users className="size-3.5"/>{names.get(project.teamId ?? "") ?? "分配团队"}<ChevronDown className="size-3"/></button>
                          {stats && <progress className="h-1.5 w-24 accent-primary" aria-label="任务完成进度" value={stats.done} max={stats.total} />}
                          {report}
                        </div>}
                        to={projectUrl(project) + "/issues?view=flow" + (landingTask ? `&task=${landingTask.id}` : "")}
                        className={state === "left" ? "group min-h-14 text-foreground/55" : "group min-h-14"}
                        trailing={
                          <div className="flex items-center gap-3">
                            {project.visibility === "private" ? <Lock className="size-4 shrink-0 text-muted-foreground" aria-label="Private project" /> : null}

                            {project.budget && (
                              <span className="hidden text-xs text-muted-foreground tabular-nums sm:inline">
                                {formatProjectBudget(project.budget)}
                              </span>
                            )}
                            {project.targetDate && (
                              <span className="hidden text-xs text-muted-foreground md:inline">
                                {formatDate(project.targetDate)}
                              </span>
                            )}
                            <StatusBadge status={project.status} label={({planned:"计划中",completed:"已完成",paused:"已暂停"} as Record<string,string>)[project.status] ?? stepStatuses[project.status]} />
                            {pins.canPin && (
                              <NavigationPinButton
                                pinKey={projectPinKey(project)}
                                label={project.name}
                                pins={pins}
                                className="size-6 shrink-0 hover:bg-accent"
                              />
                            )}
                            {workspace.loaded && !workspace.enabled && (
                              <>
                                <MembershipAction
                                  state={state}
                                  pending={joinLeavePending}
                                  pendingState={joinLeavePending ? membershipMutation.variables?.state : null}
                                  resourceName={project.name}
                                  onJoin={() => membershipMutation.mutate({
                                    resourceType: "project",
                                    resourceId: project.id,
                                    resourceName: project.name,
                                    state: "joined",
                                  })}
                                  onLeave={() => membershipMutation.mutate({
                                    resourceType: "project",
                                    resourceId: project.id,
                                    resourceName: project.name,
                                    state: "left",
                                  })}
                                />
                                <StarToggle
                                  size="row"
                                  starred={starred}
                                  pending={starPending}
                                  resourceName={project.name}
                                  onToggle={(next) => membershipMutation.mutate({
                                    resourceType: "project",
                                    resourceId: project.id,
                                    resourceName: project.name,
                                    starred: next,
                                  })}
                                />
                              </>
                            )}
                            <Button variant="ghost" size="icon-sm" aria-label={`Delete ${project.name}`} title="Delete project"
                              className="text-muted-foreground hover:text-destructive" onClick={event => {
                                event.preventDefault();
                                event.stopPropagation();
                                setDeleting(project);
                              }}>
                              <Trash2 />
                            </Button>
                          </div>
                        }
                      />
                    );
                  })}
                </Card>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
