import { asNumber, asString, parseJson, parseObject } from "@paperclipai/adapter-utils/server-utils";

export interface ParsedAntigravityUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

export interface ParsedAntigravityResult {
  sessionId: string | null;
  model: string | null;
  summary: string;
  usage: ParsedAntigravityUsage;
  errorMessage: string | null;
  isError: boolean;
  resultJson: Record<string, unknown> | null;
}

export interface AntigravityRuntimeEvent {
  eventType: string;
  message: string;
  payload?: Record<string, unknown>;
}

function readUsageObject(raw: unknown): ParsedAntigravityUsage | null {
  const obj = parseObject(raw);
  const inputTokens = asNumber(obj.input_tokens, -1);
  const outputTokens = asNumber(obj.output_tokens, -1);
  const cachedInputTokens = asNumber(obj.cache_read_tokens, 0);
  if (inputTokens < 0 && outputTokens < 0) return null;
  return {
    inputTokens: Math.max(0, inputTokens),
    cachedInputTokens: Math.max(0, cachedInputTokens),
    outputTokens: Math.max(0, outputTokens),
  };
}

export function parseAntigravityJsonl(stdout: string): ParsedAntigravityResult {
  let sessionId: string | null = null;
  let model: string | null = null;
  let responseChunks: string[] = [];
  let finalResponse = "";
  const stepUsageByIndex = new Map<number, ParsedAntigravityUsage>();
  const unindexedStepUsage: ParsedAntigravityUsage[] = [];
  let resultUsage: ParsedAntigravityUsage | null = null;
  let errorMessage: string | null = null;
  let isError = false;
  let resultJson: Record<string, unknown> | null = null;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || !line.startsWith("{")) continue;
    const parsed = parseJson(line);
    if (!parsed) continue;

    const event = asString(parsed.event, "");
    const topConvId = asString(parsed.conversation_id, "");
    if (topConvId) sessionId = topConvId;

    if (event === "init") {
      const init = parseObject(parsed.init);
      const initModel = asString(init.model, "");
      if (initModel) model = initModel;
      continue;
    }

    if (event === "step_update") {
      const step = parseObject(parsed.step_update);
      const stepConvId = asString(step.conversation_id, "");
      if (stepConvId) sessionId = stepConvId;
      const stepType = asString(step.step_type, "");
      if (stepType === "agent_response") {
        const delta = asString(step.text_delta, "");
        if (delta) responseChunks.push(delta);
      }
      const stepUsage = readUsageObject(step.usage);
      if (stepUsage) {
        const stepIndex = asNumber(step.step_index, -1);
        if (stepIndex >= 0) stepUsageByIndex.set(stepIndex, stepUsage);
        else unindexedStepUsage.push(stepUsage);
      }
      continue;
    }

    if (event === "result") {
      const res = parseObject(parsed.result);
      resultJson = res;
      const resConvId = asString(res.conversation_id, "");
      if (resConvId) sessionId = resConvId;
      const status = asString(res.status, "").toUpperCase();
      const resp = asString(res.response, "");
      if (resp) finalResponse = resp;
      const err = asString(res.error, "");
      if (err) errorMessage = err;
      if (status === "ERROR" || status === "FAILED" || Boolean(err)) {
        isError = true;
      }
      const resUsage = readUsageObject(res.usage);
      if (resUsage) resultUsage = resUsage;
    }
  }

  const summedSteps: ParsedAntigravityUsage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };
  for (const item of [...stepUsageByIndex.values(), ...unindexedStepUsage]) {
    summedSteps.inputTokens += item.inputTokens;
    summedSteps.cachedInputTokens += item.cachedInputTokens;
    summedSteps.outputTokens += item.outputTokens;
  }
  const usage = resultUsage ?? summedSteps;
  const summary = (finalResponse || responseChunks.join("")).trim();
  return {
    sessionId,
    model,
    summary,
    usage,
    errorMessage,
    isError,
    resultJson,
  };
}

export function extractAntigravityRuntimeEvents(line: string): AntigravityRuntimeEvent[] {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith("{")) return [];
  const parsed = parseJson(trimmed);
  if (!parsed) return [];
  const event = asString(parsed.event, "");
  if (event === "init") {
    const init = parseObject(parsed.init);
    return [
      {
        eventType: "adapter.init",
        message: `Antigravity session initialized (${asString(init.model, "default")})`,
        payload: { model: asString(init.model, ""), conversationId: asString(parsed.conversation_id, "") },
      },
    ];
  }
  if (event === "step_update") {
    const step = parseObject(parsed.step_update);
    const stepType = asString(step.step_type, "");
    const state = asString(step.state, "");
    if (stepType === "tool_call" || stepType === "tool_use") {
      const toolName = asString(step.tool_name, "") || asString(step.name, "tool");
      return [
        {
          eventType: "tool.call",
          message: toolName,
          payload: { toolName, state },
        },
      ];
    }
    if (stepType === "agent_response") {
      const delta = asString(step.text_delta, "");
      if (delta.trim()) {
        return [
          {
            eventType: "assistant.message",
            message: delta.trim().slice(0, 200),
          },
        ];
      }
    }
  }
  return [];
}

export function isAntigravityUnknownSessionError(stdout: string, stderr: string): boolean {
  const haystack = `${stdout}\n${stderr}`.toLowerCase();
  return (
    haystack.includes("conversation not found") ||
    haystack.includes("unknown conversation") ||
    haystack.includes("session not found") ||
    haystack.includes("invalid conversation id")
  );
}
