import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Copy, Folder, LayoutTemplate, Pencil, Plus, Sparkles, Trash2, Users } from "lucide-react";
import { hasTeamPhases, prototypeEnd, type ProjectTeam, type ProjectTeamDraft } from "@paperclipai/shared";
import { agentsApi } from "@/api/agents";
import { projectTeamsApi, projectTeamsQuery } from "@/api/projectTeams";
import { describeError } from "@/api/errors";
import { useCompany } from "@/context/CompanyContext";
import { useBreadcrumbs } from "@/context/BreadcrumbContext";
import { Link, useNavigate, useSearchParams } from "@/lib/router";
import { queryKeys } from "@/lib/queryKeys";
import { projectUrl } from "@/lib/utils";
import { companyProjectsQuery } from "@/lib/company-projects-query";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { Card } from "@/components/ui/card";
import { PageSkeleton } from "@/components/PageSkeleton";
import { NewProjectForm } from "@/components/NewProjectDialog";
import { TeamEditor } from "./teams/TeamEditor";
import { TeamDesigner } from "./teams/TeamDesigner";
import { TeamTemplateDialog } from "./teams/TeamTemplateDialog";
import { firstFocus, TeamWorkspace, type TeamFocus } from "./teams/TeamWorkspace";
import { emptyTeam, teamDraft } from "./teams/team-model";

export default function Teams() {
  const { selectedCompanyId } = useCompany();
  const { setBreadcrumbs } = useBreadcrumbs();
  useEffect(() => { setBreadcrumbs([{ label:"团队" }]); },[setBreadcrumbs]);
  return selectedCompanyId ? <TeamHub companyId={selectedCompanyId} key={selectedCompanyId} /> : null;
}

function readFocus(team:ProjectTeam, params:URLSearchParams): TeamFocus {
  const current = params.get("team") === team.id && (!params.has("rev") || Number(params.get("rev")) === team.revision);
  const index = Number(params.get("step"))-1;
  const member = params.get("member");
  const step = current && team.steps[index] ? index : 0;
  if (current && params.get("view") === "org") {
    const id = team.members.find(m => m.agentId === member)?.agentId ?? team.leadAgentId;
    const assigned = team.steps.findIndex(s => s.agentId === id);
    return {view:"org",step:team.steps[index] || assigned < 0 ? step : assigned,member:id};
  }
  const gate = params.get("gate");
  const boundary = prototypeEnd(team);
  if (current && hasTeamPhases(team) && gate) {
    if (gate === "idea" || gate === "release" || (gate === "prototype" && boundary >= 0)) {
      const at = gate === "idea" ? 0 : gate === "prototype" ? boundary : team.steps.length - 1;
      return {view:"flow",step:at,member:team.steps[at].agentId,panel:gate};
    }
    if (gate.startsWith("milestone-")) {
      const at = Number(gate.slice("milestone-".length));
      if (Number.isInteger(at) && team.steps[at]?.gateLabel) {
        return {view:"flow",step:at,member:team.steps[at].agentId,panel:`milestone-${at}`};
      }
    }
  }
  if (current && team.steps[index]) return {view:"flow",step,member:team.steps[step].agentId,
    panel:params.has("branch") && team.steps[step].returnRule ? "branch" : undefined};
  return {...firstFocus(team),panel:"overview"};
}

