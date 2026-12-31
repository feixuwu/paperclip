import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Play, Users } from "lucide-react";
import { hasTeamPhases, prototypeEnd, teamPhases, type Project, type ProjectTeam, type StartTeamWork } from "@paperclipai/shared";
import { HumanStages } from "./TeamAcceptance";
import { projectTeamsApi, projectTeamsQuery, teamReviewsKey } from "@/api/projectTeams";
import { projectsApi } from "@/api/projects";
import { describeError } from "@/api/errors";
import { Button } from "@/components/ui/button";
import { Dialog, DialogHeader, DialogTitle, DialogContent } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Link, useNavigate } from "@/lib/router";
import { queryKeys } from "@/lib/queryKeys";
import { projectRouteRef, projectUrl } from "@/lib/utils";
import { createUuid } from "@/lib/uuid";
import { useToastActions } from "@/context/ToastContext";
import { workflowPreview } from "./team-model";

export function AssignProjectTeam({ project, teams, onClose }: {
  project: Project; teams: ProjectTeam[]; onClose: () => void;
}) {
  const [id,setId] = useState(project.teamId ?? "");
  const selected = teams.find(t=>t.id===id);
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: () => projectsApi.update(project.id, {teamId:id || null},project.companyId),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({queryKey:queryKeys.projects.all(project.companyId)}),
        ...[project.id, projectRouteRef(project)].map(ref=>client.invalidateQueries({queryKey:queryKeys.projects.detail(ref)})),
      ]);
      onClose();
    },
  });
  return <Dialog open onOpenChange={open=>{ if(!open && !save.isPending) onClose(); }}>
    <DialogContent className="max-h-(--sz-calc-18) overflow-y-auto" aria-describedby={undefined}>
      <DialogHeader><DialogTitle>由谁负责「{project.name}」？</DialogTitle></DialogHeader>
      <NativeSelect aria-label="负责团队" value={id} onChange={e=>setId(e.target.value)} disabled={save.isPending}>
        <option value="">暂不分配团队</option>
        {teams.map(t=><option key={t.id} value={t.id}>{t.name} · {t.members.length} 人</option>)}
      </NativeSelect>
      {selected && <div className="space-y-2 rounded-lg bg-muted p-3 text-sm">
        <p className="font-medium">{selected.purpose || selected.name}</p>
        <p className="text-muted-foreground wrap-anywhere">{workflowPreview(selected.steps)}</p>
      </div>}
      <p className="text-sm leading-relaxed text-muted-foreground">改派后，新发起的流程将采用这支团队的分工。现有任务、定时任务和访问权限保持不变。</p>
      {save.error && <p role="alert" className="text-sm text-destructive">{describeError(save.error).body}</p>}
      <footer className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" onClick={onClose} disabled={save.isPending}>取消</Button>
        <Link to="/teams" className="text-sm underline">管理团队</Link>
        <Button disabled={id===(project.teamId ?? "") || save.isPending} onClick={()=>save.mutate()}>确认分配</Button>
      </footer>
    </DialogContent>
  </Dialog>;
}

const approvalHandoff = "在已授权的范围和预算内自主推进，执行、检查、返修、复测和交付无需逐步请示。先核对已有决定和任务，沿用有效批准，按依赖自动交接。确需新的授权或遇到强制审批时，只提交一次请求并等待决定。批准后接续派单，退回时按意见修改。";

