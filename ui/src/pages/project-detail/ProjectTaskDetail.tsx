import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Agent, Issue, IssueRecentComments } from "@paperclipai/shared";
import { ArrowUpRight, FileText, History, Pencil, Play, RotateCcw } from "lucide-react";
import { activityApi, type RunForIssue } from "@/api/activity";
import { heartbeatsApi } from "@/api/heartbeats";
import { issuesApi } from "@/api/issues";
import { authApi } from "@/api/auth";
import { describeError } from "@/api/errors";
import { MarkdownBody } from "@/components/MarkdownBody";
import { QueryErrorState, useQueryView } from "@/components/QueryView";
import { StatusBadge } from "@/components/StatusBadge";
import { StatusIcon } from "@/components/StatusIcon";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToastActions } from "@/context/ToastContext";
import { useUpdateIssueMutation } from "@/hooks/useUpdateIssueMutation";
import { useRetryNowMutation } from "@/hooks/useRetryNowMutation";
import { isLiveRunStatus } from "@/lib/liveIssueIds";
import { queryKeys } from "@/lib/queryKeys";
import { Link } from "@/lib/router";
import { taskStatusIconProps } from "@/lib/task-status-presentation";
import { formatDateTime, issueUrl } from "@/lib/utils";
import { isTaskRun, pendingTaskRetry, runActivityText, runUnavailableReason, STEP_GUIDE, stepOwner, stepStatusLabel, stepStatuses, taskDocumentLinks, taskUpdate, type ProjectTaskRow, type TaskDraft } from "./project-tasks";
import { StepDocument } from "./StepDocument";
import { StepDecisions } from "./StepDecisions";
import { useStepRequests } from "./step-decisions";
import type { TaskFlowItem } from "@/lib/project-task-flow";

interface DetailProps {
  row: ProjectTaskRow;
  agents: ReadonlyMap<string, Agent>;
  live: boolean;
  paused: boolean;
  onBeginEdit?: () => void;
  onRename: () => void;
  flow: ReadonlyMap<string, TaskFlowItem>;
  onFollow: (id: string) => void;
}

export function ProjectTaskDetail(props: DetailProps) {
  const { row } = props;
  // Collection rows can omit or truncate the body. Never edit a list preview.
  const detail = useQueryView<Issue>(useQuery({
    queryKey: queryKeys.issues.detail(row.id),
    queryFn: ({ signal }) => issuesApi.get(row.id, { signal }),
  }));
  if (detail.kind === "error") return (
    <QueryErrorState error={detail.error} action="load this task" onRetry={detail.retry} retrying={detail.isFetching} />
  );
  const task = detail.data;
  if (!task) return <p role="status" className="text-sm text-muted-foreground">正在读取任务…</p>;
  if (task.id !== row.id || task.companyId !== row.companyId || task.projectId !== row.projectId) {
    return <p role="alert" className="text-sm">该任务已移出当前项目。</p>;
  }
  return <TaskInspector {...props} task={task} />;
}

function StepRunActivity({ task, runId }: { task: Issue; runId: string }) {
  const query = useQuery({
    queryKey: queryKeys.runDetail(runId),
    queryFn: () => heartbeatsApi.get(runId),
    refetchInterval: q => q.state.data?.status === "queued" ? 5_000 : q.state.data?.status === "running" ? 15_000 : false,
  });
  const run = query.data;
  if (query.error) return <p role="alert" className="text-sm text-destructive">
    读取运行状态失败。<button className="underline" onClick={() => void query.refetch()}>重试</button>
  </p>;
  if (!run || run.companyId !== task.companyId || run.id !== runId || (run.issueId && run.issueId !== task.id)) return null;
  const activity = runActivityText({ ...run, silence: run.outputSilence?.level }, Date.now());
  if (!activity) return null;
  return <div className="space-y-1 rounded-md bg-muted p-3 text-sm">
    <p>{activity}</p>
    <Link to={`/agents/${run.agentId}/runs/${run.id}`} data-open-separately target="_blank" rel="noopener noreferrer"
      className="inline-flex items-center gap-1 text-xs text-muted-foreground underline">查看运行记录 <ArrowUpRight className="size-3" /></Link>
  </div>;
}

