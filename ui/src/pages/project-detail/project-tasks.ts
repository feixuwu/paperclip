import type { Agent, Issue } from "@paperclipai/shared";
import { resolveTaskStatusPresentation } from "@/lib/task-status-presentation";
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
  // Confirmation links pin the document requested by the reviewer. Never
  // silently show the latest edit in place of the requested revision.
  if (url.hash && (!doc || doc.threadId || doc.commentId || doc.image || Boolean(doc.revisionId) !== Boolean(doc.interactionId))) return null;
  const pinned = doc?.revisionId && doc.interactionId ? { revision: doc.revisionId } : {};
  if (href.startsWith("#") && doc) {
    const id = doc.documentIssueId ? ids.get(doc.documentIssueId.toLowerCase()) : taskId;
    return id ? { id, key: doc.documentKey, ...pinned } : null;
  }
  const match = url.pathname.match(/^\/(?:([^/]+)\/)?(?:issues|tasks)\/([^/]+)\/?$/i);
  if (!match || url.search || (match[1] && match[1].toUpperCase() !== extractCompanyPrefixFromPath(current.pathname))) return null;
  const id = ids.get((doc?.documentIssueId ?? match[2]).toLowerCase());
  return id ? { id, key: doc?.documentKey, ...pinned } : null;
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

export function inlineGuideBody(body: string, title?: string | null) {
  const heading = /^\s*#\s+([^\r\n]+)\r?\n/.exec(body);
  if (!heading || heading[1].trim() !== title?.trim()) return body;
  return body.slice(heading[0].length).trimStart() || body;
}

export function stepStatusLabel(task: ProjectTaskRow, agents: ReadonlyMap<string, Agent>) {
  const status = resolveTaskStatusPresentation(task);
  if (task.status === "blocked") {
    const pending = task.blockedBy?.filter(dep => dep.status !== "done") ?? [];
    if (pending.some(dep => dep.status === "cancelled")) return "前置任务已取消";
    if (pending.length) {
      const owners = new Set<string>();
      for (const dep of pending) {
        const name = dep.assigneeAgentId && agents.get(dep.assigneeAgentId)?.name;
        if (!name || ("locked" in dep && dep.locked)) return `等待 ${pending.length} 项交付`;
        owners.add(stepOwner(name));
      }
      if (owners.size > 2) return `等待 ${pending.length} 项交付`;
      return `等待${[...owners].join("、")}交付`;
    }
  }
  if (task.blockedInboxAttention?.state === "awaiting_decision") return "有待处理的请求";
  return stepStatuses[status.glyphStatus] ?? status.label;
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

export function runActivityText(run: {
  status: string;
  startedAt?: Date | string | null;
  lastOutputAt?: Date | string | null;
  lastEventAt?: Date | string | null;
  silence?: string;
}, now: number) {
  if (run.status === "queued") return "正在排队，分到空闲的执行位置后会自动开始。";
  if (run.status !== "running") return null;
  const last = Math.max(...[run.lastOutputAt, run.lastEventAt].map(t => t ? new Date(t).getTime() || 0 : 0));
  const seconds = Math.max(0, Math.floor((now - last) / 1000));
  const ago = seconds < 60 ? `${seconds} 秒前` : `${Math.floor(seconds / 60)} 分钟前`;
  const activity = last ? `最近活动在 ${ago}` : "等待首次输出";
  const start = run.startedAt ? new Date(run.startedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) : "";
  const label = run.silence === "critical" || run.silence === "suspicious" ? "长时间没有输出" : "执行中";
  return [start && start + " 开始", label, activity].filter(Boolean).join(" · ");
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
  if (task.status === "blocked") {
    if (task.blockedBy?.some(dep => dep.status === "cancelled")) {
      return "前置任务已取消。请先在任务详情里确认是否还需要这项交付，并调整依赖关系。";
    }
    if (task.blockedBy?.some(dep => dep.status !== "done")) {
      return "前置任务还没有全部交付。你可以先修改指令，等依赖解除后再执行。";
    }
  }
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
  changes.comment = "请按当前指令重新执行这一步，完成后说明这次的结果和交付内容。";
  changes.commentClientRequestId = createUuid();
  if (task.status === "backlog") changes.status = "todo";
  else if (task.status !== "in_review") changes.resume = true;
  return changes;
}
