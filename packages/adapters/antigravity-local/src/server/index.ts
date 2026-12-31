import type { AdapterSessionCodec } from "@paperclipai/adapter-utils";

function readNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export const sessionCodec: AdapterSessionCodec = {
  deserialize(raw: unknown) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
    const rec = raw as Record<string, unknown>;
    const sessionId = readNonEmptyString(rec.sessionId) ?? readNonEmptyString(rec.conversationId);
    if (!sessionId) return null;
    const cwd = readNonEmptyString(rec.cwd);
    const taskId = readNonEmptyString(rec.taskId);
    return { sessionId, ...(cwd ? { cwd } : {}), ...(taskId ? { taskId } : {}) };
  },
  serialize(params: Record<string, unknown> | null) {
    if (!params) return null;
    const sessionId = readNonEmptyString(params.sessionId) ?? readNonEmptyString(params.conversationId);
    if (!sessionId) return null;
    const cwd = readNonEmptyString(params.cwd);
    const taskId = readNonEmptyString(params.taskId);
    return { sessionId, ...(cwd ? { cwd } : {}), ...(taskId ? { taskId } : {}) };
  },
  getDisplayId(params: Record<string, unknown> | null) {
    if (!params) return null;
    return readNonEmptyString(params.sessionId) ?? readNonEmptyString(params.conversationId);
  },
};

export { execute, resolveAntigravityCommand } from "./execute.js";
export { testEnvironment } from "./test.js";
export {
  parseAntigravityJsonl,
  extractAntigravityRuntimeEvents,
  isAntigravityUnknownSessionError,
} from "./parse.js";
