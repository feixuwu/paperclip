import type { TranscriptEntry } from "@paperclipai/adapter-utils";

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function asStr(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function asNum(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

export function parseAntigravityStdoutLine(line: string, ts: string): TranscriptEntry[] {
  const trimmed = line.trim();
  if (!trimmed) return [];
  if (!trimmed.startsWith("{")) {
    return [{ kind: "stdout", ts, text: trimmed }];
  }
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = asRecord(JSON.parse(trimmed));
  } catch {
    return [{ kind: "stdout", ts, text: trimmed }];
  }
  if (!parsed) return [];

  const event = asStr(parsed.event);
  if (event === "init") {
    const init = asRecord(parsed.init);
    return [
      {
        kind: "init",
        ts,
        model: asStr(init?.model),
        sessionId: asStr(parsed.conversation_id),
      },
    ];
  }

  if (event === "step_update") {
    const step = asRecord(parsed.step_update);
    if (!step) return [];
    const stepType = asStr(step.step_type);
    if (stepType === "agent_response") {
      const delta = asStr(step.text_delta);
      if (delta) return [{ kind: "assistant", ts, text: delta, delta: true }];
      return [];
    }
    if (stepType === "thinking" || stepType === "thought") {
      const delta = asStr(step.text_delta) || asStr(step.thinking_delta);
      if (delta) return [{ kind: "thinking", ts, text: delta, delta: true }];
      return [];
    }
    if (stepType === "tool") {
      // agy reports one step twice. Its nested parameters and output may
      // contain environment values, so only surface the name and state.
      const info = asRecord(step.tool_info);
      const name = asStr(step.tool_name) || asStr(info?.name) || "tool";
      const toolUseId = String(step.step_index ?? "");
      const state = asStr(step.state);
      if (state === "ACTIVE") return [{ kind: "tool_call", ts, name, toolUseId, input: {} }];
      if (state === "DONE" || state === "FAILED" || state === "ERROR") {
        return [{ kind: "tool_result", ts, toolUseId, toolName: name, content: state, isError: state !== "DONE" || Boolean(step.error) }];
      }
      return [];
    }
    if (stepType === "tool_call" || stepType === "tool_use") {
      const name = asStr(step.tool_name) || asStr(step.name) || "tool";
      return [{ kind: "tool_call", ts, name, input: step.arguments ?? step.input ?? {} }];
    }
    if (stepType === "tool_result") {
      const content = typeof step.output === "string" ? step.output : JSON.stringify(step.output ?? "");
      return [
        {
          kind: "tool_result",
          ts,
          toolUseId: asStr(step.tool_call_id) || asStr(step.step_index),
          content,
          isError: Boolean(step.error),
        },
      ];
    }
    return [];
  }

  if (event === "result") {
    const res = asRecord(parsed.result);
    if (!res) return [];
    const usage = asRecord(res.usage);
    const err = asStr(res.error);
    const status = asStr(res.status).toUpperCase();
    return [
      {
        kind: "result",
        ts,
        text: asStr(res.response),
        inputTokens: asNum(usage?.input_tokens),
        outputTokens: asNum(usage?.output_tokens),
        cachedTokens: asNum(usage?.cache_read_tokens),
        costUsd: 0,
        subtype: status.toLowerCase() || "success",
        isError: status === "ERROR" || status === "FAILED" || Boolean(err),
        errors: err ? [err] : [],
      },
    ];
  }

  return [];
}
