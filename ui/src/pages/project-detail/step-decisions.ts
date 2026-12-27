import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Approval, IssueThreadInteraction } from "@paperclipai/shared";
import { issuesApi } from "@/api/issues";
import { queryKeys } from "@/lib/queryKeys";
import { interactionReadinessRefetchInterval } from "@/lib/issue-thread-interactions";
import type { DecisionStep } from "./task-diagram";

export function useStepRequests(companyId: string, issueId: string | undefined) {
  const interactions = useQuery({
    queryKey: queryKeys.issues.interactions(issueId ?? ""),
    queryFn: () => issuesApi.listInteractions(issueId!),
    enabled: Boolean(issueId),
    refetchInterval: query => interactionReadinessRefetchInterval(query.state.data),
  });
  const approvals = useQuery({
    queryKey: queryKeys.issues.approvals(issueId ?? ""),
    queryFn: () => issuesApi.listApprovals(issueId!),
    enabled: Boolean(issueId),
  });
  return {
    interactions: useMemo(() => interactions.data?.filter(i => i.companyId === companyId && i.issueId === issueId) ?? [],
      [interactions.data, companyId, issueId]),
    approvals: useMemo(() => approvals.data?.filter(a => a.companyId === companyId) ?? [], [approvals.data, companyId]),
    error: interactions.error ?? approvals.error,
    loading: interactions.isPending || approvals.isPending,
    retry: () => { void interactions.refetch(); void approvals.refetch(); },
  };
}

export function decisionHistory(issueId: string, interactions: IssueThreadInteraction[], approvals: Approval[]): DecisionStep[] {
  const events: DecisionStep[] = [];
  for (const i of interactions) {
    if (i.kind !== "request_confirmation" && i.kind !== "request_checkbox_confirmation") continue;
    if (i.status !== "pending" && i.status !== "accepted" && i.status !== "rejected") continue;
    events.push({
      id: i.id, issueId, title: i.title || "确认请求", at: new Date(i.resolvedAt ?? i.createdAt),
      state: i.status === "pending" ? "pending" : i.status === "accepted" ? "approved" : "rejected",
    });
  }
  for (const a of approvals) {
    if (a.status !== "approved" && a.status !== "pending" && a.status !== "rejected") continue;
    events.push({
      id: a.id, issueId, title: typeof a.payload?.title === "string" ? a.payload.title : "审批请求",
      at: new Date(a.decidedAt ?? a.createdAt), state: a.status,
    });
  }
  return events.sort((a, b) => b.at.getTime() - a.at.getTime());
}

export function decisionStep(issueId: string, interactions: IssueThreadInteraction[], approvals: Approval[],
  children: { createdAt?: Date; completedAt: Date | null; cancelledAt?: Date | null }[] = [],
): DecisionStep | undefined {
  const events = decisionHistory(issueId, interactions, approvals);
  if (events.length < 2 || !children.length) return events[0];
  // Decisions made during a child's execution cannot have started that
  // child. Keep the latest decision between batches, retaining both receipts.
  const windows = children.flatMap(t => {
    const end = t.completedAt ?? t.cancelledAt;
    return t.createdAt ? [{ start: new Date(t.createdAt).getTime(), end: end ? new Date(end).getTime() : Infinity }] : [];
  }).sort((a, b) => a.start - b.start);
  let next = 0;
  let busyUntil = -Infinity;
  let selected: DecisionStep | undefined;
  for (const event of events.reverse()) {
    const at = event.at.getTime();
    while (next < windows.length && windows[next].start < at) {
      busyUntil = Math.max(busyUntil, windows[next++].end);
    }
    if (at >= busyUntil) selected = event;
  }
  return selected;
}