function Launch({project, team, onClose}: {project:Project; team:ProjectTeam; onClose:()=>void}) {
  const [mode,setMode] = useState<StartTeamWork["mode"]>("coordinated");
  const [title,setTitle] = useState("");
  const [brief,setBrief] = useState("");
  const boundary = prototypeEnd(team);
  const phases = teamPhases(team);
  const phased = hasTeamPhases(team);
  const legacyTwoPhase = phased && phases.length === 2 && phases[0]?.phase === "prototype";
  const phaseByStart = new Map(phases.map(p => [p.start, p]));
  const handoff = mode === "coordinated" && !phased ? "\n\n审批与交接\n" + approvalHandoff : "";
  const [requestId] = useState(createUuid);
  const client = useQueryClient();
  const navigate = useNavigate();
  const {pushToast} = useToastActions();
  const people = new Map(team.members.map(m=>[m.agentId,m.role]));
  const routed = team.steps.some(s=>s.returnRule);
  const launch = useMutation({
    mutationFn: () => projectTeamsApi.start(project.companyId, project.id, {
      requestId, mode, title, brief: brief.trim() + handoff, teamId:team.id, revision:team.revision,
    }),
    onSuccess: async result => {
      await Promise.all([
        client.invalidateQueries({queryKey:queryKeys.issues.list(project.companyId)}),
        client.invalidateQueries({queryKey:teamReviewsKey(project.companyId,project.id)}),
      ]);
      pushToast({ title: result.warnings.length ? "已建任务，请检查执行状态" : `已创建 ${result.tasks.length} 个任务`,
        body: result.warnings.join(" ") || team.name, tone: result.warnings.length ? "error" : "success" });
      onClose();
      navigate(`${projectUrl(project)}/issues?view=flow&task=${result.tasks[0].id}${result.reviewId ? "&review="+result.reviewId : ""}`);
    },
  });
  return <Dialog open onOpenChange={open=>{if(!open && !launch.isPending) onClose();}}>
    <DialogContent className="flex max-h-(--sz-calc-18) flex-col sm:max-w-2xl" aria-describedby={undefined} onInteractOutside={e=>e.preventDefault()}>
      <DialogHeader><DialogTitle>给「{project.name}」{phased ? "提交创意" : "发起一次工作"}</DialogTitle></DialogHeader>
      <div className="min-h-0 overflow-y-auto">
      <fieldset disabled={launch.isPending} className="min-w-0 space-y-4 p-1 text-sm">
        {phased && <HumanStages active={0} phases={phases}/>}
        <label className="grid gap-1.5 font-medium">{phased ? "给创意起个名字" : "这次要完成什么？"}
          <Input placeholder="例如，验证第一局的攻城体验" maxLength={100} value={title} onChange={e=>setTitle(e.target.value)}/>
        </label>
        <label className="grid gap-1.5 font-medium">{phased ? "你希望玩家体验到什么？" : "具体要求和验收标准"}
          <Textarea value={brief} onChange={e=>setBrief(e.target.value)} rows={4} maxLength={12000 - handoff.length}
            placeholder={phased ? "用自己的话讲点子。比如，每出一次兵就要放弃一座城的防守，让玩家每次下令都要权衡。" : "说明有哪些材料、什么结果算完成，哪些决定需要你确认。"}/>
        </label>
        {phased ? <p className="rounded-lg bg-muted p-3 leading-relaxed">
          {legacyTwoPhase
            ? "提交后，团队只做原型。你验收通过后才会开始正式制作，发布前还会再请你验收一次。两次都能写意见退回重做。"
            : `提交后，团队先完成「${phases[0]?.label ?? "第一阶段"}」，随后按里程碑逐阶段等你验收（${phases.map(p => p.label).join(" → ")}）。每个验收点都可以写意见退回重做。`}
        </p> : <><div className="grid gap-2 sm:grid-cols-2">
          {(["coordinated","ordered"] as const).map(value=><label key={value}
            className="flex cursor-pointer items-start gap-2 rounded-lg border p-3 has-checked:border-foreground has-checked:bg-accent">
            <input type="radio" name="dispatch" checked={value===mode} onChange={()=>setMode(value)} className="mt-1"/>
            <span className="space-y-1">
              <strong className="block">{value==="coordinated" ? "由负责人统筹" : "按步骤自动派单"}</strong>
              <span className="block text-muted-foreground">{value==="coordinated"
                ? routed ? `由${people.get(team.leadAgentId)}先核对目标。系统预建各步骤，按图执行退回和复核。`
                  : `交给${people.get(team.leadAgentId)}按流程拆分任务。适合要多轮讨论、等人确认的工作。`
                : "一次创建下列所有任务。前置任务完成后自动交接，适合分工固定的工作。"}</span>
            </span>
          </label>)}
        </div>
        {mode === "ordered" ? <p className="rounded-md bg-muted p-3 text-sm leading-relaxed">
          自动派单按任务的完成状态交接。指令里写的“等我确认”需要执行人发起审批。涉及立项或发布时，建议由负责人统筹。
        </p> : <p className="rounded-md bg-muted p-3 text-sm leading-relaxed">{approvalHandoff}</p>}</>}
        {brief.length + handoff.length > 12000 && <p role="alert" className="text-destructive">请缩短具体要求，预留审批说明所需的字数。</p>}
        {routed && <p className="leading-relaxed text-muted-foreground">有条件分支的步骤，由处理退回的人先提交材料，检查人给出结论。超出退回次数后会暂停，等人工处理。</p>}
        <ol className="space-y-2">
          {team.steps.map((s,i)=>{
            const startedPhase = phased ? phaseByStart.get(i) : undefined;
            const prevPhase = startedPhase && startedPhase.index > 0 ? phases[startedPhase.index - 1] : undefined;
            return <li key={i} className="border-t pt-2">
            {phased && i === 0 && <p className="mb-2 font-semibold">{legacyTwoPhase ? "本次先做原型" : `本次先做「${phases[0]?.label ?? "第一阶段"}」`}</p>}
            {phased && startedPhase && i > 0 && <p className="mb-2 font-semibold">
              {legacyTwoPhase && i === boundary + 1
                ? "由你验收原型，通过后才做以下步骤"
                : `由你验收「${prevPhase?.label ?? "上一阶段"}」，通过后进入「${startedPhase.label}」`}
            </p>}
            <details>
              <summary className="cursor-pointer wrap-anywhere">
                <span className="mr-2 font-mono text-xs text-muted-foreground">{i+1}</span>
                {s.title}{s.parallel && "（并行）"}{s.workspaceMode === "isolated" && "（独立工作区）"}
                <span className="ml-2 text-muted-foreground">{people.get(s.agentId)}</span>
              </summary>
              <p className="mt-2 whitespace-pre-line rounded-md bg-muted p-3 leading-relaxed wrap-anywhere">{s.instruction}</p>
            </details>
            {s.returnRule && <p className="mt-1 text-xs leading-relaxed text-muted-foreground wrap-anywhere">
              {s.returnRule.pass}后继续。{s.returnRule.condition}，退给{people.get(s.returnRule.agentId)}
              {s.returnRule.alternateTargets?.length ? `（另支持 ${s.returnRule.alternateTargets.length} 路定向分流）` : ""}
              ，再交回{people.get(s.agentId)}复核。最多 {s.returnRule.maxReturns} 次。
            </p>}
          </li>;
          })}
        </ol>
        {phased && <p className="font-semibold">最后由你验收正式产品。通过后仍需另行发布。</p>}
        <p className="text-xs text-muted-foreground">{team.name} · 第 {team.revision} 版。确认后会消耗 Agent 的运行预算。团队后续的修改不会改变本次的执行要求。</p>
      </fieldset>
      </div>
      {launch.error && <p className="text-sm text-destructive" role="alert">{describeError(launch.error).body}</p>}
      <footer className="flex justify-between gap-2">
        <Button variant="ghost" disabled={launch.isPending} onClick={onClose}>取消</Button>
        <Button onClick={()=>launch.mutate()} disabled={!brief.trim() || brief.length + handoff.length > 12000 || !title.trim() || launch.isPending}>{launch.isPending?"正在发起…":phased?(legacyTwoPhase?"提交创意，制作原型":`提交创意，开始「${phases[0]?.label ?? "第一阶段"}」`):"确认并开始"}</Button>
      </footer>
    </DialogContent>
  </Dialog>;
}

