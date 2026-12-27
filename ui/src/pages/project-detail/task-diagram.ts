import type { TaskFlowItem } from "@/lib/project-task-flow";

export type DecisionStep = {
  id: string;
  issueId: string;
  title: string;
  state: "approved" | "pending" | "rejected";
  at: Date;
};
export type DiagramNode = { id: string; item: TaskFlowItem; returning: boolean; decision?: DecisionStep };
export type DiagramLink = { from: string[]; to: string[]; kind: "relation" | "sequence" };
export type DiagramGroup = { layers: DiagramNode[][]; links: DiagramLink[]; count: number };

// A fork is a single link between sets. Keeping it as such avoids drawing
// (and allocating) every pair of edges between large batches.
function rankNodes(nodes: DiagramNode[], links: DiagramLink[]) {
  const pending = new Map<string, number>();
  const next = new Map<string, number[]>();
  const remaining = links.map(link => link.from.length);
  const sourceDepth = links.map(() => 0);
  links.forEach((link, index) => {
    for (const id of link.to) pending.set(id, (pending.get(id) ?? 0) + 1);
    for (const id of link.from) {
      const outgoing = next.get(id) ?? [];
      outgoing.push(index);
      next.set(id, outgoing);
    }
  });
  const queue = nodes.filter(n => !pending.has(n.id)).map(n => n.id);
  const rank = new Map<string, number>();
  const visited = new Set<string>();
  let head = 0;
  for (const seed of nodes) {
    // A cyclic dependency has no ready entry. Keep the cycle and render
    // its back edge instead of dropping all of its tasks.
    if (head === queue.length && !visited.has(seed.id)) queue.push(seed.id);
    while (head < queue.length) {
      const id = queue[head++];
      if (visited.has(id)) continue;
      visited.add(id);
      const depth = rank.get(id) ?? 0;
      rank.set(id, depth);
      for (const index of next.get(id) ?? []) {
        sourceDepth[index] = Math.max(sourceDepth[index], depth);
        if (--remaining[index]) continue;
        const edge = links[index];
        for (const target of edge.to) {
          if (visited.has(target)) continue;
          rank.set(target, Math.max(rank.get(target) ?? 0, sourceDepth[index] + 1));
          const count = pending.get(target)! - 1;
          pending.set(target, count);
          if (!count) queue.push(target);
        }
      }
    }
  }
  return rank;
}

function consecutive(previous: TaskFlowItem[], current: TaskFlowItem[]) {
  let finished = -Infinity;
  for (const { task } of previous) {
    const end = task.completedAt ?? task.cancelledAt;
    if (!end) return false;
    finished = Math.max(finished, new Date(end).getTime());
  }
  return current.every(({ task }) => task.startedAt && new Date(task.startedAt).getTime() >= finished);
}

/** Build a view of the already scoped index. Neither order nor a return node
 * modifies the task or the server's execution dependencies. */
