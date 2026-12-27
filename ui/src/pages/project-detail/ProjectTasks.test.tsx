// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryKeys } from "@/lib/queryKeys";
import { ProjectTasks } from "./ProjectTasks";
import type { ProjectTaskRow } from "./project-tasks";

const state = vi.hoisted(() => ({ mobile: false, create: vi.fn() }));
vi.mock("@/context/SidebarContext", () => ({ useSidebar: () => ({ isMobile: state.mobile }) }));
vi.mock("@/context/DialogContext", () => ({ useDialogActions: () => ({ openNewIssue: state.create }) }));
vi.mock("@/lib/router", async () => import("react-router-dom"));
vi.mock("./ProjectTaskDetail", () => ({
  ProjectTaskDetail: ({ row }: { row: ProjectTaskRow }) => <>
    <output>{row.id}</output>
    <a href="/OPS/issues/OPS-2#document-plan">Read plan</a>
    <a href="/OPS/issues/OPS-3">See related task</a>
  </>,
}));
vi.mock("@/api/issues", () => ({ issuesApi: {
  listInteractions: async () => [],
  listApprovals: async () => [],
  documentSummariesByKey: async () => ({ items: [] }),
  getDocument: async () => new Promise(() => {}),
} }));

const key = [...queryKeys.issues.listByProject("company", "project"), "task-index"];
const tasks = Array.from({ length: 1200 }, (_, i) => ({
  id: `id-${i}`, title: `Task ${i}`, identifier: `OPS-${i}`, issueNumber: i,
  companyId: "company", projectId: "project", status: "done", assigneeAgentId: null, assigneeUserId: null,
}));
let host: HTMLDivElement;
let root: Root;
let client: QueryClient;
let search: string;
function Page() {
  search = useLocation().search;
  return <ProjectTasks projectId="project" companyId="company" liveIssueIds={new Set()} paused={false}
    diagram={new URLSearchParams(search).get("view") === "flow"} />;
}
function render(entry = "/projects/project/issues") {
  act(() => root.render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}><Page /></MemoryRouter>
    </QueryClientProvider>,
  ));
}
const current = () => host.querySelector('[aria-current="true"]')?.textContent;
const detail = () => host.querySelector("output")?.textContent;
const row = (id: number) => [...host.querySelectorAll("button")].find(item => item.textContent?.includes(`OPS-${id}`))!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.mobile = false;
  host = document.createElement("div");
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(key, tasks);
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  vi.unstubAllGlobals();
});

