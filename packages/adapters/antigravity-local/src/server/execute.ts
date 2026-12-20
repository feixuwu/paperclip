import fs from "node:fs";
import fsPromises from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AdapterExecutionContext, AdapterExecutionResult } from "@paperclipai/adapter-utils";
import {
  asBoolean,
  asNumber,
  asString,
  asStringArray,
  buildInvocationEnvForLogs,
  buildPaperclipEnv,
  DEFAULT_PAPERCLIP_AGENT_PROMPT_TEMPLATE,
  ensureAbsoluteDirectory,
  ensurePathInEnv,
  parseObject,
  renderTemplate,
  runChildProcess,
} from "@paperclipai/adapter-utils/server-utils";
import { DEFAULT_ANTIGRAVITY_LOCAL_MODEL } from "../index.js";
import {
  extractAntigravityRuntimeEvents,
  isAntigravityUnknownSessionError,
  parseAntigravityJsonl,
} from "./parse.js";

const MAX_INLINE_PRINT_CHARS = 12000;

export function resolveAntigravityCommand(configuredCommand: string): string {
  const trimmed = configuredCommand.trim();
  if (trimmed && trimmed !== "agy") return trimmed;
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const defaultExe = path.join(localAppData, "agy", "bin", "agy.exe");
    if (fs.existsSync(defaultExe)) return defaultExe;
  } else {
    const homeBin = path.join(os.homedir(), ".local", "bin", "agy");
    if (fs.existsSync(homeBin)) return homeBin;
  }
  return trimmed || "agy";
}

function buildRuntimeEnv(
  agent: AdapterExecutionContext["agent"],
  configEnv: Record<string, unknown>,
  authToken?: string,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === "string") env[k] = v;
  }
  const paperclipEnv = buildPaperclipEnv(agent);
  for (const [k, v] of Object.entries(paperclipEnv)) {
    if (typeof v === "string") env[k] = v;
  }
  if (authToken) {
    env.PAPERCLIP_API_KEY = authToken;
  }
  for (const [k, v] of Object.entries(configEnv)) {
    if (typeof v === "string") {
      env[k] = v;
    } else if (v && typeof v === "object" && (v as Record<string, unknown>).type === "plain") {
      const val = (v as Record<string, unknown>).value;
      if (typeof val === "string") env[k] = val;
    }
  }
  if (process.platform === "win32") {
    if (!env.SystemRoot) env.SystemRoot = "C:\\Windows";
    if (!env.WINDIR) env.WINDIR = "C:\\Windows";
  }
  if (!env.NO_COLOR) env.NO_COLOR = "1";
  if (!env.AGY_CLI_DISABLE_AUTO_UPDATE) env.AGY_CLI_DISABLE_AUTO_UPDATE = "1";
  return Object.fromEntries(
    Object.entries(ensurePathInEnv(env)).filter((e): e is [string, string] => typeof e[1] === "string"),
  );
}

