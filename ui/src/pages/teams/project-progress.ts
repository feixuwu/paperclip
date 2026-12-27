import type { CompactIssue } from "@paperclipai/shared";

type Task = Pick<CompactIssue, "id" | "companyId" | "projectId" | "status" | "isArchivedForMe" | "title" |
  "issueNumber" | "assigneeAgentId" | "blockedBy" | "blockedInboxAttention"> &
  Partial<Pick<CompactIssue, "completedAt" | "activeRecoveryAction" | "scheduledRetry">>;
interface Progress {
  total: number;
  done: number;
  review: number;
  running: number;
  waiting: number;
  focus?: Task;
  active: Task[];
  latest?: Task;
}

const priority: Record<string, number> = { in_review: 4, in_progress: 3, todo: 2, blocked: 1 };

export function focusLabel(task: Task) {
  if (task.blockedInboxAttention?.state === "awaiting_decision") return "有待处理的请求";
  if (task.activeRecoveryAction?.ownerType === "board") return "需要人工处理";
  if (task.scheduledRetry?.status === "scheduled_retry") return "等待重试";
  switch (task.status) {
    case "in_progress": return "正在处理";
    case "in_review": return "等待审核";
    case "todo": return "待开始";
    default: return "等待处理";
  }
}

function rank(task: Task) {
  if (task.status === "done") return 0;
  if (task.blockedInboxAttention?.state === "awaiting_decision" || task.activeRecoveryAction?.ownerType === "board") return 5;
  return priority[task.status] ?? 0;
}

function completion(task: Task) {
  return task.completedAt ? new Date(task.completedAt).getTime() || 0 : 0;
}

/** One scan of the readable task index; never count abandoned or archived work. */
export function projectProgress(tasks: readonly Task[], companyId: string | null) {
  const table = new Map<string, Progress>();
  for (const task of tasks) {
    if (!task.projectId || task.companyId !== companyId || task.isArchivedForMe || task.status === "cancelled") continue;
    const entry: Progress = table.get(task.projectId) ?? { total: 0, done: 0, review: 0, running: 0, waiting: 0, active: [] };
    entry.total++;
    if (task.status === "done") {
      entry.done++;
      if (!entry.latest || completion(task) > completion(entry.latest)) entry.latest = task;
    }
    if (task.status === "in_review") entry.review++;
    if (task.status === "in_progress") entry.running++;
    if (task.status === "blocked") entry.waiting++;
    if (rank(task) >= 3) entry.active.push(task);
    const prev = entry.focus;
    if (rank(task) && (!prev || rank(task) > rank(prev) ||
        (rank(task) === rank(prev) && (task.issueNumber ?? 0) > (prev.issueNumber ?? 0)))) {
      entry.focus = task;
    }
    table.set(task.projectId, entry);
  }
  return table;
}

export function progressText(entry: Progress | undefined, agents: Map<string, string>) {
  const task = entry?.focus;
  if (!task) return entry && entry.done === entry.total ? "当前任务已全部完成" : "";
  const who = agents.get(task.assigneeAgentId ?? "") ?? "";
  if (rank(task) === 5 && entry.running > 0) {
    const running = entry.active.find(t => t.status === "in_progress");
    const owner = agents.get(running?.assigneeAgentId ?? "") ?? "";
    return `${owner}正在处理 · ${running?.title ?? ""} · 另有待处理请求`;
  }
  if (entry.running > 1 && rank(task) === 3) {
    const names = new Set(entry.active.map(t => agents.get(t.assigneeAgentId ?? "")).filter(Boolean));
    const people = [...names].slice(0, 3).join("、");
    return `${people}${names.size > 3 ? "等" : ""}正在处理 ${entry.running} 项任务`;
  }
  if (task.status !== "blocked" || rank(task) > 1) {
    return `${task.status === "in_progress" ? who : ""}${focusLabel(task)} · ${task.title}`;
  }
  const dependency = task.blockedBy?.find(t => t.status && t.status !== "done" && t.status !== "cancelled");
  const source = agents.get(dependency?.assigneeAgentId ?? "");
  return source ? `等待${source}交付 · ${dependency?.title}` : `等待处理 · ${task.title}`;
}
