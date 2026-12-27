import type { Agent, Issue, IssueDocumentSummary } from "@paperclipai/shared";
import { describe, expect, it } from "vitest";
import { inlineGuideBody, isTaskRun, projectReadingTarget, projectTaskRows, stepStatusLabel, taskDocumentLinks, taskUpdate, runUnavailableReason } from "./project-tasks";
import { buildTaskFlow, visibleTaskFlow } from "@/lib/project-task-flow";
import { runActivityText } from "./project-tasks";

const task = {
  id: "task-1", companyId: "co", projectId: "p1", identifier: "OPS-1", issueNumber: 1,
  title: "Read the report", description: "Old instructions", status: "done", assigneeAgentId: "agent",
} as Issue;

describe("project task flow", () => {
  it("distinguishes a recent run signal from a silent process, queued work and a finished run", () => {
    const now = Date.UTC(2026, 11, 27, 10, 30);
    const run = { status: "running", startedAt: new Date(now - 6 * 60_000), lastOutputAt: new Date(now - 46_000) };
    expect(runActivityText(run, now)).toContain("46 秒前");
    expect(runActivityText({ ...run, lastEventAt: new Date(now - 8_000) }, now)).toContain("8 秒前");
    expect(runActivityText({ ...run, status: "queued" }, now)).toContain("排队");
    expect(runActivityText({ ...run, status: "succeeded" }, now)).toBeNull();
    expect(runActivityText({ ...run, silence: "critical" }, now)).toContain("长时间没有输出");
    expect(runActivityText({ status: "running" }, now)).toContain("首次");
  });
  it("names outstanding reviewers consistently and keeps the guide title only once", () => {
    const people = new Map([["a", { name: "甲" } as Agent], ["b", { name: "乙" } as Agent]]);
    const waiting: Issue = { ...task, status: "blocked", blockedBy: [
      { ...task, assigneeAgentId: "a", status: "in_progress" },
      { ...task, assigneeAgentId: "b", status: "in_progress" },
      { ...task, assigneeAgentId: "c", status: "done" },
    ] };
    expect(stepStatusLabel(waiting, people)).toBe("等待甲、乙交付");
    expect(stepStatusLabel(waiting, new Map())).toBe("等待 2 项交付");
    expect(inlineGuideBody("# 评审\r\n\r\n正文", "评审")).toBe("正文");
    expect(inlineGuideBody("# 重要\n正文", "评审")).toBe("# 重要\n正文");
  });
  const row = (id: string, n: number, override: Partial<Issue> = {}) => ({
    ...task, id, identifier: `OPS-${n}`, issueNumber: n, title: id, parentId: "root", ...override,
  });
  const root = row("root", 1, { parentId: null, status: "in_review" });
  const example = [
    row("review B", 5, { originIssueId: "design", originRunId: "r2", startedAt: new Date(11), completedAt: new Date(13) }),
    row("design", 3, { originIssueId: "root", originRunId: "r1", startedAt: new Date(10), completedAt: new Date(16) }),
    root,
    row("research", 2, { originRunId: "r1", startedAt: new Date(1), completedAt: new Date(10) }),
    row("review A", 4, { originIssueId: "design", originRunId: "r2", startedAt: new Date(10), completedAt: new Date(12) }),
    row("build", 6),
  ];
  it("shows the brief first, nests dispatches, and distinguishes simultaneous runs from queued handoffs", () => {
    const flow = buildTaskFlow(example);
    expect(flow.map(item => [item.task.id, item.depth])).toEqual([
      ["root", 0], ["research", 1], ["design", 1], ["review A", 2], ["review B", 2], ["build", 1],
    ]);
    expect(flow[0]).toMatchObject({ total: 5, done: 5 });
    expect(flow[2]).toMatchObject({ total: 2, done: 2 });
    expect(flow.filter(item => item.parallel)).toHaveLength(2);
    expect(flow[3].parallel).toEqual({ index: 0, size: 2 });
    expect(flow[4].parallel).toEqual({ index: 1, size: 2 });
    const collapsed = new Set(["design"]);
    expect(visibleTaskFlow(flow, "", collapsed).map(i => i.task.id)).toEqual(["root", "research", "design", "build"]);
    expect(visibleTaskFlow(flow, "OPS-5", collapsed).map(i => i.task.id)).toEqual(["root", "design", "review B"]);
  });

  it("orders sibling prerequisites first and never hides orphaned, cyclic or unrelated tasks", () => {
    const edge = (id: string) => [{ id } as NonNullable<Issue["blockedBy"]>[number]];
    const flow = buildTaskFlow([root, row("output", 2, { blockedBy: edge("input") }),
      row("input", 3), row("orphan", 4, { parentId: "outside" }),
      row("cycle-a", 6, { parentId: "cycle-b" }), row("cycle-b", 7, { parentId: "cycle-a" }),
      row("a", 8, { blockedBy: edge("b") }), row("b", 9, { blockedBy: edge("a") })]);
    const ids = flow.map(item => item.task.id);
    expect(ids.indexOf("input")).toBeLessThan(ids.indexOf("output"));
    expect(new Set(ids).size).toBe(8);
    expect(flow).toHaveLength(8);
    expect(flow.find(item => item.task.id === "orphan")?.depth).toBe(0);
  });

  it("shares a heading only for simultaneous peers and keeps similar titles in separate dispatches independent", () => {
    const review = (id: string, n: number, run: string) => row(id, n, {
      originRunId: run, title: `Review (${id})`, startedAt: new Date(2), completedAt: new Date(6),
    });
    const flow = buildTaskFlow([root, review("A", 2, "one"), review("B", 3, "one"), review("C", 4, "two")]);
    expect(flow[1].parallel).toMatchObject({ heading: "Review", detail: "A" });
    expect(flow[2].parallel).toMatchObject({ heading: "Review", detail: "B" });
    expect(flow[3].parallel).toBeUndefined();
  });

  it("searches long dispatch chains without a recursion limit or repeated ancestor scans", () => {
    let reads = 0;
    const rows = Array.from({ length: 3000 }, (_, n) => ({
      ...row(String(n), n), get parentId() {
        if (++reads > 30000) throw new Error("Repeated parent lookup");
        return n === 0 ? null : String(n - 1);
      },
    }));
    const flow = buildTaskFlow(rows);
    expect(visibleTaskFlow(flow, "2999", new Set())).toHaveLength(rows.length);
    expect(flow[0].total).toBe(rows.length - 1);
  });
});

