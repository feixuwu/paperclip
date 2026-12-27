import { describe, expect, it } from "vitest";
import { buildTaskFlow, type ProjectTaskRow } from "@/lib/project-task-flow";
import { taskDiagrams } from "./task-diagram";

function row(id: string, n: number, more: Partial<ProjectTaskRow> = {}): ProjectTaskRow {
  return {
    id, identifier: "T-" + n, title: id, issueNumber: n, projectId: "p", companyId: "c",
    parentId: null, originRunId: null, startedAt: null, completedAt: null, cancelledAt: null,
    assigneeAgentId: null, assigneeUserId: null, status: "done", ...more,
  };
}
const blockers = (...ids: string[]) => ids.map(id => ({ id })) as ProjectTaskRow["blockedBy"];
const pair = (n: number, time: number) => [0, 1].map(i => row(`review${n+i}`, n+i, {
  parentId: "brief", originIssueId: "design", originRunId: "run" + n, startedAt: new Date(time+i),
  completedAt: new Date(time+8), title: `Round ${n} (${i})`,
}));

describe("task diagram", () => {
  it("keeps a confirmation on the diagram between assessment and development, including while dispatch is pending", () => {
    const main = row("producer", 1, { status: "in_progress" });
    const estimate = row("estimate", 2, { parentId: main.id, completedAt: new Date(10) });
    const approval = { id: "confirm", issueId: main.id, title: "立项", state: "approved" as const, at: new Date(20) };
    const build = row("build", 3, { parentId: main.id, createdAt: new Date(30), status: "in_progress" });
    const test = row("qa", 4, { parentId: main.id, createdAt: new Date(30), status: "blocked", blockedBy: blockers("build") });
    const stages = (tasks: ProjectTaskRow[]) => taskDiagrams(buildTaskFlow(tasks), approval)
      .groups[0].layers.map(layer => layer.map(n => n.id));
    expect(stages([main, estimate])).toEqual([["producer"], ["estimate"], ["decision:confirm"], ["return:producer"]]);
    expect(stages([main, estimate, build, test])).toEqual([
      ["producer"], ["estimate"], ["decision:confirm"], ["build"], ["qa"], ["return:producer"],
    ]);
  });
  it("forks and joins actual parallel rounds, distinguishes chronology, and reuses the dispatcher for the handoff", () => {
    const { groups } = taskDiagrams(buildTaskFlow([
      row("brief", 1, { status: "in_review" }),
      row("research", 2, { parentId: "brief", completedAt: new Date(4) }),
      row("design", 3, { parentId: "brief", startedAt: new Date(5), completedAt: new Date(40),
        blockedBy: blockers("review6", "review7") }),
      ...pair(4, 10), ...pair(6, 20),
      row("engineering", 8, { parentId: "brief", startedAt: new Date(45) }),
    ]));
    expect(groups).toHaveLength(1);
    expect(groups[0].layers.map(layer => layer.map(node => node.id))).toEqual([
      ["brief"], ["research"], ["design"], ["review4","review5"], ["review6","review7"],
      ["return:design"], ["engineering"], ["return:brief"],
    ]);
    expect(groups[0].links).toContainEqual({ from: ["research"], to: ["design"], kind: "sequence" });
    expect(groups[0].links).toContainEqual({ from: ["review4", "review5"], to: ["review6", "review7"], kind: "sequence" });
    expect(groups[0].layers.at(-1)?.[0].item.task.id).toBe("brief");
  });

  it("keeps independent work separate, draws explicit dependencies and ignores missing edges", () => {
    const { groups, groupFor } = taskDiagrams(buildTaskFlow([
      row("other", 5), row("end", 4, { blockedBy: blockers("B", "A", "hidden") }),
      row("A", 2, { blockedBy: blockers("start") }), row("B", 3, { blockedBy: blockers("start") }),
      row("start", 1),
    ]));
    expect(groups).toHaveLength(2);
    const group = groups[groupFor.get("A")!];
    expect(group.layers.map(layer => layer.length)).toEqual([1, 2, 1]);
    expect(group.links.every(edge => edge.kind === "relation")).toBe(true);
    expect(groupFor.has("hidden")).toBe(false);
  });

  it("does not invent sibling execution order and keeps cycles inspectable", () => {
    const graph = taskDiagrams(buildTaskFlow([row("root",1,{status:"todo"}),
      row("a",2,{parentId:"root"}), row("b",3,{parentId:"root"}),
      row("c",4,{blockedBy:blockers("d")}), row("d",5,{blockedBy:blockers("c")})]));
    expect(graph.groups).toHaveLength(2);
    expect(graph.groups[0].layers.map(layer => layer.length)).toEqual([1,2]);
    expect(graph.groups[1].layers.flat()).toHaveLength(2);
  });
});
