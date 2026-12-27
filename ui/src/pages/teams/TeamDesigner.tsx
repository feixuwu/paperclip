import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { isUuidLike, type Agent, type ProjectTeamDraft } from "@paperclipai/shared";
import { Sparkles } from "lucide-react";
import { issuesApi } from "@/api/issues";
import { authApi } from "@/api/auth";
import { describeError } from "@/api/errors";
import { queryKeys } from "@/lib/queryKeys";
import { createUuid } from "@/lib/uuid";
import { Link } from "@/lib/router";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { draftPrompt, parseDraft, recentDesigns, teamDesignSearch, teamDesignTitle } from "./team-model";
import { stepStatuses } from "../project-detail/project-tasks";

function PreviousDesigns({ companyId, onSelect }: { companyId: string; onSelect: (id: string) => void }) {
  const session = useQuery({ queryKey: queryKeys.auth.session, queryFn: () => authApi.getSession() });
  const userId = session.data?.user.id ?? session.data?.session.userId;
  const recent = useQuery({
    queryKey: [...queryKeys.issues.list(companyId), "team-designs", userId],
    queryFn: ({ signal }) => issuesApi.listCompact(companyId, {
      projection: "index", q: teamDesignSearch, inboxArchivedByUserId: "me",
      sortField: "created", sortDir: "desc", limit: 20,
    }, { signal }),
    enabled: Boolean(userId),
  });
  const err = session.error ?? recent.error;
  if (err) return <p role="alert" className="text-sm text-destructive">读取旧草案失败。{describeError(err).body}</p>;
  if (!userId || !recent.data) return null;
  const designs = recentDesigns(recent.data, companyId, userId);
  if (!designs.length) return null;
  return (
    <div className="space-y-1 border-t pt-3 text-sm">
      <h3 className="font-medium">继续查看最近的方案</h3>
      {designs.map(task => (
        <button key={task.id} type="button" onClick={() => onSelect(task.id)}
          className="flex w-full items-center gap-2 rounded-md p-2 text-left hover:bg-accent">
          <span className="shrink-0 text-xs text-muted-foreground">{task.identifier}</span>
          <span className="min-w-0 flex-1 truncate">{task.title.slice(teamDesignTitle.length)}</span>
          <span className="shrink-0 text-xs text-muted-foreground">{stepStatuses[task.status]}</span>
        </button>
      ))}
    </div>
  );
}

interface Props {
  companyId: string; agents: Agent[]; request: string | null;
  onClose: () => void; onRestart: () => void; onStarted: (id: string) => void; onDraft: (data: ProjectTeamDraft) => void;
}