export function ProjectTeamControls({project}:{project:Project}) {
  const teams = useQuery(projectTeamsQuery(project.companyId));
  const team = teams.data?.teams.find(t=>t.id===project.teamId);
  const [assign,setAssign] = useState(false);
  const [launch,setLaunch] = useState<ProjectTeam|null>(null);
  if (project.personalOwnerUserId && !project.teamId) return null;
  if(teams.error) return <p className="text-sm text-destructive" role="alert">{describeError(teams.error).body} <button onClick={()=>void teams.refetch()}>重试</button></p>;
  if(!teams.data) return null;
  return <div className="flex flex-wrap items-center gap-2">
    <Button size="sm" variant="outline" onClick={()=>setAssign(true)}><Users/>{team?.name ?? "分配团队"}<ChevronDown/></Button>
    {team ? <>
      <Link to={`/teams?team=${team.id}`} className="text-xs text-muted-foreground underline-offset-4 hover:underline">{team.members.length} 位成员 · {team.steps.length} 步</Link>
      <Button size="sm" disabled={Boolean(project.archivedAt || project.pausedAt)} onClick={()=>setLaunch(team)}><Play/>{hasTeamPhases(team)?"提交新创意":"发起团队流程"}</Button>
    </> : <Link to="/teams" className="text-sm underline">查看或创建团队</Link>}
    {assign && <AssignProjectTeam project={project} teams={teams.data.teams} onClose={()=>setAssign(false)}/>}
    {launch && <Launch project={project} team={launch} onClose={()=>setLaunch(null)}/>}
  </div>;
}