function TaskInspector({ task, row, agents, live, paused, onRename, flow, onFollow, onBeginEdit }: DetailProps & { task: Issue }) {
  const { pushToast } = useToastActions();
  const [draft, setDraft] = useState<TaskDraft | null>(null);
  const retry = pendingTaskRetry(task);
  const retryNow = useRetryNowMutation(task.id);
  const runs = useQueryView<RunForIssue[]>(useQuery({
    queryKey: [...queryKeys.issues.runs(task.id), "project-preview"],
    queryFn: () => activityApi.recentRunsForIssue(task.id),
  }));
  const comments = useQueryView<IssueRecentComments>(useQuery({
    queryKey: [...queryKeys.issues.comments(task.id), "project-preview"],
    queryFn: () => issuesApi.recentComments(task.id),
  }));
  const update = useUpdateIssueMutation({
    companyId: task.companyId,
    invalidateKeys: [
      queryKeys.issues.list(task.companyId),
      queryKeys.issues.comments(task.id),
      queryKeys.issues.runs(task.id),
      ...(task.identifier ? [queryKeys.issues.detail(task.identifier)] : []),
    ],
    onSuccess: (_, { data }) => {
      setDraft(null);
      if (!retry || !data.comment) {
        pushToast({ title: data.comment ? "已提交执行请求" : "任务已保存", body: task.identifier ?? task.title, tone: "success" });
      }
    },
  });
  const recent = runs.data ?? [];
  const taskRuns = recent.filter(run => isTaskRun(task, run));
  const activeRunId = taskRuns.find(run => run.contextIssueId === task.id && isLiveRunStatus(run.status))?.runId
    ?? (task.executionRunId !== retry?.runId ? task.executionRunId : null);
  const guide = task.documentSummaries?.find(doc => doc.key === STEP_GUIDE && doc.issueId === task.id && doc.companyId === task.companyId);
  const documents = taskDocumentLinks(task).filter(doc => doc.id !== guide?.id);
  const parent = task.parentId ? flow.get(task.parentId)?.task : undefined;
  const source = task.originIssueId ? flow.get(task.originIssueId)?.task : undefined;
  const lastReply = comments.data?.comments.find(comment => comment.authorAgentId);
  const agent = task.assigneeAgentId ? agents.get(task.assigneeAgentId) : null;
  const owner = task.assigneeAgentId ? stepOwner(agent?.name) : task.assigneeUserId ? "人工处理" : "还未分配";
  const item = flow.get(task.id);
  const review = task.executionState?.teamReview;
  const waitingForHuman = review && task.executionState?.status === "pending" && task.executionState.currentParticipant?.type === "user";
  const session = useQuery({queryKey:queryKeys.auth.session,queryFn:()=>authApi.getSession(),enabled:Boolean(waitingForHuman)});
  const canResolve = waitingForHuman && task.assigneeUserId && task.assigneeUserId ===
    (session.data?.user?.id ?? session.data?.session.userId);
  const [verdict, setVerdict] = useState("");
  const attention = task.blockedInboxAttention ?? row.blockedInboxAttention;
  const requests = useStepRequests(task.companyId, task.id);
  const pendingDecision = requests.interactions.some(i => i.status === "pending")
    || requests.approvals.some(a => a.status === "pending" || a.status === "revision_requested");
  const reason = (waitingForHuman ? "已达到退回上限，请由人工负责人查看意见并作出决定。" : null)
    ?? (pendingDecision ? "已有审批请求，请在下方查看。无需重新执行任务。" : null)
    ?? runUnavailableReason(task, live || taskRuns.some(run => isLiveRunStatus(run.status)), paused)
    ?? (agent?.status === "paused" ? "请先恢复负责人的运行状态，再执行这一步。" : null);
  const hasRun = taskRuns.length > 0 || Boolean(task.startedAt) || task.status === "done" || task.status === "cancelled";
  const label = retry ? "立即重试" : hasRun ? "重新执行" : "开始执行";
  const pending = update.isPending || retryNow.isPending;
  const dirty = draft && (draft.title.trim() !== task.title || draft.description !== (task.description ?? ""));
  const submit = (run: boolean) => {
    if (pending || (run && reason) || (draft && !draft.title.trim())) return;
    const data = taskUpdate(task, draft, run);
    // An optimistic rename must not filter the editor out of the page before
    // the save succeeds, or the draft and its retry action would disappear.
    if (data.title) onRename();
    if (run && retry && Object.keys(data).length === 0) {
      setDraft(null);
      retryNow.mutate();
      return;
    }
    update.mutate({ id: task.id, data }, {
      onSuccess: () => {
        if (run && retry) retryNow.mutate();
      },
    });
  };

  return (
    <div className="min-w-0 space-y-5">
      <header className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <StatusIcon {...taskStatusIconProps(task)} />
            <span className="text-sm font-medium">{stepStatusLabel({ ...task, blockedInboxAttention: attention }, agents)}</span>
            <span className="font-mono text-xs text-muted-foreground">{task.identifier}</span>
          </div>
          <Link to={issueUrl(task)} target="_blank" rel="noopener noreferrer" data-open-separately disableIssueQuicklook
            className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
            在新标签页打开任务 <ArrowUpRight className="size-4" />
          </Link>
        </div>
        <h3 className="text-lg font-semibold leading-snug wrap-anywhere">{guide?.title || task.title}</h3>
        {(parent || source) && (
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {parent && <button type="button" title={parent.title} onClick={() => onFollow(parent.id)}>
              所属任务 <span className="text-foreground underline underline-offset-2">{parent.assigneeAgentId && stepOwner(agents.get(parent.assigneeAgentId)?.name)} <span className="font-mono">{parent.identifier ?? parent.title}</span></span>
            </button>}
            {source && source.id !== parent?.id && <button type="button" title={source.title} onClick={() => onFollow(source.id)}>
              派单来源 <span className="text-foreground underline underline-offset-2">{source.assigneeAgentId && stepOwner(agents.get(source.assigneeAgentId)?.name)} <span className="font-mono">{source.identifier ?? source.title}</span></span>
            </button>}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="min-w-0 text-sm text-muted-foreground" title={agent?.name}>
            {task.assigneeAgentId ? `由${owner}负责` : owner}
            {item && item.total > 0 && `，子任务已完成 ${item.done} / ${item.total}`}
          </span>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" disabled={pending || task.descriptionTruncated}
              onClick={() => {
                onBeginEdit?.();
                setDraft({ title: task.title, description: task.description ?? "" });
              }}>
              <Pencil /> 修改指令
            </Button>
            <Button size="sm" disabled={pending || Boolean(reason)} onClick={() => submit(true)}>
              {hasRun ? <RotateCcw /> : <Play />} {pending && !draft ? "正在提交…" : label}
            </Button>
          </div>
        </div>
        {activeRunId && <StepRunActivity task={task} runId={activeRunId} />}
        {reason && !pendingDecision && (!activeRunId || paused) && <p className="text-sm text-muted-foreground">{reason}</p>}
        {retry?.scheduledRetryAt && !activeRunId && (
          <p className="text-sm text-muted-foreground">下次自动重试时间为 {formatDateTime(retry.scheduledRetryAt)}。</p>
        )}
      </header>
      {review && <section className="space-y-1 rounded-lg border p-3 text-sm leading-relaxed wrap-anywhere">
        <h4 className="font-semibold">{waitingForHuman ? "已停止自动退回" : task.executionState?.status === "completed" ? "复核已通过"
          : task.executionState?.status === "changes_requested" ? "已退回，等待处理" :
            task.executionState?.status === "pending" ? "等待复核" : "等待提交复核"}
          {" · "}本轮已退回 {Math.min(review.maxReturns,task.executionState?.changesRequestedCount ?? 0)} / {review.maxReturns} 次
        </h4>
        <p>{review.condition}，退给{agents.get(review.agentId)?.name ?? "提交人"}。{review.action}</p>
        <p className="text-muted-foreground">处理好或有异议，都要附上证据交回{agents.get(review.reviewerAgentId)?.name ?? "检查人"}。{review.pass}后才能继续。</p>
        {canResolve && <div className="space-y-2 pt-2">
          <Textarea value={verdict} onChange={e=>setVerdict(e.target.value)} disabled={pending}
            aria-label="处理分歧的依据" placeholder="说明通过的依据，或还需要补什么证据。再次退回会开启新一轮。"/>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={pending || !verdict.trim() || pendingDecision}
              onClick={()=>update.mutate({id:task.id,data:{status:"in_progress",comment:verdict.trim()}},{onSuccess:()=>setVerdict("")})}>
              退回并开启新一轮
            </Button>
            <Button size="sm" disabled={pending || !verdict.trim() || pendingDecision}
              onClick={()=>update.mutate({id:task.id,data:{status:"done",comment:verdict.trim()}},{onSuccess:()=>setVerdict("")})}>
              复核通过
            </Button>
          </div>
          {update.error && <p role="alert" className="text-destructive">{describeError(update.error).body}</p>}
        </div>}
        {waitingForHuman && !canResolve && <Link target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline" to={issueUrl(task)}>
          打开任务处理分歧<ArrowUpRight className="size-4"/>
        </Link>}
      </section>}
      <StepDecisions task={task} requests={requests} agents={agents} flow={flow} live={live} onFollow={onFollow} />
      {documents.length > 0 && (
        <section className="space-y-2 border-t pt-4">
          <h4 className="text-sm font-semibold">这一步交付了什么</h4>
          <ul className="space-y-1">
            {documents.map(doc => (
              <li key={doc.id}>
                <Link to={doc.to} disableIssueQuicklook className="flex items-start gap-2 rounded-md py-1 text-sm hover:underline">
                  <FileText className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  <span className="wrap-anywhere">{doc.title}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {guide && <div className="border-t pt-4">
        <StepDocument task={task} docKey={STEP_GUIDE} inline />
      </div>}
      {([["这一步需要先完成的任务", task.blockedBy], ["哪些任务依赖这一步", task.blocks]] as const).map(([label, relations]) =>
        relations && relations.length > 0 && (
        <section key={label} className="space-y-2 border-t pt-4">
          <h4 className="text-sm font-medium">{label}</h4>
          <ul className="max-h-48 space-y-1 overflow-auto">
            {relations.map(dep => {
              if ("locked" in dep && dep.locked) return <li key={dep.id} className="text-sm text-muted-foreground">私密任务</li>;
              const content = <>
                <StatusIcon {...taskStatusIconProps(dep)} />
                <span className="shrink-0 font-mono text-xs text-muted-foreground">{dep.identifier}</span>
                <span className="truncate" title={dep.title}>{dep.title}</span>
              </>;
              const style = "flex w-full items-center gap-2 rounded-md py-1 text-sm hover:underline";
              return <li key={dep.id}>{flow.has(dep.id)
                ? <button type="button" onClick={() => onFollow(dep.id)} className={style}>{content}</button>
                : <Link to={issueUrl(dep)} className={style}>{content}</Link>}
              </li>;
            })}
          </ul>
        </section>
      ))}
      {comments.kind === "error" ? (
        <QueryErrorState size="inline" action="load recent replies" error={comments.error} onRetry={comments.retry} />
      ) : lastReply ? (
        <details data-step-source open={!guide} className="space-y-3 border-t pt-4">
          <summary className="cursor-pointer text-sm font-semibold">查看最新回复原文</summary>
          <MarkdownBody className="step-reading text-sm wrap-anywhere" replayContent="work" softBreaks>{lastReply.body}</MarkdownBody>
        </details>
      ) : null}
      <details data-step-source open={!guide && !lastReply} className="space-y-3 border-t pt-4">
        <summary className="cursor-pointer text-sm font-semibold">查看任务原文和执行要求</summary>
        {guide && <p className="text-sm text-muted-foreground">{task.title}</p>}
        {task.description
          ? <MarkdownBody className="step-reading text-sm wrap-anywhere" replayContent="work" softBreaks>{task.description}</MarkdownBody>
          : <p className="text-sm text-muted-foreground">还没有填写任务指令。</p>}
      </details>
      <section className="space-y-2 border-t pt-4">
        <h4 className="flex items-center gap-2 text-sm font-medium"><History className="size-4" /> 最近的执行记录</h4>
        {runs.kind === "error" ? (
          <QueryErrorState size="inline" action="load recent runs" error={runs.error} onRetry={runs.retry} />
        ) : !runs.data || !recent.length ? (
          <p className="text-sm text-muted-foreground">{runs.data ? "这一步还没有执行过。" : "正在读取执行记录…"}</p>
        ) : (
          <ul className="divide-y">
            {recent.slice(0, 5).map(run => (
              <li key={run.runId}>
                <Link to={`/agents/${run.agentId}/runs/${run.runId}`} target="_blank" rel="noopener noreferrer"
                  data-open-separately className="block rounded-md py-2 hover:bg-accent/50">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge status={run.status} label={stepStatuses[run.status]} />
                    <span className="truncate text-sm">{stepOwner(agents.get(run.agentId)?.name)}</span>
                    {!isTaskRun(task, run) && <span className="text-xs text-muted-foreground">关联任务的记录</span>}
                    <span className="text-xs text-muted-foreground">{new Date(run.startedAt ?? run.createdAt).toLocaleString("zh-CN", {dateStyle:"medium",timeStyle:"short"})}</span>
                    <ArrowUpRight className="ml-auto size-4 text-muted-foreground" />
                  </div>
                  {run.error && <p className="mt-1 line-clamp-2 text-sm text-destructive wrap-anywhere">{run.error}</p>}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      <Dialog open={Boolean(draft)} onOpenChange={open => { if (!open && !update.isPending) setDraft(null); }}>
        {draft && (
          <DialogContent className="max-h-(--sz-calc-18) overflow-y-auto sm:max-w-2xl" aria-describedby={undefined}
            onInteractOutside={event => { if (dirty) event.preventDefault(); }}>
            <DialogHeader><DialogTitle>修改任务 {task.identifier}</DialogTitle></DialogHeader>
            <label className="space-y-2 text-sm font-medium">
              任务名称
              <Input value={draft.title} disabled={update.isPending} onChange={event => setDraft({ ...draft, title: event.target.value })} />
            </label>
            <label className="space-y-2 text-sm font-medium">
              请说明需要执行的工作和预期结果
              <Textarea autoFocus value={draft.description} className="max-h-96 min-h-48 font-normal" disabled={update.isPending}
                onChange={event => setDraft({ ...draft, description: event.target.value })} />
            </label>
            {reason && <p className="text-sm text-muted-foreground">{reason}</p>}
            {update.error && <p role="alert" className="text-sm text-destructive">{describeError(update.error).body}</p>}
            <footer className="flex flex-wrap items-center justify-between gap-2">
              <Button size="sm" variant="ghost" disabled={update.isPending} onClick={() => setDraft(null)}>取消</Button>
              <div className="flex items-center gap-2">
                <Button size="sm" variant={reason ? "default" : "outline"} disabled={!dirty || !draft.title.trim() || update.isPending} onClick={() => submit(false)}>仅保存</Button>
                {!reason && <Button size="sm" disabled={!draft.title.trim() || update.isPending} onClick={() => submit(true)}>
                  <Play /> {retry ? "保存并立即重试" : hasRun ? "保存并重新执行" : "保存并执行"}
                </Button>}
              </div>
            </footer>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
