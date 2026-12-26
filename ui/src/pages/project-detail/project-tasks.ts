import type { Issue } from "@paperclipai/shared";
import type { RunForIssue } from "@/api/activity";
import { buildDocumentAnnotationHash, parseDocumentAnnotationHash } from "@/lib/document-annotation-hash";
import { extractCompanyPrefixFromPath } from "@/lib/company-routes";
import { isLiveRunStatus } from "@/lib/liveIssueIds";
import { issueUrl } from "@/lib/utils";
import { createUuid } from "@/lib/uuid";
import type { ProjectTaskRow } from "@/lib/project-task-flow";

export type { ProjectTaskRow } from "@/lib/project-task-flow";

export const STEP_GUIDE = "step-guide";

export function projectReadingTarget(href: string, current: URL, taskId: string, ids: ReadonlyMap<string, string>) {
  let url: URL;
  try { url = new URL(href, current); } catch { return null; }
  if (url.origin !== current.origin) return null;
  const doc = parseDocumentAnnotationHash(url.hash);
  // An annotation, revision or decision needs the full task viewer.
  if (url.hash && (!doc || doc.threadId || doc.commentId || doc.revisionId || doc.interactionId || doc.image)) return null;
  if (href.startsWith("#") && doc) {
    const id = doc.documentIssueId ? ids.get(doc.documentIssueId.toLowerCase()) : taskId;
    return id ? { id, key: doc.documentKey } : null;
  }
  const match = url.pathname.match(/^\/(?:([^/]+)\/)?(?:issues|tasks)\/([^/]+)\/?$/i);
  if (!match || url.search || (match[1] && match[1].toUpperCase() !== extractCompanyPrefixFromPath(current.pathname))) return null;
  const id = ids.get((doc?.documentIssueId ?? match[2]).toLowerCase());
  return id ? { id, key: doc?.documentKey } : null;
}

export const stepStatuses: Record<string, string> = {
  todo: "等待开始", in_progress: "正在处理", done: "已完成", blocked: "等待前置条件",
  in_review: "等待审核", cancelled: "已取消", backlog: "尚未安排", monitoring: "持续跟进",
  in_queue: "正在排队", idle: "等待回复",
  succeeded: "执行成功", failed: "执行失败", running: "正在执行", queued: "排队中", timed_out: "执行超时",
};

export function stepOwner(name?: string) {
  const roles: Record<string, string> = {
    Producer: "制作人", "Ops Analyst": "运营分析师", "Lead Designer": "主策划",
    "Game Engineer": "主程", "QA Engineer": "测试工程师",
  };
  if (!name) return "执行人";
  return roles[name] ?? (name.match(/^Designer .+?\s*\(([^)]+)\)$/)?.[1] || name);
}

export function projectTaskRows(issues: readonly ProjectTaskRow[], companyId: string, projectId: string, search: string) {
  const term = search.trim().toLocaleLowerCase();
  return issues.filter(task =>
    task.companyId === companyId && task.projectId === projectId &&
    (!term || `${task.identifier ?? ""} ${task.title}`.toLocaleLowerCase().includes(term)),
  ).sort((a, b) => (b.issueNumber ?? 0) - (a.issueNumber ?? 0));
}

// A run that creates a subtask also appears in the subtask's activity.
// Older runs without a context issue still count as a possible execution.
export function isTaskRun(task: Pick<Issue, "id">, run: Pick<RunForIssue, "contextIssueId">) {
  return !run.contextIssueId || run.contextIssueId === task.id;
}

export function runUnavailableReason(task: Issue, live: boolean, paused: boolean) {
  if (paused) return "项目已暂停。请先检查预算并恢复项目。";
  // The server can reserve the execution slot for a retry that is still waiting.
  const executing = task.executionRunId && task.executionRunId !== pendingTaskRetry(task)?.runId;
  if (live || executing || task.checkoutRunId || isLiveRunStatus(task.activeRun?.status)) {
    return "这一步已在排队或执行中，暂时不能重复提交。";
  }
  if (!task.assigneeAgentId) return "请先在完整任务页指定负责人。";
  if (task.descriptionTruncated) return "请在完整任务页查看全部指令。";
  return null;
}

export type TaskDraft = { title: string; description: string };

export function taskDocumentLinks(task: Issue) {
  return (task.documentSummaries ?? [])
    .filter(doc => doc.companyId === task.companyId && doc.issueId === task.id)
    .map(doc => ({
      id: doc.id,
      title: doc.title || doc.key,
      to: issueUrl(task) + buildDocumentAnnotationHash({
        documentKey: doc.key, threadId: null, commentId: null, viewer: "full",
      }),
    }));
}

export function pendingTaskRetry(task: Issue) {
  const retry = task.scheduledRetry;
  return retry?.status === "scheduled_retry" && retry.agentId === task.assigneeAgentId
    ? retry : null;
}

export function taskUpdate(task: Issue, draft: TaskDraft | null, run: boolean) {
  const changes: Record<string, unknown> = {};
  if (draft && draft.title.trim() !== task.title) changes.title = draft.title.trim();
  if (draft && draft.description !== (task.description ?? "")) changes.description = draft.description || null;
  // An open task with a pending retry already has a request. Save any changed
  // fields first, then bring that request forward without posting a second one.
  if (!run || (pendingTaskRetry(task) && (task.status === "todo" || task.status === "in_progress"))) return changes;

  // Submit one follow-up on this task. The server decides whether the assignee
  // may run, including dependency, cancellation, review and workspace gates.
  changes.comment = "Run this task again using the current task instructions.";
  changes.commentClientRequestId = createUuid();
  if (task.status === "backlog") changes.status = "todo";
  else if (task.status !== "in_review") changes.resume = true;
  return changes;
}
