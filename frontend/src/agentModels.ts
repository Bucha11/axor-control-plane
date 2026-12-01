// The coding agents a job on a laptop runs, and the models offered for each —
// the tree builder's and the skill eval's one list. "" is the agent's own
// default; any other name is typed after "other…", and checked as the plane
// checks it (machines_api._MODEL).
export type CodingAgent = "claude-code" | "codex";

export const AGENT_LABEL: Record<CodingAgent, string> = { "claude-code": "Claude Code", codex: "Codex" };

export const MODELS: Record<CodingAgent, string[]> = {
  "claude-code": ["", "claude-opus-5-5", "claude-sonnet-5-5", "claude-fable-5-2", "claude-haiku-5-5"],
  codex: ["", "luna"],
};

export const OTHER_MODEL = "other…";   // not a model name: those are plain

export const MODEL = /^[A-Za-z0-9._:/-]{1,64}$/;
