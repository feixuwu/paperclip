export const type = "antigravity_local";
export const label = "Antigravity CLI (local)";

export const DEFAULT_ANTIGRAVITY_LOCAL_MODEL = "gemini-4-neon-high";
export const DEFAULT_ANTIGRAVITY_LOCAL_TIMEOUT_SEC = 900;

export const models = [
  { id: "gemini-4-neon-high", label: "Gemini Neon (High)" },
  { id: "gemini-4-neon-xhigh", label: "Gemini Neon (XHigh)" },
  { id: "gemini-4-neon-medium", label: "Gemini Neon (Medium)" },
  { id: "gemini-4-neon-low", label: "Gemini Neon (Low)" },
  { id: "gemini-4-carbon-high", label: "Gemini Carbon (High)" },
  { id: "gemini-4-carbon-medium", label: "Gemini Carbon (Medium)" },
  { id: "gemini-4-carbon-low", label: "Gemini Carbon (Low)" },
  { id: "gemini-helium-high", label: "Gemini Helium (High)" },
  { id: "gemini-helium-medium", label: "Gemini Helium (Medium)" },
  { id: "gemini-4-hydrogen-high", label: "Gemini Hydrogen (High)" },
  { id: "gemini-4-hydrogen-medium", label: "Gemini Hydrogen (Medium)" },
  { id: "gemini-pro-orchestrator-neon", label: "Orchestrator (Neon)" },
  { id: "gemini-pro-orchestrator", label: "Orchestrator (Carbon)" },
  { id: "claude-opus-5-5-high", label: "Claude Opus 5.5 (High)" },
  { id: "claude-sonnet-5-5-high", label: "Claude Sonnet 5.5 (High)" },
];

export const agentConfigurationDoc = `# antigravity_local agent configuration

Adapter: antigravity_local

Use when:
- You want Paperclip to run Google Antigravity CLI (agy) locally on Windows, macOS, or Linux
- The agent benefits from Antigravity's built-in web search, research, multimodal, and Gemini 4 / Claude model catalog
- You want persistent conversation resume across heartbeats via \`--resume\`

Don't use when:
- Antigravity CLI (\`agy\`) is not installed or signed in on the host machine
- You only need a bare one-shot shell script (use \`process\`)

Core fields:
- cwd (string, optional): default absolute working directory fallback for the agent process
- instructionsFilePath (string, optional): absolute path to a markdown instructions file (e.g. AGENTS.md) prepended to the run prompt
- promptTemplate (string, optional): run prompt template
- model (string, optional): Antigravity model ID (from \`agy models\`). Defaults to \`gemini-4-neon-high\`
- effort (string, optional): reasoning effort (\`none\` | \`low\` | \`medium\` | \`high\` | \`xhigh\` | \`max\`)
- dangerouslySkipPermissions (boolean, optional): auto-approve tool permissions in unattended headless runs (defaults to true)
- command (string, optional): defaults to \`agy\` (auto-falls back to \`%LOCALAPPDATA%\\agy\\bin\\agy.exe\` on Windows or \`~/.local/bin/agy\` on macOS/Linux)
- extraArgs (string[], optional): additional CLI arguments
- env (object, optional): KEY=VALUE environment variables

Operational fields:
- timeoutSec (number, optional): run timeout in seconds (defaults to 900; 0 = unlimited)
- graceSec (number, optional): SIGTERM grace period in seconds
`;