export function taskDiagrams(flow: TaskFlowItem[], decision?: DecisionStep) {
  const items = new Map(flow.map(item => [item.task.id, item]));
  const positions = new Map(flow.map((item, i) => [item.task.id, i]));
  const children = new Map<string, TaskFlowItem[][]>();
  const nodes: DiagramNode[] = [];
  const links: DiagramLink[] = [];
  const exits = new Map<string, string>();
  const parents = new Map<string, string>();
  const find = (id: string) => {
    let root = id;
    while (parents.has(root)) root = parents.get(root)!;
    while (parents.has(id)) {
      const parent = parents.get(id)!;
      parents.set(id, root);
      id = parent;
    }
    return root;
  };
  function join(a: string, b: string) {
    const left = find(a), right = find(b);
    if (left !== right) parents.set(right, left);
  }
  function descendant(parent: string, child: string) {
    const start = positions.get(parent)!;
    const index = positions.get(child)!;
    return start < index && index <= start + items.get(parent)!.total;
  }
  for (const item of flow) {
    const { task, parent } = item;
    const id = task.id;
    nodes.push({ id, item, returning: false });
    const receives = item.total > 0 && (decision?.issueId === id || task.status === "done" || task.status === "in_review" ||
      task.blockedBy?.some(dep => items.has(dep.id) && descendant(id, dep.id)));
    exits.set(id, receives ? `return:${id}` : id);
    if (receives) {
      const exit = exits.get(id)!;
      nodes.push({ id: exit, item, returning: true });
      join(id, exit);
    }
    if (!parent) continue;
    join(parent.id, id);
    const batches = children.get(parent.id) ?? [];
    if (item.parallel?.index && batches.length) batches[batches.length - 1].push(item);
    else batches.push([item]);
    children.set(parent.id, batches);
  }

  const incoming = new Set<string>();
  const outgoing = new Set<string>();
  const dependencies = new Set<string>();
  for (const { task, parent } of flow) {
    for (const edge of task.blockedBy ?? []) {
      const source = items.get(edge.id);
      if (!source || source.task.id === task.id) continue;
      join(edge.id, task.id);
      const returning = descendant(task.id, edge.id);
      const from = descendant(edge.id, task.id) ? edge.id : exits.get(edge.id)!;
      const to = returning ? exits.get(task.id)! : task.id;
      dependencies.add(`${from}>${to}`);
      links.push({ from: [from], to: [to], kind: "relation" });
      if (parent && parent.id === source.parent?.id) {
        incoming.add(task.id);
        outgoing.add(edge.id);
      }
    }
  }
  for (const [parent, batches] of children) {
    // A confirmation is a dated event on the dispatcher's task. Only place
    // it between batches when their actual timestamps establish that order.
    // Keep all explicit dependency edges intact.
    if (decision?.issueId === parent) {
      const at = decision.at.getTime();
      const index = batches.findIndex(batch => batch.some(({ task }) =>
        !task.completedAt || new Date(task.completedAt).getTime() > at));
      const split = index < 0 ? batches.length : index;
      const next = batches[split];
      if (!next || next.every(({ task }) => task.createdAt && new Date(task.createdAt).getTime() >= at)) {
        const id = "decision:" + decision.id;
        nodes.push({ id, item: items.get(parent)!, returning: false, decision });
        join(parent, id);
        const before = batches[split - 1] ?? [];
        links.push({ from: before.length ? before.map(t => exits.get(t.task.id)!) : [parent], to: [id], kind: "sequence" });
        links.push({ from: [id], to: next?.map(t => t.task.id) ?? [exits.get(parent)!], kind: "sequence" });
        before.forEach(item => outgoing.add(item.task.id));
        next?.forEach(item => incoming.add(item.task.id));
      }
    }
    // Adjacent batches only get a dotted time arrow when the last member
    // finished before the next batch started. Never infer this from IDs.
    for (let i = 1; i < batches.length; i++) {
      const before = batches[i - 1], after = batches[i];
      if (after.some(item => incoming.has(item.task.id)) || !consecutive(before, after)) continue;
      const from = before.map(item => exits.get(item.task.id)!);
      const to = after.map(item => item.task.id);
      links.push({ from, to, kind: "sequence" });
      before.forEach(item => outgoing.add(item.task.id));
      to.forEach(id => incoming.add(id));
    }
    const exit = exits.get(parent)!;
    for (const batch of batches) {
      const to = batch.map(item => item.task.id).filter(id => !incoming.has(id) && !dependencies.has(`${parent}>${id}`));
      if (to.length) links.push({ from: [parent], to, kind: "relation" });
      if (parent === exit) continue;
      const from = batch.filter(item => !outgoing.has(item.task.id)).map(item => exits.get(item.task.id)!)
        .filter(id => !dependencies.has(`${id}>${exit}`));
      if (from.length) links.push({ from, to: [exit], kind: "relation" });
    }
  }
  const rank = rankNodes(nodes, links);
  const groups: DiagramGroup[] = [];
  const groupFor = new Map<string, number>();
  const component = new Map<string, number>();
  for (const node of nodes) {
    const root = find(node.id);
    if (!component.has(root)) {
      component.set(root, groups.length);
      groups.push({ layers: [], links: [], count: 0 });
    }
    const index = component.get(root)!;
    groupFor.set(node.item.task.id, index);
    const group = groups[index];
    if (!node.returning && !node.decision) group.count++;
    (group.layers[rank.get(node.id)!] ??= []).push(node);
  }
  for (const link of links) groups[component.get(find(link.from[0]))!].links.push(link);
  return { groups, groupFor };
}