describe("project task selection", () => {
  it("follows the next assignee only while requested and stops on manual inspection", async () => {
    const progress = (n: number) => [1, 2, 3].map(i => ({
      ...tasks[i], status: i === n ? "in_progress" : i < n ? "done" : "blocked", parentId: i === 1 ? null : "id-1",
    }));
    client.setQueryData(key, progress(1));
    render("/projects/project/issues?view=flow&task=id-1");
    const canvas = host.querySelector(".task-diagram-canvas");
    const toggle = host.querySelector<HTMLButtonElement>('[aria-label="跟随执行进度"]')!;
    act(() => toggle.click());
    act(() => client.setQueryData(key, progress(2)));
    render();
    expect(detail()).toBe("id-2");
    act(() => host.querySelector<HTMLButtonElement>('[data-flow-node="id-1"]')!.click());
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    act(() => client.setQueryData(key, progress(3)));
    render();
    expect(detail()).toBe("id-1");
    expect(host.querySelector(".task-diagram-canvas")).toBe(canvas);
  });
  it("returns to the selected step from the archive and jumps between ongoing work and the latest delivery", () => {
    client.setQueryData(key, [
      { ...tasks[1], status: "in_progress" }, { ...tasks[2], completedAt: new Date(9) },
      { ...tasks[3], completedAt: new Date(4) }, { ...tasks[4], isArchivedForMe: true },
    ]);
    render("/projects/project/issues?view=flow&task=id-1");
    const click = (label: string) => act(() => [...host.querySelectorAll("button")].find(el => el.textContent?.includes(label))!.click());
    click("查看归档");
    expect(detail()).toBe("id-4");
    click("返回当前任务");
    expect(detail()).toBe("id-1");
    const canvas = host.querySelector(".task-diagram-canvas");
    click("最近完成");
    expect(detail()).toBe("id-2");
    click("正在处理");
    expect(detail()).toBe("id-1");
    expect(host.querySelector(".task-diagram-canvas")).toBe(canvas);
  });
  it("keeps archived work out of current flows and reopens the archive without deleting either selection", () => {
    client.setQueryData(key, [tasks[1], {...tasks[2], isArchivedForMe:true}]);
    render("/projects/project/issues?view=flow");
    expect(detail()).toBe("id-1");
    const toggle = (text:string) => act(() => [...host.querySelectorAll("button")].find(el=>el.textContent?.includes(text))!.click());
    toggle("查看归档");
    expect(detail()).toBe("id-2");
    toggle("返回当前任务");
    expect(detail()).toBe("id-1");
  });

  it("keeps the diagram mounted and zoomed while reading linked steps and documents", () => {
    client.setQueryData(key, [tasks[1],{ ...tasks[2],parentId:"id-1" },{ ...tasks[3],parentId:"id-1" }]);
    render("/OPS/projects/project/issues?view=flow&task=id-1");
    const canvas = host.querySelector(".task-diagram-canvas");
    const open = (selector: string) => act(() => host.querySelector<HTMLElement>(selector)!.click());
    open('button[aria-label="Zoom in"]');
    open('a[href$="OPS-3"]');
    expect(detail()).toBe("id-3");
    open('a[href$="#document-plan"]');
    expect(new URLSearchParams(search).get("document")).toBe("plan");
    expect(new URLSearchParams(search).get("task")).toBe("id-2");
    expect(host.querySelector(".task-diagram-canvas")).toBe(canvas);
    expect(host.querySelector('[title="Actual size"]')?.textContent).toBe("110%");
  });
  it("opens a middle step beside the diagram, follows the handoff and keeps the flow URL", () => {
    client.setQueryData(key, [
      tasks[1],
      { ...tasks[2], parentId: "id-1", completedAt: new Date(4) },
      { ...tasks[3], parentId: "id-1", startedAt: new Date(6), completedAt: new Date(7) },
    ]);
    render("/projects/project/issues?view=flow");
    const node = (id: string) => host.querySelector<HTMLButtonElement>(`button[data-flow-node="${id}"]`)!;
    expect(detail()).toBe("id-1");
    expect(host.querySelectorAll("g[data-kind=sequence]")).toHaveLength(1);
    act(() => node("id-2").click());
    expect(detail()).toBe("id-2");
    expect(node("id-2").getAttribute("aria-current")).toBe("step");
    expect(new URLSearchParams(search).get("task")).toBe("id-2");
    expect(new URLSearchParams(search).get("view")).toBe("flow");
    act(() => node("return:id-1").click());
    expect(detail()).toBe("id-1");
    expect(node("return:id-1").getAttribute("aria-current")).toBe("step");
    expect(node("id-1").getAttribute("aria-current")).toBeNull();
  });

  it("keeps the picked step and zoom when returning to the diagram on mobile", () => {
    state.mobile = true;
    client.setQueryData(key, [tasks[1], { ...tasks[2], parentId: "id-1" }]);
    render("/projects/project/issues?view=flow");
    const click = (selector: string) => act(() => host.querySelector<HTMLButtonElement>(selector)!.click());
    click('button[aria-label="Zoom in"]');
    click('button[data-flow-node="id-2"]');
    expect(detail()).toBe("id-2");
    click('[aria-label="Selected task"] button');
    expect(detail()).toBeUndefined();
    expect(host.querySelector('[aria-current="step"]')?.textContent).toContain("OPS-2");
    expect(host.querySelector('[title="Actual size"]')?.textContent).toBe("110%");
  });

  it("limits a large related diagram to one page and locates linked steps past page one", () => {
    client.setQueryData(key, tasks.map(t => ({ ...t, parentId: t.issueNumber ? "id-0" : null })));
    render("/projects/project/issues?view=flow&task=id-804");
    expect(detail()).toBe("id-804");
    expect(host.querySelectorAll("[data-flow-node]")).toHaveLength(60);
    expect(host.querySelector('[aria-current="step"]')?.textContent).toContain("OPS-804");
  });

  it("starts with the brief, shows the dispatch tree, and collapses only the chosen branch", () => {
    const example = [
      { ...tasks[1], parentId: null },
      { ...tasks[2], parentId: "id-1" },
      ...[3, 4].map(i => ({
        ...tasks[i], parentId: "id-1", originIssueId: "id-2", originRunId: "run",
        startedAt: new Date(i), completedAt: new Date(9),
      })),
      { ...tasks[5], parentId: "id-1" },
    ];
    client.setQueryData(key, example);
    render();
    expect(detail()).toBe("id-1");
    expect(current()).toContain("已完成 4/4");
    expect(host.textContent).toContain("2 个并行任务");
    act(() => row(4).click());
    const toggle = () => host.querySelector<HTMLButtonElement>('button[aria-label$="subtasks of OPS-2"]')!;
    act(() => toggle().click());
    expect(detail()).toBe("id-2");
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(row(4)).toBeUndefined();
    expect(row(5)).toBeDefined();
    act(() => toggle().click());
    expect(row(4)).toBeDefined();
  });

  it("opens a deep link on its own page and updates the highlight, details and URL together", () => {
    render("/projects/project/issues?task=id-32&view=details");
    expect(detail()).toBe("id-32");
    expect(current()).toContain("OPS-32");
    expect(host.querySelectorAll("button").length).toBeLessThan(60);
    act(() => row(33).click());
    expect(detail()).toBe("id-33");
    expect(current()).toContain("OPS-33");
    expect(new URLSearchParams(search).get("task")).toBe("id-33");
    expect(new URLSearchParams(search).get("view")).toBe("details");
  });

  it("keeps the open task when a scheduled task arrives and never opens a different project's task", () => {
    render();
    expect(detail()).toBe("id-1199");
    client.setQueryData(key, [...tasks, { ...tasks[0], id: "new", issueNumber: 1200 }]);
    render();
    expect(detail()).toBe("id-1199");
    client.setQueryData(key, tasks.map(task => task.id === "id-1199" ? { ...task, projectId: "other" } : task));
    render();
    expect(detail()).toBeUndefined();
  });

  it("opens a single pane on mobile and returns to the task list", () => {
    state.mobile = true;
    render();
    expect(detail()).toBeUndefined();
    act(() => row(1175).click());
    expect(detail()).toBe("id-1175");
    expect(row(1175)).toBeUndefined();
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Selected task"] button')!.click());
    expect(detail()).toBeUndefined();
    expect(row(1175)).toBeDefined();
  });
});