describe("project task details", () => {
  it("opens only readable, same-project links in the inspector and preserves specific revision links", () => {
    const page = new URL("http://localhost/OPS/projects/demo/issues");
    const ids = new Map([["ops-1", "one"], ["two", "two"]]);
    const resolve = (href: string) => projectReadingTarget(href, page, "one", ids);
    expect(resolve("/OPS/issues/OPS-1#document-plan&viewer=full")).toEqual({ id: "one", key: "plan" });
    expect(resolve("/issues/two")).toEqual({ id: "two" });
    expect(resolve("#document-report")).toEqual({ id: "one", key: "report" });
    expect(resolve("/OPS/issues/two#document-proposal&revision=v1&interaction=request")).toEqual({
      id: "two", key: "proposal", revision: "v1",
    });
    expect(resolve("#document-report&documentIssue=two")).toEqual({ id: "two", key: "report" });
    for (const href of ["/XYZ/issues/two", "//elsewhere.org/OPS/issues/two", "/OPS/issues/missing",
      "/OPS/issues/two#document-plan&revision=old", "/OPS/issues/OPS-1#interaction-request"]) {
      expect(resolve(href)).toBeNull();
    }
  });
  it("does not treat a parent's dispatch run as an execution of its child", () => {
    expect(isTaskRun(task, { contextIssueId: "parent" })).toBe(false);
    expect(isTaskRun(task, { contextIssueId: task.id })).toBe(true);
    expect(isTaskRun(task, { contextIssueId: null })).toBe(true);
  });

  it("links directly to documents belonging to the selected task without interpreting keys as URL options", () => {
    const doc = { id: "report", companyId: "co", issueId: task.id, key: "qa & notes", title: "QA results" } as IssueDocumentSummary;
    expect(taskDocumentLinks(task)).toEqual([]);
    expect(taskDocumentLinks({ ...task, documentSummaries: [
      doc, { ...doc, issueId: "another-task" }, { ...doc, companyId: "another-company" },
    ] })).toEqual([
      { id: "report", title: "QA results", to: "/issues/OPS-1#document-qa%20%26%20notes&viewer=full" },
    ]);
  });

  it("keeps the task list scoped and stable, including completed tasks and routine runs", () => {
    const rows = [
      task,
      { ...task, id: "foreign", projectId: "p2" },
      { ...task, id: "other-company", companyId: "other" },
      { ...task, id: "new", identifier: "OPS-2", issueNumber: 2, originKind: "routine_execution" as const },
    ];
    expect(projectTaskRows(rows, "co", "p1", "").map(row => row.id)).toEqual(["new", task.id]);
    expect(projectTaskRows(rows, "co", "p1", " ops-1 ")).toEqual([task]);
    expect(rows[0]).toBe(task);
  });

  it("reads each title at most once per search across a large project", () => {
    let reads = 0;
    const rows = Array.from({ length: 2000 }, (_, i) => ({
      ...task, id: String(i), issueNumber: i,
      get title() {
        if (++reads > 2000) throw new Error("Repeated title lookup");
        return "Report " + i;
      },
    }));
    expect(projectTaskRows(rows, "co", "p1", "REPORT 19")).toHaveLength(111);
  });

  it("saves instructions alone without waking an agent and submits changes with a single follow-up on rerun", () => {
    const draft = { title: task.title, description: "Revised instructions" };
    expect(taskUpdate(task, draft, false)).toEqual({ description: draft.description });
    expect(taskUpdate(task, draft, true)).toEqual({
      description: draft.description, resume: true, comment: expect.any(String), commentClientRequestId: expect.any(String),
    });
    expect(taskUpdate({ ...task, status: "cancelled" }, null, true)).toMatchObject({ resume: true });
    expect(taskUpdate({ ...task, status: "backlog" }, null, true)).toMatchObject({ status: "todo" });
    expect(taskUpdate({ ...task, status: "in_review" }, null, true)).not.toHaveProperty("resume");
  });

  it("prevents duplicate starts, respects budget holds and explains missing assignments", () => {
    expect(runUnavailableReason(task, false, false)).toBeNull();
    expect(runUnavailableReason(task, true, false)).toBeTruthy();
    expect(runUnavailableReason(task, false, true)).toBeTruthy();
    expect(runUnavailableReason({ ...task, assigneeAgentId: null }, false, false)).toContain("负责人");
    expect(runUnavailableReason({ ...task, executionRunId: "live" }, false, false)).toBeTruthy();
    const before = (status: Issue["status"]) => [{ id: "step", status }] as Issue["blockedBy"];
    expect(runUnavailableReason({ ...task, status:"blocked", blockedBy: before("in_progress") }, false, false)).toContain("前置任务");
    expect(runUnavailableReason({ ...task, status:"blocked", blockedBy: before("cancelled") }, false, false)).toContain("已取消");
    expect(runUnavailableReason({ ...task, status:"blocked", blockedBy: before("done") }, false, false)).toBeNull();
  });

  it("reuses an open task's pending retry but still reopens a closed task and ignores stale assignees", () => {
    const scheduledRetry: Issue["scheduledRetry"] = {
      agentId: "agent", agentName: "Test", status: "scheduled_retry", runId: "waiting", retryOfRunId: "prior",
      scheduledRetryAt: new Date(0), scheduledRetryAttempt: 1, scheduledRetryReason: null,
    };
    const pending = { ...task, status: "todo" as const, scheduledRetry, executionRunId: "waiting" };
    expect(runUnavailableReason(pending, false, false)).toBeNull();
    expect(runUnavailableReason({ ...pending, executionRunId: "other" }, false, false)).toBeTruthy();
    expect(runUnavailableReason(pending, true, false)).toBeTruthy();
    expect(taskUpdate(pending, null, true)).toEqual({});
    expect(taskUpdate(pending, { title: task.title, description: "New" }, true)).toEqual({ description: "New" });
    expect(taskUpdate({ ...pending, status: "done" }, null, true)).toMatchObject({ resume: true });
    expect(taskUpdate({ ...pending, assigneeAgentId: "other" }, null, true)).toHaveProperty("comment");
  });
});
