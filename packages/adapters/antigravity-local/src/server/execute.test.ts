import os from "node:os";
import path from "node:path";
import type { AdapterExecutionContext } from "@paperclipai/adapter-utils";
import { afterEach, expect, it, vi } from "vitest";
import { runChildProcess } from "@paperclipai/adapter-utils/server-utils";
import { execute } from "./execute.js";

vi.mock("@paperclipai/adapter-utils/server-utils", async importOriginal => ({
  ...await importOriginal<typeof import("@paperclipai/adapter-utils/server-utils")>(),
  runChildProcess: vi.fn(async () => ({
    stdout: '{"event":"result","result":{"status":"SUCCESS","response":"ok"}}',
    stderr: "", signal: null, exitCode: 0, timedOut: false,
  })),
}));

afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

it("delivers the project, task brief and run identity to agy without inheriting server credentials", async () => {
  vi.stubEnv("PAPERCLIP_AGENT_JWT_SECRET", "server-only-test-value");
  const cwd = path.resolve(os.tmpdir());
  const onMeta = vi.fn();
  await execute({
    agent: { id: "agent", companyId: "company", name: "Producer" },
    runId: "run", authToken: "run-only-test-value", runtime: {},
    config: { cwd: process.cwd() }, onLog: vi.fn(), onMeta,
    context: {
      taskId: "task", wakeReason: "issue_assigned",
      paperclipWorkspace: { source: "project_primary", cwd },
      paperclipTaskMarkdown: "Design the three-city campaign.",
    },
  } as unknown as AdapterExecutionContext);
  const [, , args, options] = vi.mocked(runChildProcess).mock.calls[0]!;
  expect(options.cwd).toBe(cwd);
  expect(options.env).toMatchObject({
    PAPERCLIP_RUN_ID: "run", PAPERCLIP_TASK_ID: "task", PAPERCLIP_WORKSPACE_CWD: cwd,
    PAPERCLIP_API_KEY: "run-only-test-value", PAPERCLIP_WAKE_REASON: "issue_assigned",
  });
  expect(options.env).not.toHaveProperty("PAPERCLIP_AGENT_JWT_SECRET");
  expect(args.join(" ")).toContain("Design the three-city campaign.");
  expect(JSON.stringify(onMeta.mock.calls)).not.toContain("run-only-test-value");
  expect(options.timeoutSec).toBe(900);
});

it("scopes session resume to the same task even when sharing a project cwd, and honors explicit timeoutSec", async () => {
  const cwd = path.resolve(os.tmpdir());
  vi.mocked(runChildProcess).mockResolvedValue({
    stdout: '{"event":"result","result":{"conversation_id":"conv-new","status":"SUCCESS","response":"ok"}}',
    stderr: "", signal: null, exitCode: 0, timedOut: false,
  });

  // Different task sharing the same project cwd must NOT resume the prior conversation.
  const isolated = await execute({
    agent: { id: "agent", companyId: "company", name: "QA" },
    runId: "run-2", authToken: "tok",
    runtime: { sessionId: "conv-old", sessionParams: { sessionId: "conv-old", cwd, taskId: "task-1" } },
    config: { cwd, timeoutSec: 0 }, onLog: vi.fn(),
    context: { taskId: "task-2", paperclipWorkspace: { source: "project_primary", cwd } },
  } as unknown as AdapterExecutionContext);
  const [, , args1, opts1] = vi.mocked(runChildProcess).mock.calls[0]!;
  expect(args1).not.toContain("--resume");
  expect(opts1.timeoutSec).toBe(0);
  expect(isolated.sessionParams).toEqual({ sessionId: "conv-new", cwd, taskId: "task-2" });

  // Same task in the same cwd DOES resume its session.
  await execute({
    agent: { id: "agent", companyId: "company", name: "QA" },
    runId: "run-3", authToken: "tok",
    runtime: { sessionId: "conv-new", sessionParams: { sessionId: "conv-new", cwd, taskId: "task-2" } },
    config: { cwd }, onLog: vi.fn(),
    context: { taskId: "task-2", paperclipWorkspace: { source: "project_primary", cwd } },
  } as unknown as AdapterExecutionContext);
  const [, , args2] = vi.mocked(runChildProcess).mock.calls[1]!;
  expect(args2).toContain("--resume");
  expect(args2).toContain("conv-new");
});