function TeamHub({companyId}: { companyId: string }) {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const client = useQueryClient();
  const teams = useQuery(projectTeamsQuery(companyId));
  const projects = useQuery(companyProjectsQuery(companyId));
  const roster = useQuery({ queryKey: queryKeys.agents.list(companyId), queryFn: () => agentsApi.list(companyId) });
  const [editor,setEditor] = useState<{ draft: ProjectTeamDraft; current?: ProjectTeam; ai?: boolean; startAt?: TeamFocus } | null>(null);
  const [newProject,setNewProject] = useState(false);
  const [asking,setAsking] = useState(params.has("design"));
  const [pickingTemplate,setPickingTemplate] = useState(false);
  const [confirm,setConfirm] = useState("");
  const members = useMemo(() => (roster.data ?? []).filter(a => a.companyId === companyId && !["terminated","pending_approval"].includes(a.status)),[roster.data,companyId]);
  const counts = useMemo(() => {
    const counts = new Map<string,number>();
    for (const p of projects.data ?? []) if(p.teamId) counts.set(p.teamId,(counts.get(p.teamId) ?? 0)+1);
    return counts;
  },[projects.data]);
  const team = teams.data?.teams.find(t => t.id===params.get("team")) ?? teams.data?.teams[0];
  const assigned = projects.data?.filter(p => p.teamId === team?.id) ?? [];
  const remove = useMutation({
    mutationFn: (id:string) => projectTeamsApi.remove(companyId,id),
    onSuccess: async () => {
      await client.invalidateQueries({queryKey:projectTeamsQuery(companyId).queryKey});
      setConfirm(""); setParams({});
    },
  });
  const err = teams.error ?? projects.error ?? roster.error;
  if(!teams.data || !projects.data || !roster.data) return err
    ? <p role="alert" className="text-sm text-destructive">{describeError(err).body}</p>
    : <PageSkeleton variant="list" />;
  const canEdit = teams.data.canEdit;
  const focus = team && readFocus(team,params);
  function show(target:ProjectTeam, next:TeamFocus, saved = false) {
    const search = new URLSearchParams({team:target.id});
    const design = params.get("design");
    if (design && !saved) search.set("design",design);
    if (next.panel !== "overview") {
      search.set("rev",String(target.revision));
      search.set("step",String(next.step+1));
      if (next.panel === "branch") search.set("branch","1");
      if (next.panel === "idea" || next.panel === "prototype" || next.panel === "release" || next.panel?.startsWith("milestone-")) search.set("gate",next.panel);
      if (next.view === "org") { search.set("view","org"); search.set("member",next.member); }
    }
    setParams(search,{replace:!saved,preventScrollReset:true});
  }
  const edit = team && canEdit ? () => setEditor({draft:teamDraft(team), current:team,
    startAt:focus && {...focus,panel:focus.panel === "overview" ? undefined : focus.panel}}) : undefined;
  return <div className="flex min-w-0 flex-col gap-3">
    {err && <p role="alert" className="text-sm text-destructive">刷新失败，暂时保留上次的内容。{describeError(err).body}
      <button className="ml-2 underline" onClick={()=>void Promise.all([teams.refetch(),projects.refetch(),roster.refetch()])}>重试</button>
    </p>}
    <header className="flex flex-wrap items-center justify-between gap-3">
      {team ? <div className="flex min-w-0 flex-wrap items-center gap-2">
        {teams.data.teams.length === 1 ? <h1 className="text-xl font-semibold wrap-anywhere">{team.name}</h1> :
          <NativeSelect className="w-auto max-w-full text-base font-semibold" aria-label="切换团队" value={team.id}
            onChange={e=>{setParams({team:e.target.value});setConfirm("");}}>
            {teams.data.teams.map(t => <option key={t.id} value={t.id}>
              {t.name} · {t.members.length} 人 · {counts.get(t.id) ?? 0} 个项目
            </option>)}
          </NativeSelect>}
        <span className="text-xs text-muted-foreground">第 {team.revision} 版</span>
        {canEdit && <Button className="md:hidden" size="sm" onClick={edit}><Pencil/> 编辑成员和流程</Button>}
      </div> : <h1 className="text-xl font-semibold">团队</h1>}
      {canEdit && <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => setPickingTemplate(true)}><LayoutTemplate/> 从模板新建</Button>
        <Button size="sm" variant="outline" onClick={() => setAsking(true)}><Sparkles/> AI 帮我组队</Button>
        <Button size="sm" variant={team ? "outline" : "default"} onClick={() => setEditor({draft:emptyTeam()})}><Plus/> 新建团队</Button>
        {team && <>
          <Button size="sm" variant="outline" onClick={()=>setEditor({draft:{...teamDraft(team),name:team.name+" 副本"},
            startAt:{...firstFocus(team),panel:"settings"}})}><Copy/> 复制</Button>
          <Button className="hidden md:inline-flex" size="sm" onClick={edit}><Pencil/> 编辑成员和流程</Button>
        </>}
      </div>}
    </header>
    {params.has("design") && !asking && !editor && <Button variant="outline" onClick={()=>setAsking(true)}>继续查看 AI 草案</Button>}
    {team && focus ? <>
      {team.purpose && <p className="hidden text-sm leading-relaxed wrap-anywhere text-muted-foreground md:line-clamp-2" title={team.purpose}>{team.purpose}</p>}
      <nav className="flex min-w-0 items-center gap-2 text-sm" aria-label="负责的项目">
        <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground"><Folder className="size-4"/>项目 · {assigned.length}</span>
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
          {assigned.length ? assigned.map(p => <Link key={p.id} to={projectUrl(p)+"/issues?view=flow"} title={p.name}
            className="flex shrink-0 items-center gap-1 rounded-md px-1 py-1.5 hover:bg-accent hover:underline sm:px-2">
            <span className="max-w-27 truncate sm:max-w-64">{p.name}</span><ArrowUpRight className="hidden size-3.5 text-muted-foreground sm:block"/></Link>) :
            <Link to="/projects" className="shrink-0 underline">分配已有项目</Link>}
        </div>
        <Button size="sm" variant="ghost" aria-label="新建项目" onClick={()=>setNewProject(true)}><Plus/><span className="hidden sm:inline">新建项目</span></Button>
      </nav>
      <section className="team-map team-map-preview flex min-w-0 overflow-hidden rounded-xl border bg-card shadow-xs" aria-label="团队分工与流程">
        <TeamWorkspace key={team.id} team={team} agents={members} focus={focus}
          onFocus={next=>show(team,next)} onEdit={edit}/>
      </section>
      {canEdit && <div className="flex flex-wrap items-center gap-2 text-sm">
        {confirm !== team.id ? <Button variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive"
          disabled={assigned.length>0} title={assigned.length ? "请先改派团队负责的项目" : undefined} onClick={()=>setConfirm(team.id)}>
          <Trash2/> 删除团队
        </Button> : <>
          删除团队配置？已有 Agent 和任务记录将保留。
          <Button variant="outline" size="sm" onClick={()=>setConfirm("")}>取消</Button>
          <Button variant="destructive" size="sm" disabled={remove.isPending || assigned.length>0} onClick={()=>remove.mutate(team.id)}>确认删除</Button>
          {remove.error && <p role="alert">{describeError(remove.error).body}</p>}
        </>}
      </div>}
    </> : <Card className="items-center gap-3 px-4 py-12 text-center">
      <Users className="size-8 text-muted-foreground"/>
      <h2 className="text-lg font-medium">为第一个项目组建团队</h2>
      <p className="max-w-lg text-sm leading-relaxed text-muted-foreground">{canEdit
        ? "从已有 Agent 中选择负责人和成员，再写下每一步的交付要求。也可以告诉 AI 你要做什么，先看它建议的分工。"
        : "请联系有权管理 Agent 的组织成员来创建团队。"}</p>
      <Link to="/agents/all" className="text-sm underline">查看已有 Agent（{members.length}）</Link>
    </Card>}
    {editor && <TeamEditor companyId={companyId} agents={members} current={editor.current} initial={editor.draft} fromAI={editor.ai} startAt={editor.startAt}
      onClose={()=>setEditor(null)} onSaved={(t,next)=>{setEditor(null);show(t,next,true);}}/>}
    {asking && <TeamDesigner key={params.get("design") ?? "new"} companyId={companyId} agents={members} request={params.get("design")} onClose={()=>setAsking(false)}
      onRestart={()=>setParams({})}
      onStarted={id=>setParams({design:id})} onDraft={draft=>{setAsking(false); setEditor({draft,ai:true});}} />}
    {pickingTemplate && <TeamTemplateDialog agents={members} onClose={()=>setPickingTemplate(false)}
      onApply={draft=>{setPickingTemplate(false); setEditor({draft});}} />}
    {newProject && team && <NewProjectForm companyId={companyId} teamId={team.id} onClose={()=>setNewProject(false)}
      onCreated={p=>navigate(projectUrl(p)+"/issues")} />}
  </div>;
}
