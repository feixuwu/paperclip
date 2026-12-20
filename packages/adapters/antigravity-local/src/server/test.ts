import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type {
  AdapterEnvironmentCheck,
  AdapterEnvironmentTestContext,
  AdapterEnvironmentTestResult,
} from "@paperclipai/adapter-utils";
import { asString, ensureAbsoluteDirectory, parseObject } from "@paperclipai/adapter-utils/server-utils";
import { resolveAntigravityCommand } from "./execute.js";

const execFileAsync = promisify(execFile);

export async function testEnvironment(
  ctx: AdapterEnvironmentTestContext,
): Promise<AdapterEnvironmentTestResult> {
  const checks: AdapterEnvironmentCheck[] = [];
  const config = parseObject(ctx.config);
  const command = resolveAntigravityCommand(asString(config.command, "agy"));
  const cwd = asString(config.cwd, "").trim();

  if (cwd) {
    try {
      await ensureAbsoluteDirectory(cwd, { createIfMissing: false });
      checks.push({ code: "cwd_ok", level: "info", message: `Working directory exists: ${cwd}` });
    } catch (err) {
      checks.push({
        code: "cwd_invalid",
        level: "error",
        message: `Working directory is not accessible: ${cwd}`,
        detail: String(err),
      });
    }
  }

  try {
    const { stdout, stderr } = await execFileAsync(command, ["--version"], {
      timeout: 8000,
      windowsHide: true,
    });
    const version = (stdout || stderr || "").trim();
    checks.push({
      code: "agy_cli_ready",
      level: "info",
      message: `Antigravity CLI found (${version || command})`,
      detail: command,
    });
  } catch (err) {
    checks.push({
      code: "agy_cli_missing",
      level: "error",
      message: `Antigravity CLI command "${command}" could not be executed.`,
      detail: String(err),
      hint: "Install Antigravity CLI (agy) and sign in with `agy` or `agy login`.",
    });
  }

  const status = checks.some((c) => c.level === "error")
    ? "fail"
    : checks.some((c) => c.level === "warn")
      ? "warn"
      : "pass";

  return {
    adapterType: "antigravity_local",
    status,
    checks,
    testedAt: new Date().toISOString(),
  };
}
