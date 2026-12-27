import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Agent, Approval, Issue } from "@paperclipai/shared";
import { ArrowUpRight, CheckCircle2 } from "lucide-react";
import { approvalsApi } from "@/api/approvals";
import { authApi } from "@/api/auth";
import { describeError } from "@/api/errors";
import { AttentionInteractionResolver } from "@/components/AttentionInteractionResolver";
import { ApprovalPayloadRenderer } from "@/components/ApprovalPayload";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { queryKeys } from "@/lib/queryKeys";
import { Link } from "@/lib/router";
import { issueUrl } from "@/lib/utils";
import type { ProjectTaskRow, TaskFlowItem } from "@/lib/project-task-flow";
import { stepOwner, stepStatusLabel } from "./project-tasks";
import { decisionHistory, type useStepRequests } from "./step-decisions";

type Action = "approve" | "reject" | "cancel";

function LinkedApproval({ approval, onChange }: { approval: Approval; onChange: () => void }) {
  const [note, setNote] = useState("");
  const [withdraw, setWithdraw] = useState(false);
  const client = useQueryClient();
  const action = useMutation({
    mutationFn: (choice: Action) => approvalsApi[choice](approval.id, note.trim() || undefined),
    onSuccess: result => {
      client.setQueryData(queryKeys.approvals.detail(result.id), result);
      client.setQueriesData<Approval[]>({ queryKey: ["issues", "approvals"] },
        rows => rows?.map(row => row.id === result.id ? result : row));
      void client.invalidateQueries({ queryKey: ["approvals", result.companyId] });
      void client.invalidateQueries({ queryKey: ["issues", "approvals"] });
      void client.invalidateQueries({ queryKey: queryKeys.agents.list(result.companyId) });
      onChange();
    },
  });
  return <div className="space-y-3 rounded-lg border p-3 text-sm wrap-anywhere">
    <ApprovalPayloadRenderer type={approval.type} payload={approval.payload} />
    {approval.type === "budget_override_required" ? (
      <Link target="_blank" data-open-separately to={`/approvals/${approval.id}`} className="underline">查看预算限制</Link>
    ) : <>
      <Textarea aria-label="审批意见" placeholder={withdraw ? "请填写撤回的原因" : "审批意见（选填）"} rows={2}
        disabled={action.isPending} value={note} onChange={event => setNote(event.target.value)} />
      {withdraw && <p>撤回只关闭这张审批单，会通知申请人。原先的确认记录会保留。</p>}
      <div className="flex flex-wrap gap-2">
        {withdraw ? <>
          <Button variant="outline" size="sm" disabled={action.isPending} onClick={() => setWithdraw(false)}>取消</Button>
          <Button size="sm" disabled={action.isPending || !note.trim()} onClick={() => action.mutate("cancel")}>确认撤回</Button>
        </> : <>
          <Button size="sm" disabled={action.isPending} onClick={() => action.mutate("approve")}>批准</Button>
          <Button variant="outline" size="sm" disabled={action.isPending} onClick={() => action.mutate("reject")}>拒绝</Button>
          {approval.type === "request_board_approval" && <Button variant="ghost" size="sm" disabled={action.isPending}
            onClick={() => setWithdraw(true)}>撤回此单</Button>}
        </>}
      </div>
    </>}
    {action.error && <p role="alert" className="text-destructive">{describeError(action.error).body}</p>}
  </div>;
}

interface Props {
  task: ProjectTaskRow & Partial<Pick<Issue, "executionRunId">>;
  requests: ReturnType<typeof useStepRequests>;
  agents: ReadonlyMap<string, Agent>;
  flow: ReadonlyMap<string, TaskFlowItem>;
  onFollow: (id: string) => void;
  live: boolean;
}

