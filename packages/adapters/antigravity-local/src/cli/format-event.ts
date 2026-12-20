import pc from "picocolors";

export function printAntigravityStreamEvent(raw: string, debug: boolean): void {
  const line = raw.trim();
  if (!line) return;
  if (!line.startsWith("{")) {
    console.log(line);
    return;
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(line) as Record<string, unknown>;
  } catch {
    console.log(line);
    return;
  }

  const event = typeof parsed.event === "string" ? parsed.event : "";
  if (event === "init") {
    const init = (parsed.init ?? {}) as Record<string, unknown>;
    console.log(
      pc.blue(`[antigravity] session=${String(parsed.conversation_id ?? "")} model=${String(init.model ?? "")}`),
    );
    return;
  }
  if (event === "step_update") {
    const step = (parsed.step_update ?? {}) as Record<string, unknown>;
    if (step.step_type === "agent_response" && typeof step.text_delta === "string") {
      process.stdout.write(step.text_delta);
      return;
    }
    if (debug) {
      console.log(pc.gray(`[antigravity:${String(step.step_type ?? "")}] ${String(step.state ?? "")}`));
    }
    return;
  }
  if (event === "result") {
    const res = (parsed.result ?? {}) as Record<string, unknown>;
    const status = String(res.status ?? "DONE");
    const color = status === "SUCCESS" ? pc.green : pc.red;
    console.log("\n" + color(`[antigravity result] ${status}${res.error ? `: ${String(res.error)}` : ""}`));
  }
}