export function TeamDesigner({ companyId, agents, request, onClose, onStarted, onDraft, onRestart }: Props) {
  const [goal, setGoal] = useState("");
  const available = agents.filter(a => a.status !== "paused" && a.lifecycleState === "ready");
  const [planner, setPlanner] = useState("");
  const [token] = useState(createUuid);
  const [manual, setManual] = useState("");
  const [problem, setProblem] = useState("");
  const start = useMutation({
    mutationFn: () => issuesApi.create(companyId, {
      title: teamDesignTitle + goal.trim().slice(0, 60), description: draftPrompt(goal.trim(), agents),
      assigneeAgentId: planner, status: "todo", priority: "medium", visibility: "private", idempotencyKey: token,
    }),
    onSuccess: issue => onStarted(issue.id),
  });
  const job = useQuery({
    queryKey: queryKeys.issues.detail(request ?? ""),
    queryFn: () => issuesApi.get(request!), enabled: isUuidLike(request),
  });
  const result = job.data?.companyId === companyId && job.data.id === request &&
    job.data.visibility === "private" && job.data.title.startsWith(teamDesignTitle) ? job.data : null;
  const doc = result?.documentSummaries?.find(d => d.key === "team-draft");
  const draft = useQuery({
    queryKey: [...queryKeys.issues.comments(request ?? ""), "team-draft", doc?.latestRevisionId ?? null, result?.status],
    enabled: Boolean(result),
    queryFn: async () => {
      if (doc) return (await issuesApi.getDocument(result!.id, "team-draft")).body;
      const { comments } = await issuesApi.recentComments(result!.id);
      return comments.find(c => c.authorAgentId === result!.assigneeAgentId && c.body.includes("{"))?.body ?? "";
    },
  });
  function read(text: string) {
    try { onDraft(parseDraft(text, agents)); }
    catch (e) { setProblem((e as Error).message); setManual(text); }
  }
  const err = start.error ?? job.error ?? draft.error;
  return <Dialog open onOpenChange={open => { if (!open && !start.isPending) onClose(); }}>
    <DialogContent className="max-h-(--sz-calc-18) overflow-y-auto sm:max-w-xl" aria-describedby={undefined}>
      <DialogHeader><DialogTitle>让 AI 帮你组队</DialogTitle></DialogHeader>
      {!request ? <>
        <label className="grid gap-2 text-sm font-medium">你希望这支团队做什么？
          <Textarea rows={5} value={goal} onChange={e => setGoal(e.target.value)} maxLength={4000}
            placeholder="例如，我需要一支做快节奏策略游戏的团队。先让两位策划独立评审，等我确认后再开发，最后由测试人员验收。"/>
        </label>
        <label className="grid gap-2 text-sm font-medium">请哪位 Agent 起草方案？
          <NativeSelect value={planner} onChange={e => setPlanner(e.target.value)}>
            <option value="">选择一位可以运行的 Agent</option>
            {available.map(a => <option key={a.id} value={a.id}>{a.name} · {a.adapterType}</option>)}
          </NativeSelect>
        </label>
        {!available.length && <Link to="/agents/new" target="_blank" rel="noreferrer" className="text-sm underline">先接入一位能运行的 Agent ↗</Link>}
        <p className="text-sm leading-relaxed text-muted-foreground">将新建一条私密设计任务，交给所选 Agent，使用它已有的模型、权限和预算。它会收到你的需求和当前组织的候选成员名单。你可以逐项修改方案，确认后才会保存团队。</p>
        {!start.isPending && <PreviousDesigns companyId={companyId} onSelect={onStarted} />}
      </> : <>
        {result && <p className="text-sm font-medium wrap-anywhere">{result.title.slice(teamDesignTitle.length)}</p>}
        <p className="text-sm leading-relaxed">{!isUuidLike(request) || (job.data && !result) ? "这条链接不属于当前组织的组队任务。可以另起一份草案。" :
          draft.data ? "已经收到方案。请先核对角色、上下级和工作步骤。" :
          result?.scheduledRetry ? "上一次运行没有成功。系统已安排重试，你可以打开设计任务查看原因。" :
          result?.status === "done" ? "设计任务已结束，但还没读取到结构完整的草案。可以打开任务核对回复。" :
          result?.status === "cancelled" || result?.status === "blocked" ? "设计任务目前无法继续，请查看任务详情。" :
          "Agent 正在从现有成员中选择人选，写出分工和执行步骤。可以离开本页，稍后从「AI 帮我组队」继续查看。"}</p>
        <div className="flex flex-wrap items-center gap-3">
          {result && <Link className="text-sm underline" to={`/issues/${result.id}`} target="_blank" rel="noreferrer">查看设计任务 {result.identifier} ↗</Link>}
          <Button size="sm" variant="outline" disabled={!isUuidLike(request) || job.isFetching || draft.isFetching} onClick={async () => {
            await job.refetch(); if (result) await draft.refetch();
          }}>刷新结果</Button>
          <Button size="sm" variant="ghost" onClick={onRestart}>另起一份草案</Button>
        </div>
        {(problem || result?.status === "done" && !draft.data) && <Textarea value={manual} rows={8} placeholder="在这里校正方案 JSON" onChange={e=>setManual(e.target.value)} />}
      </>}
      {(problem || err) && <p role="alert" className="text-sm text-destructive">{problem || describeError(err).body}</p>}
      <footer className="flex flex-wrap justify-between gap-2">
        <Button variant="ghost" disabled={start.isPending} onClick={onClose}>{request ? "稍后查看" : "取消"}</Button>
        {request ? <Button disabled={!result || (!draft.data && !manual)} onClick={() => read(manual || draft.data || "")}>检查并编辑草案</Button> :
          <Button disabled={!planner || !goal.trim() || start.isPending} onClick={() => start.mutate()}><Sparkles/>{start.isPending ? "提交中…" : "生成团队草案"}</Button>}
      </footer>
    </DialogContent>
  </Dialog>;
}
