// A tool's class in the workspace's tool policy (GET/PUT /v1/policy). Moved
// from frontend/src/store.ts, which re-exports it.

export type ToolKlass = "READ" | "WRITE" | "EXPORT" | "EXEC";
export interface ToolClass {
  klass: ToolKlass;
  outside: boolean;            // brings in outside text (web, email, documents)
  // which fields of its answer are that outside text (`text`, `messages[].body`);
  // unset / empty = the whole answer
  outsideFields?: string[];
  url?: string;                // where it lives, for the proxy
  source?: string;             // where the scanner found it (file:line)
  args_schema?: Record<string, unknown>;
  driving?: string[];          // the arguments that decide where it acts
  // per driving argument, the values that are always fine (any other is refused)
  trusted?: Record<string, string[]>;
  // how bad it is if it goes wrong; unset = as the kernel judges it
  consequence?: Consequence;
}
export type Consequence = "BENIGN" | "REVERSIBLE" | "CONSEQUENTIAL" | "CATASTROPHIC";