function createEventForwardingLog(
  onLog: AdapterExecutionContext["onLog"],
  onEvent?: AdapterExecutionContext["onEvent"],
): { log: AdapterExecutionContext["onLog"]; flush: () => Promise<void> } {
  if (!onEvent) return { log: onLog, flush: async () => {} };
  let buffer = "";
  const emitLine = async (raw: string) => {
    for (const ev of extractAntigravityRuntimeEvents(raw)) {
      await onEvent({ eventType: ev.eventType, stream: "stdout", message: ev.message, payload: ev.payload });
    }
  };
  return {
    log: async (stream, chunk) => {
      await onLog(stream, chunk);
      if (stream !== "stdout") return;
      buffer += chunk;
      let idx: number;
      while ((idx = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        await emitLine(line);
      }
    },
    flush: async () => {
      if (buffer.trim()) {
        const rem = buffer;
        buffer = "";
        await emitLine(rem);
      }
    },
  };
}

export async function execute(ctx: AdapterExecutionContext): Promise<AdapterExecutionResult> {
  const { runId, agent, runtime, config, context, onLog, onMeta, onEvent, authToken } = ctx;

  const command = resolveAntigravityCommand(asString(config.command, "agy"));
  const cwd = asString(config.cwd, "") || process.cwd();
  await ensureAbsoluteDirectory(cwd, { createIfMissing: true });

  const model = asString(config.model, DEFAULT_ANTIGRAVITY_LOCAL_MODEL).trim();
  const effort = asString(config.effort, "").trim();
  const dangerouslySkipPermissions = asBoolean(config.dangerouslySkipPermissions, true);
  const timeoutSec = asNumber(config.timeoutSec, 0);
  const graceSec = asNumber(config.graceSec, 15);
  const extraArgs = asStringArray(config.extraArgs);
  const instructionsFilePath = asString(config.instructionsFilePath, "").trim();
  const promptTemplate = asString(config.promptTemplate, DEFAULT_PAPERCLIP_AGENT_PROMPT_TEMPLATE);

  const env = buildRuntimeEnv(agent, parseObject(config.env), authToken);

  const sections: string[] = [];
  if (instructionsFilePath) {
    try {
      const content = await fsPromises.readFile(instructionsFilePath, "utf8");
      if (content.trim()) {
        sections.push(content.trim());
      }
    } catch (err) {
      await onLog("stderr", `[antigravity_local] Warning: failed to read instructionsFilePath "${instructionsFilePath}": ${String(err)}\n`);
    }
  }

  const paperclipKeys = Object.keys(env).filter((k) => k.startsWith("PAPERCLIP_")).sort();
  if (paperclipKeys.length > 0) {
    sections.push(
      `Paperclip runtime note:\nAvailable PAPERCLIP_* environment variables: ${paperclipKeys.join(", ")}\n` +
        (process.platform === "win32"
          ? "Note: SystemRoot and WINDIR are pre-set for local HTTP calls to PAPERCLIP_API_URL.\n"
          : ""),
    );
  }

  const renderedPrompt = renderTemplate(promptTemplate, {
    agentId: agent.id,
    companyId: agent.companyId,
    runId,
    company: { id: agent.companyId },
    agent,
    run: { id: runId, source: "on_demand" },
    context,
  });
  sections.push(renderedPrompt);
  const fullPrompt = sections.join("\n\n");

  const storedParams = parseObject(runtime.sessionParams);
  const runtimeSessionId = asString(storedParams.sessionId, runtime.sessionId ?? "").trim();
  const runtimeSessionCwd = asString(storedParams.cwd, "").trim();
  const canResume =
    runtimeSessionId.length > 0 &&
    (runtimeSessionCwd.length === 0 || path.resolve(runtimeSessionCwd) === path.resolve(cwd));
  const initialSessionId = canResume ? runtimeSessionId : null;

  const tmpDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), "paperclip-agy-"));
  let promptArgValue = fullPrompt;
  const addDirs: string[] = [];
  if (instructionsFilePath) {
    addDirs.push(path.dirname(instructionsFilePath));
  }
  if (fullPrompt.length > MAX_INLINE_PRINT_CHARS) {
    const promptFilePath = path.join(tmpDir, "paperclip-run-prompt.md");
    await fsPromises.writeFile(promptFilePath, fullPrompt, "utf8");
    addDirs.push(tmpDir);
    promptArgValue = `Read the complete task instructions from "${promptFilePath}" and execute them immediately in the current workspace.`;
  }

  const buildArgs = (resumeSessionId: string | null): string[] => {
    const args: string[] = ["--output-format", "stream-json"];
    if (dangerouslySkipPermissions) args.push("--dangerously-skip-permissions");
    if (model) args.push("--model", model);
    if (effort) args.push("--effort", effort);
    if (resumeSessionId) args.push("--resume", resumeSessionId);
    for (const d of addDirs) {
      args.push("--add-dir", d);
    }
    if (extraArgs.length > 0) args.push(...extraArgs);
    args.push(`--print=${promptArgValue}`);
    return args;
  };

  const runAttempt = async (resumeSessionId: string | null) => {
    const args = buildArgs(resumeSessionId);
    if (onMeta) {
      await onMeta({
        adapterType: "antigravity_local",
        command,
        cwd,
        commandArgs: args.map((a) => (a.startsWith("--print=") ? `--print=<${promptArgValue.length} chars>` : a)),
        env: buildInvocationEnvForLogs(env, { runtimeEnv: env }),
        prompt: fullPrompt,
        context,
      });
    }
    const { log, flush } = createEventForwardingLog(onLog, onEvent);
    const proc = await runChildProcess(runId, command, args, {
      cwd,
      env,
      timeoutSec,
      graceSec,
      onLog: log,
    });
    await flush();
    return proc;
  };

  try {
    let proc = await runAttempt(initialSessionId);
    let clearSession = false;

    if (
      initialSessionId &&
      !proc.timedOut &&
      (proc.exitCode ?? 0) !== 0 &&
      isAntigravityUnknownSessionError(proc.stdout, proc.stderr)
    ) {
      await onLog("stderr", `[antigravity_local] Session "${initialSessionId}" not found; retrying with a fresh session.\n`);
      proc = await runAttempt(null);
      clearSession = true;
    }

    const parsed = parseAntigravityJsonl(proc.stdout);
    const resolvedSessionId = parsed.sessionId || (clearSession ? null : initialSessionId);
    const exitCode = proc.exitCode;
    const failed = proc.timedOut || (exitCode ?? 0) !== 0 || parsed.isError;
    const errorMessage = failed
      ? proc.timedOut
        ? `Antigravity CLI timed out after ${timeoutSec}s`
        : parsed.errorMessage || proc.stderr.trim().slice(0, 500) || `Antigravity CLI exited with code ${exitCode}`
      : null;

    return {
      exitCode: failed && exitCode === 0 ? 1 : exitCode,
      signal: proc.signal,
      timedOut: proc.timedOut,
      errorMessage,
      usage: parsed.usage,
      sessionId: resolvedSessionId,
      sessionParams: resolvedSessionId ? { sessionId: resolvedSessionId, cwd } : null,
      sessionDisplayId: resolvedSessionId,
      provider: "google",
      model: parsed.model || model || DEFAULT_ANTIGRAVITY_LOCAL_MODEL,
      billingType: "subscription",
      resultJson: parsed.resultJson,
      summary: parsed.summary || null,
      clearSession,
    };
  } finally {
    await fsPromises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
