import type { Issue } from "@paperclipai/shared";

export type ProjectTaskRow = Pick<Issue, "id" | "companyId" | "projectId" | "title" | "identifier" | "issueNumber"
  | "status" | "displayStatus" | "assigneeAgentId" | "assigneeUserId" | "externalConversationState" | "blockerAttention"
  | "parentId" | "originIssueId" | "originRunId" | "blockedBy" | "blockedInboxAttention" | "startedAt" | "completedAt" | "cancelledAt">
  & Partial<Pick<Issue, "createdAt">>;

export function projectTaskTitle(title: string, projectName?: string) {
  if (!projectName) return title;
  const prefix = `《${projectName}》`;
  return title.startsWith(prefix) ? title.slice(prefix.length).trim() || title : title;
}

export interface TaskFlowItem {
  task: ProjectTaskRow;
  parent: ProjectTaskRow | null;
  depth: number;
  total: number;
  done: number;
  parallel?: { index: number; size: number; heading?: string; detail?: string };
}

// Keep the order of unrelated tasks. Only pull an explicit prerequisite forward
// if it is a peer. A task can wait on the very children it dispatched.
function orderPeers(peers: ProjectTaskRow[]) {
  if (peers.length < 2 || !peers.some(t => t.blockedBy?.length)) return peers;
  const byId = new Map(peers.map(task => [task.id, task]));
  const seen = new Set<string>();
  const ordered: ProjectTaskRow[] = [];
  for (const peer of peers) {
    const stack = [{ task: peer, emit: false }];
    while (stack.length) {
      const { task, emit } = stack.pop()!;
      if (emit) {
        ordered.push(task);
        continue;
      }
      if (seen.has(task.id)) continue;
      seen.add(task.id);
      stack.push({ task, emit: true });
      for (const edge of task.blockedBy ?? []) {
        const prerequisite = byId.get(edge.id);
        if (prerequisite) stack.push({ task: prerequisite, emit: false });
      }
    }
  }
  return ordered;
}

function interval(task: ProjectTaskRow) {
  const start = task.startedAt && new Date(task.startedAt).getTime();
  const until = task.completedAt ?? task.cancelledAt;
  const end = until ? new Date(until).getTime() : task.status === "in_progress" ? Infinity : NaN;
  return start != null && start < end ? { start, end } : null;
}

// A single dispatch may also enqueue dependent work. Require an actual
// intersection of the recorded execution windows before labeling a group.
function markParallel(rows: TaskFlowItem[]) {
  for (let i = 0; i < rows.length;) {
    const first = rows[i];
    const overlap = interval(first.task);
    const run = first.task.originRunId;
    let next = i + 1;
    if (run && overlap && !first.total) {
      const group = new Set([first.task.id]);
      while (next < rows.length) {
        const item = rows[next];
        const window = interval(item.task);
        if (item.parent !== first.parent || item.total || item.task.originRunId !== run || !window ||
            window.start >= overlap.end || window.end <= overlap.start ||
            item.task.blockedBy?.some(edge => group.has(edge.id))) break;
        overlap.start = Math.max(overlap.start, window.start);
        overlap.end = Math.min(overlap.end, window.end);
        group.add(item.task.id);
        next++;
      }
      if (next > i + 1) {
        // Only abbreviate *after* grouping by run and time. A common title
        // is never evidence of a relationship.
        const titles = rows.slice(i, next).map(({ task }) => task.title.match(/^(.+?)\s*[（(](.+)[）)]$/u));
        const heading = titles[0]?.[1];
        const shared = heading && titles.every(match => match?.[1] === heading);
        for (let j = i; j < next; j++) rows[j].parallel = {
          index: j - i, size: next - i,
          ...(shared ? { heading, detail: titles[j - i]?.[2] } : {}),
        };
      }
    }
    i = next;
  }
}

/** Input is the scoped project collection, newest first. Never mutate its rows. */
export function buildTaskFlow(tasks: ProjectTaskRow[]): TaskFlowItem[] {
  const byId = new Map(tasks.map(task => [task.id, task]));
  const parents = new Map<string, string>();
  for (const task of tasks) {
    const source = task.originIssueId && byId.get(task.originIssueId);
    // Sibling tasks created by a delegated task belong under that dispatcher
    // in this view. Preserve the stored parent across unrelated branches.
    const parent = source && (!task.parentId || source.parentId === task.parentId)
      ? source.id : task.parentId;
    if (parent && parent !== task.id && byId.has(parent)) parents.set(task.id, parent);
  }
  // Break malformed cycles at one member. Keep every task reachable once.
  const checked = new Set<string>();
  for (const task of tasks) {
    if (checked.has(task.id)) continue;
    const path = new Set<string>();
    let id: string | undefined = task.id;
    while (id && !checked.has(id)) {
      if (path.has(id)) {
        parents.delete(id);
        break;
      }
      path.add(id);
      id = parents.get(id);
    }
    for (const key of path) checked.add(key);
  }

  const children = new Map<string, ProjectTaskRow[]>();
  const roots: ProjectTaskRow[] = [];
  for (const task of tasks) {
    const parentId = parents.get(task.id);
    if (!parentId) roots.push(task);
    else {
      const peers = children.get(parentId) ?? [];
      peers.push(task);
      children.set(parentId, peers);
    }
  }
  const rows: TaskFlowItem[] = [];
  const entries = new Map<string, TaskFlowItem>();
  const stack = orderPeers(roots).reverse();
  while (stack.length) {
    const task = stack.pop()!;
    const parent = entries.get(parents.get(task.id) ?? "");
    const item = { task, parent: parent?.task ?? null, depth: parent ? parent.depth + 1 : 0, total: 0, done: 0 };
    entries.set(task.id, item);
    rows.push(item);
    const peers = children.get(task.id);
    if (!peers) continue;
    peers.sort((a, b) => (a.issueNumber ?? 0) - (b.issueNumber ?? 0));
    const ordered = orderPeers(peers);
    for (let i = ordered.length - 1; i >= 0; i--) stack.push(ordered[i]);
  }
  for (let i = rows.length - 1; i >= 0; i--) {
    const { parent, task, done, total } = rows[i];
    if (!parent) continue;
    const branch = entries.get(parent.id)!;
    branch.total += total + 1;
    branch.done += done + Number(task.status === "done");
  }
  markParallel(rows);
  return rows;
}

export function visibleTaskFlow(rows: TaskFlowItem[], search: string, collapsed: ReadonlySet<string>) {
  const term = search.trim().toLocaleLowerCase();
  if (term) {
    // Propagate matches upward in one reverse pass, including collapsed paths.
    const keep = new Set<string>();
    for (let i = rows.length - 1; i >= 0; i--) {
      const { task, parent } = rows[i];
      if (keep.has(task.id) || `${task.identifier ?? ""} ${task.title}`.toLocaleLowerCase().includes(term)) {
        keep.add(task.id);
        if (parent) keep.add(parent.id);
      }
    }
    return rows.filter(item => keep.has(item.task.id));
  }
  if (!collapsed.size) return rows;
  const result = [];
  for (let i = 0; i < rows.length; i++) {
    result.push(rows[i]);
    if (collapsed.has(rows[i].task.id)) i += rows[i].total;
  }
  return result;
}
