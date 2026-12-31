import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Redo2, Settings2, Undo2 } from "lucide-react";
import { projectTeamSchema, type Agent, type ProjectTeamDraft, type ProjectTeam } from "@paperclipai/shared";
import { projectTeamsApi, projectTeamsQuery } from "@/api/projectTeams";
import { describeError } from "@/api/errors";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { firstFocus, TeamWorkspace, type TeamFocus } from "./TeamWorkspace";

type Snapshot = { team: ProjectTeamDraft; focus: TeamFocus };

export function TeamEditor({ companyId, agents, current, initial, startAt, onClose, onSaved, fromAI }: {
  companyId: string; agents: Agent[]; current?: ProjectTeam; initial: ProjectTeamDraft; fromAI?: boolean;
  startAt?: TeamFocus; onClose: () => void; onSaved: (team: ProjectTeam, focus: TeamFocus) => void;
}) {
  const [team, setTeam] = useState(initial);
  const [focus, setFocus] = useState(() => startAt ?? firstFocus(initial));
  const [invalid, setInvalid] = useState("");
  const [discard, setDiscard] = useState(false);
  const history = useRef<{undo:Snapshot[]; redo:Snapshot[]; field?:string}>({undo:[],redo:[]});
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: (draft: ProjectTeamDraft) => current
      ? projectTeamsApi.update(companyId, current, draft)
      : projectTeamsApi.create(companyId, draft),
    onSuccess: async result => {
      await queryClient.invalidateQueries({queryKey:projectTeamsQuery(companyId).queryKey});
      onSaved(result,focus);
    },
  });
  function select(next: TeamFocus) {
    setFocus(next);
    history.current.field = undefined;
    setDiscard(false);
  }
  function restore(direction: "undo" | "redo") {
    const stack = history.current;
    const snapshot = stack[direction].pop();
    if (!snapshot) return;
    stack[direction === "undo" ? "redo" : "undo"].push({team,focus});
    setTeam(snapshot.team);
    select(snapshot.focus);
    setInvalid("");
    save.reset();
  }
  function change(next: ProjectTeamDraft, target: TeamFocus, field?: string) {
    const stack = history.current;
    // A series of keystrokes in one input is one undo action.
    if (!field || stack.field !== field) {
      stack.undo.push({team,focus});
      if (stack.undo.length > 50) stack.undo.shift();
    }
    stack.redo = [];
    stack.field = field;
    setTeam(next);
    setFocus(target);
    setInvalid("");
    setDiscard(false);
    if (save.error) save.reset();
  }
  function close() {
    if (save.isPending) return;
    if (team !== initial) setDiscard(true);
    else onClose();
  }
  function submit() {
    const available = new Set(agents.map(a => a.id));
    const missing = team.members.find(m => !available.has(m.agentId));
    if (missing) {
      select({...focus,view:"org",member:missing.agentId,panel:undefined});
      setInvalid("这位成员已不可用，请先移出团队，再为原有步骤重新分配执行人。");
      return;
    }
    const result = projectTeamSchema.safeParse(team);
    if (result.success) { save.mutate(result.data); return; }
    const issue = result.error.issues[0];
    const index = Number(issue.path[1]) || 0;
    if (!team.name.trim() || !team.members.length) {
      select({...focus,view:"org",panel:"settings"});
      setInvalid(!team.name.trim() ? "请在团队设置里填写名称。" : "请先选择一位成员作为负责人。");
    } else if (issue.path[0] === "ssotPaths") {
      select({...focus,panel:"settings"});
      setInvalid(issue.message);
    } else if (issue.path[0] === "verificationChecks") {
      select({...focus,panel:"settings"});
      setInvalid(issue.code === "custom" ? issue.message : "请补全自动化门禁的名称和通过标准（或移除空白项）。");
    } else if (issue.path[2] === "endsPrototype") {
      select({...focus,view:"flow",step:index,panel:"settings"});
      setInvalid(issue.message);
    } else if (issue.path[2] === "gateLabel") {
      select({...focus,view:"flow",step:index,panel:undefined});
      setInvalid(issue.message);
    } else if (issue.path[0] === "steps") {
      const branch = issue.path[2] === "returnRule";
      select({...focus,view:"flow",step:index,panel:branch ? "branch" : undefined});
      setInvalid(!team.steps.length ? "请先添加一个步骤。" : branch
        ? issue.code === "custom" ? issue.message : `请补全第 ${index+1} 步的条件、退回接收人和处理要求。`
        : `请补全第 ${index+1} 步的名称、执行人和执行要求。`);
    } else {
      select({...focus,view:"org",member:team.members[index]?.agentId ?? team.leadAgentId,panel:undefined});
      setInvalid(issue.code === "custom" ? issue.message : "请为这位成员填写岗位。");
    }
  }
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent aria-describedby={undefined} onInteractOutside={e => e.preventDefault()}
      className="flex h-dvh max-w-full flex-col gap-0 overflow-hidden rounded-none p-0 max-md:top-0 sm:max-w-full md:h-(--sz-calc-18) md:max-w-(--sz-calc-43) md:rounded-xl">
      <header className="flex flex-wrap items-center gap-2 border-b px-3 py-2 pr-12 sm:gap-3 sm:pl-5">
        <DialogTitle className="min-w-0 flex-1 truncate leading-normal">
          {current ? "编辑团队" : fromAI ? "确认 AI 提出的分工" : "新建团队"}
          {team.name.trim() && <span className="ml-3 hidden text-base font-normal text-muted-foreground sm:inline">{team.name}</span>}
        </DialogTitle>
        <div className="flex items-center gap-1">
          <Button size="icon-sm" variant="ghost" aria-label="撤销" title="撤销" disabled={!history.current.undo.length || save.isPending}
            onClick={() => restore("undo")}><Undo2/></Button>
          <Button size="icon-sm" variant="ghost" aria-label="重做" title="重做" disabled={!history.current.redo.length || save.isPending}
            onClick={() => restore("redo")}><Redo2/></Button>
        </div>
        <Button size="sm" variant={focus.panel === "settings" ? "secondary" : "outline"} disabled={save.isPending}
          onClick={() => select({...focus,panel:focus.panel === "settings" ? undefined : "settings"})}>
          <Settings2/>团队设置
        </Button>
      </header>
      <div className="team-map flex min-h-0 flex-1" inert={save.isPending}>
        <TeamWorkspace agents={agents} team={team} focus={focus} onFocus={select} onChange={change}/>
      </div>
      {(invalid || save.error) && <p role="alert" className="border-t px-4 py-2 text-sm text-destructive">{invalid || describeError(save.error).body}</p>}
      <footer className="flex items-center justify-between gap-2 border-t px-3 py-2 sm:px-5 sm:py-3">
        {discard ? <>
          <Button variant="outline" onClick={() => setDiscard(false)}>继续编辑</Button>
          <p role="alert" className="text-sm">有修改尚未保存。</p>
          <Button variant="destructive" onClick={onClose}>放弃修改</Button>
        </> : <>
          <Button variant="ghost" disabled={save.isPending} onClick={close}>取消</Button>
          <p className="text-xs text-muted-foreground">{current ? "仅对下次发起的流程生效，已有任务保持不变。" : "创建团队后，可以分配给多个项目。"}</p>
          <Button disabled={save.isPending || (!!current && team === initial)} onClick={submit}>
            {save.isPending ? "保存中…" : current ? "保存新版本" : "确认创建团队"}
          </Button>
        </>}
      </footer>
    </DialogContent>
  </Dialog>;
}
