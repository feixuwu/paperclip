import { describe, expect, it } from "vitest";
import { isAntigravityUnknownSessionError, parseAntigravityJsonl } from "./parse.js";
import { parseAntigravityStdoutLine } from "../ui/parse-stdout.js";
import { sessionCodec } from "./index.js";

describe("antigravity_local parser & sessionCodec", () => {
  it("parses real agy stream-json output into session, summary, model, and usage", () => {
    const sample = [
      JSON.stringify({
        event: "init",
        conversation_id: "conv-123",
        init: { model: "gemini-4-neon-high", cwd: "G:\\Github\\game-studio-sandbox-v2" },
      }),
      JSON.stringify({
        event: "step_update",
        step_update: { conversation_id: "conv-123", step_index: 1, state: "ACTIVE", step_type: "agent_response", text_delta: "Hello " },
      }),
      JSON.stringify({
        event: "result",
        result: {
          conversation_id: "conv-123",
          status: "SUCCESS",
          response: "Hello world\n",
          usage: { input_tokens: 1200, output_tokens: 42, cache_read_tokens: 800 },
        },
      }),
    ].join("\n");

    const parsed = parseAntigravityJsonl(sample);
    expect(parsed.sessionId).toBe("conv-123");
    expect(parsed.model).toBe("gemini-4-neon-high");
    expect(parsed.summary).toBe("Hello world");
    expect(parsed.isError).toBe(false);
    expect(parsed.usage).toEqual({ inputTokens: 1200, cachedInputTokens: 800, outputTokens: 42 });

    const uiEntries = sample.split("\n").flatMap((line) => parseAntigravityStdoutLine(line, "2026-12-20T00:00:00Z"));
    expect(uiEntries.map((e) => e.kind)).toEqual(["init", "assistant", "result"]);
  });

  it("pairs running and finished agy tool steps in the run view without exposing shell output", () => {
    const step = { step_type: "tool", step_index: 3, tool_name: "run_command",
      tool_info: { parameters: { command: "private-command" }, output: "private-output" } };
    const entries = ["ACTIVE", "DONE"].flatMap(state => parseAntigravityStdoutLine(
      JSON.stringify({ event: "step_update", step_update: { ...step, state } }), "now",
    ));
    expect(entries).toMatchObject([
      { kind: "tool_call", toolUseId: "3", name: "run_command" },
      { kind: "tool_result", toolUseId: "3", isError: false },
    ]);
    expect(JSON.stringify(entries)).not.toContain("private-");
  });

  it("detects unknown session errors and round-trips sessionCodec", () => {
    expect(isAntigravityUnknownSessionError("", "Error: conversation not found")).toBe(true);
    expect(isAntigravityUnknownSessionError("OK", "")).toBe(false);

    const encoded = sessionCodec.serialize({ sessionId: "conv-123", cwd: "G:\\work", taskId: "task-42" });
    expect(sessionCodec.deserialize(encoded)).toEqual({ sessionId: "conv-123", cwd: "G:\\work", taskId: "task-42" });
    expect(sessionCodec.getDisplayId?.(encoded)).toBe("conv-123");
  });

  it("accumulates step_update usage without double-counting repeated step_index, and prefers result.usage when present", () => {
    const partial = [
      JSON.stringify({ event: "step_update", step_update: { step_index: 1, state: "ACTIVE", step_type: "agent_response", text_delta: "A", usage: { input_tokens: 60, output_tokens: 10, cache_read_tokens: 20 } } }),
      JSON.stringify({ event: "step_update", step_update: { step_index: 1, state: "DONE", step_type: "agent_response", text_delta: "", usage: { input_tokens: 100, output_tokens: 20, cache_read_tokens: 50 } } }),
      JSON.stringify({ event: "step_update", step_update: { step_index: 2, state: "DONE", step_type: "agent_response", text_delta: "B", usage: { input_tokens: 250, output_tokens: 40, cache_read_tokens: 150 } } }),
    ].join("\n");
    expect(parseAntigravityJsonl(partial).usage).toEqual({ inputTokens: 350, cachedInputTokens: 200, outputTokens: 60 });

    const complete = [
      partial,
      JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "AB", usage: { input_tokens: 355, output_tokens: 61, cache_read_tokens: 200 } } }),
    ].join("\n");
    expect(parseAntigravityJsonl(complete).usage).toEqual({ inputTokens: 355, cachedInputTokens: 200, outputTokens: 61 });
  });
});