export function StepDecisions({ task, requests, agents, flow, onFollow, live }: Props) {
  const client = useQueryClient();
  const { interactions, approvals } = requests;
  const pending = interactions.filter(i => i.status === "pending" && i.kind !== "connection_intent");
  const formal = approvals.filter(a => a.status === "pending" || a.status === "revision_requested");
  const session = useQuery({ queryKey: queryKeys.auth.session, queryFn: () => authApi.getSession(), enabled: pending.length > 0 });
  const user = session.data?.user.id;
  const [receipt, ...earlier] = decisionHistory(task.id, interactions, approvals).filter(d => d.state !== "pending");
  const refresh = () => {
    // The decision endpoint owns continuation. Never dispatch a second wake
    // via resume or a comment, even when a run has not appeared yet.
    for (const queryKey of [
      queryKeys.issues.list(task.companyId), queryKeys.issues.detail(task.id),
      queryKeys.issues.runs(task.id), queryKeys.issues.comments(task.id),
      queryKeys.attention(task.companyId), queryKeys.liveRuns(task.companyId),
      ...(task.identifier ? [queryKeys.issues.detail(task.identifier)] : []),
    ]) void client.invalidateQueries({ queryKey });
  };
  if (requests.error) return <p role="alert" className="text-sm text-destructive">
    暂时无法读取确认请求。{describeError(requests.error).body} <button className="underline" onClick={requests.retry}>重试</button>
  </p>;
  if (!pending.length && !formal.length && !receipt) return null;
  let approvedAt = receipt?.at;
  for (const prior of earlier) {
    if (prior.state !== "approved") break;
    approvedAt = prior.at;
  }
  const after = receipt?.state === "approved" && approvedAt ? [...flow.values()].filter(item =>
    item.parent?.id === task.id && item.task.createdAt && new Date(item.task.createdAt) >= approvedAt) : [];
  return <section className="space-y-3 text-sm" aria-label="审批与后续任务">
    {receipt && <div role="status" className="space-y-2 rounded-lg bg-muted p-3">
      <h4 className="flex flex-wrap items-center gap-2 font-medium">
        {receipt.state === "approved" && <CheckCircle2 className="size-4" />}
        {receipt.state === "approved" ? "已批准" : "已退回"} · {receipt.at.toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short" })}
      </h4>
      <p className="wrap-anywhere">{receipt.title}</p>
      {earlier.length > 0 && <details className="space-y-2 text-xs text-muted-foreground">
        <summary className="cursor-pointer">查看此前的决定（{earlier.length}）</summary>
        {earlier.map(d => <p key={d.id}>{d.at.toLocaleString("zh-CN")} · {d.state === "approved" ? "已批准" : "已退回"} · {d.title}</p>)}
      </details>}
      {after.length > 0 ? <>
        <p className="font-medium">批准后派出的任务</p>
        {after.map(({ task: next }) => <button key={next.id} className="block w-full rounded-md border bg-background p-2 text-left hover:bg-accent"
          onClick={() => onFollow(next.id)}>
          <span className="block text-xs text-muted-foreground">{next.identifier} · {stepOwner(agents.get(next.assigneeAgentId ?? "")?.name)} · {stepStatusLabel(next, agents)}</span>
          <span className="line-clamp-2 wrap-anywhere">{next.title}</span>
        </button>)}
      </> : receipt.state === "approved" && task.status !== "done" && task.status !== "cancelled" && (
        <p>{live || task.executionRunId
          ? "负责人已接手。新任务派出后会显示在这里。"
          : "决定已记录。当前还没有新的派单，可查看下方执行记录。"}</p>
      )}
    </div>}
    {pending.map(i => i.addresseeUserId && i.addresseeUserId !== user
      ? <p key={i.id}>这项确认已指定其他人处理。{i.title}</p>
      : <AttentionInteractionResolver key={i.id} companyId={task.companyId} issueId={task.id}
          interactionId={i.id} initialInteraction={i} currentUserId={user} agentMap={new Map(agents)} onResolved={refresh} />)}
    {formal.map(a => {
      const card = <LinkedApproval key={a.id} approval={a} onChange={refresh} />;
      return receipt || pending.length ? <details key={a.id} className="space-y-2">
        <summary className="cursor-pointer font-medium">另有一张独立审批单待处理 · {typeof a.payload?.title === "string" ? a.payload.title : a.type}</summary>
        <p>这张审批单有独立的处理记录。{a.type === "request_board_approval" && "若确认是重复申请，可以撤回此单并通知申请人。"}</p>
        {card}
      </details> : card;
    })}
    {task.status === "in_review" && !formal.length && !pending.length && <Link to={issueUrl(task)} target="_blank"
      data-open-separately className="inline-flex items-center gap-1 underline">查看完整评审 <ArrowUpRight className="size-4" /></Link>}
  </section>;
}
