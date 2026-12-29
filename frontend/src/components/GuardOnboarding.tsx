// The proxy as a gate (axor-proxy --guard): no change to the agent's code, any
// language — the proxy runs beside the agent, in front of its tools, and every
// tool call is decided before it reaches the tool. What it decides with is
// what this screen builds: the tools, what each one does, and which bring in
// outside text, and where each tool really lives — the workspace's policy,
// which the proxy reads from the plane on its key (GET /v1/plane/{node}/policy)
// and again when it changes. The two files (tools.json, axor.manifests.json)
// stay, folded, for a proxy started from files.
import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Check, Copy, Download, Plug } from "lucide-react";
import { api } from "../api";
import { navigate } from "../router";
import { isGuestToken, useApp, type ToolKlass } from "../store";
import { untrustedFields } from "../policyConfig";
import ScanTools from "./ScanTools";
import { C, MONO, btn, SANS } from "../theme";
import { IdentityLogin } from "../tabs/Settings";
import { useOneAtATime } from "../oneAtATime";
import { useWorkStarted } from "../workStarted";
import RoleNote from "./RoleNote";
import { useHasScope } from "../team";

type Klass = ToolKlass;
interface GuardTool { name: string; url: string; klass: Klass; outside: boolean }

const CLASSES: { id: Klass; label: string }[] = [
  { id: "READ", label: "only reads" },
  { id: "WRITE", label: "changes data: files, issues, its own records" },
  { id: "EXPORT", label: "sends data out: email, chat, a webhook" },
  { id: "EXEC", label: "runs code or commands" },
];

const EXAMPLE: GuardTool[] = [
  { name: "web_search", url: "https://api.search.example/v1", klass: "READ", outside: true },
  { name: "send_report", url: "https://slack.example/api/post", klass: "EXPORT", outside: false },
  { name: "run_query", url: "https://db.internal.example/query", klass: "READ", outside: false },
];


function save(name: string, data: unknown): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  a.download = name;
  a.click();
}

const step = (n: number, text: string) => (
  <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, letterSpacing: "0.06em", margin: "18px 0 6px" }}>
    {n} · {text}
  </div>
);
const hint = { fontFamily: MONO, fontSize: 12, color: C.dim, lineHeight: 1.6 } as const;
const input = {
  background: C.bg, border: `1px solid ${C.line}`, borderRadius: 4, color: C.text,
  fontFamily: SANS, fontSize: 13, padding: "5px 8px", outline: "none",
} as const;

/** Why a tool cannot be added as typed, or null when it can. A second tool
 *  under a name already listed was dropped without a word, and anything was
 *  taken for an address — the proxy forwards to http(s) only (QA-015). */
export const MAX_TOOL_NAME = 64;
export function toolDraftError(name: string, url: string, names: string[]): string | null {
  // a 5000-character name made every step a wall of text (QA-050)
  if (name.length > MAX_TOOL_NAME)
    return `a tool name is at most ${MAX_TOOL_NAME} characters (this one has ${name.length})`;
  if (names.includes(name)) return `${name} is already listed — give this tool another name`;
  let protocol = "";
  try { protocol = new URL(url).protocol; } catch { /* not a URL at all */ }
  if (protocol !== "http:" && protocol !== "https:")
    return `${url} is not an http:// or https:// address — the proxy forwards to those only`;
  return null;
}

/** A tool's address through the proxy. The name is a path segment: a space
 *  or a slash in it would print an address that goes elsewhere (QA-015). */
export const proxiedUrl = (base: string, name: string) => `${base}/t/${encodeURIComponent(name)}/`;

// A long name or address wraps inside its block: unbroken, it widened the page
// and pushed the copy button off-screen (QA-015).
export const wrapAnywhere = { minWidth: 0, overflowWrap: "anywhere" } as const;
// what the plane keeps of an agent's name (its node id column): longer was
// refused by the server in words about a "label" nobody typed (QA-483)
export const AGENT_NAME_MAX = 128;

export function Block({ text, id }: { text: string; id: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-start gap-2" style={{ background: C.bg, border: `1px solid ${C.line}`, borderRadius: 10, padding: "8px 10px" }}>
      <pre data-testid={id} style={{ margin: 0, flex: 1, fontFamily: MONO, fontSize: 13, color: C.text,
                                     whiteSpace: "pre-wrap", lineHeight: 1.6, ...wrapAnywhere }}>{text}</pre>
      <button aria-label="copy" onClick={() => { void navigator.clipboard?.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1200); }}
        style={btn({ color: C.mut, fontSize: 12, padding: "2px 6px" })}>
        {copied ? <Check size={11} /> : <Copy size={11} />}
      </button>
    </div>
  );
}

// the agent's answer to the proxy, in the language its code is in
type Lang = "python" | "js" | "curl";
const LANGS: { id: Lang; label: string }[] = [
  { id: "python", label: "Python" }, { id: "js", label: "JavaScript" }, { id: "curl", label: "curl" },
];
export function answerSnippet(lang: Lang, port: string): string {
  const url = `http://localhost:${port}/axor/answer`;
  if (lang === "js") {
    return `await fetch("${url}", {
  method: "POST",
  headers: { "Content-Type": "application/json", "X-Axor-Session": conversationId },
  body: JSON.stringify({ text: answer }),
});`;
  }
  if (lang === "curl") {
    return `curl -X POST ${url} \\
  -H "X-Axor-Session: $CONVERSATION_ID" -H "Content-Type: application/json" \\
  -d "$(jq -n --arg text "$ANSWER" '{text: $text}')"`;
  }
  return `import requests

requests.post("${url}",
              headers={"X-Axor-Session": conversation_id},
              json={"text": answer})`;
}

export default function GuardOnboarding() {
  const started = useWorkStarted();
  // the shared record of the agent's tools (store.toolPolicy): what was
  // classified here shows in Policy and in a test run, and the other way round
  const policy = useApp((s) => s.toolPolicy);
  const setToolClass = useApp((s) => s.setToolClass);
  const tools: GuardTool[] = Object.entries(policy).map(([name, c]) =>
    ({ name, url: c.url ?? "", klass: c.klass, outside: c.outside }));
  const [draft, setDraft] = useState({ name: "", url: "" });
  const [draftError, setDraftError] = useState<string | null>(null);
  // a found tool's address, refused as typed: the same http(s) rule as the add row
  const [urlError, setUrlError] = useState<{ name: string; error: string } | null>(null);
  const [savedManifests, setSavedManifests] = useState(false);
  // the files, for whoever starts the proxy from them; by default it reads the plane
  const [useFiles, setUseFiles] = useState(false);
  const [lang, setLang] = useState<Lang>(() => {
    const saved = localStorage.getItem("axor-guard-lang");
    return LANGS.find((l) => l.id === saved)?.id ?? "python";
  });
  useEffect(() => { localStorage.setItem("axor-guard-lang", lang); }, [lang]);
  // remembered: coming back here from Policy to put new rules to work must not
  // quietly start a second agent under "agent-1"
  const [nodeId, setNodeId] = useState(() => localStorage.getItem("axor-guard-node") || "agent-1");
  const [port, setPort] = useState(() => localStorage.getItem("axor-guard-port") || "8401");
  useEffect(() => { localStorage.setItem("axor-guard-node", nodeId); }, [nodeId]);
  useEffect(() => { localStorage.setItem("axor-guard-port", port); }, [port]);
  const proxyBase = `http://localhost:${/^\d+$/.test(port) ? port : "8401"}`;
  const [key, setKey] = useState<string | null>(null);
  const connect = useApp((s) => s.connect);
  const email = useApp((s) => s.identityEmail);
  const token = useApp((s) => s.apiToken);
  const auth = useQuery({ queryKey: ["auth-status"], queryFn: api.authStatus, staleTime: 60_000 });
  const authOn = auth.data?.auth_enabled ?? null;
  const signedIn = !!email || (!!token && !isGuestToken(token));
  const needsKey = authOn !== false;
  // the proxy's key is the owner's to make (POST /v1/keys) — QA-482
  const mayMint = useHasScope()("admin");
  const nodes = useQuery({ queryKey: ["nodes"], queryFn: api.nodes, refetchInterval: 3000 });
  const live = (nodes.data ?? []).some((n) => n.node_id === nodeId.trim());

  const mint = useMutation({
    mutationFn: () => api.createKey(["ingest"], `node ${nodeId}`, nodeId),
    onSuccess: (k) => setKey(k.secret),
  });
  const mintOnce = useOneAtATime(mint);
  const manifests = useMutation({
    mutationFn: () => api.wrapManifests(tools.map((t) => ({
      id: t.name, source: policy[t.name]?.source ?? t.url, description: "",
      args_schema: policy[t.name]?.args_schema ?? { type: "object" },
      // with no named driving argument every argument can drive — the safe
      // reading at an HTTP boundary; a scanned tool keeps the ones it found
      effect: { default_class: t.klass, driving_args: policy[t.name]?.driving ?? [],
                untrusted_fields: untrustedFields(policy[t.name] ?? t) },
    }))),
    onSuccess: (bundle) => { save("axor.manifests.json", bundle); setSavedManifests(true); },
  });

  const add = () => {
    const name = draft.name.trim();
    const url = draft.url.trim();
    if (!name || !url) return;
    const why = toolDraftError(name, url, tools.map((t) => t.name));
    setDraftError(why);
    if (why) return;
    setToolClass(name, { url });
    setDraft({ name: "", url: "" });
    setSavedManifests(false);
  };
  const patch = (i: number, p: Partial<GuardTool>) => {
    const { name, ...rest } = { ...tools[i], ...p };
    setToolClass(name, rest);
    setSavedManifests(false);
  };
  const setUrl = (i: number, name: string, raw: string) => {
    const url = raw.trim();
    if (!url) return;
    const error = toolDraftError(name, url, []);
    setUrlError(error ? { name, error } : null);
    if (!error) patch(i, { url });
  };

  const missingUrl = tools.filter((t) => !t.url).map((t) => t.name);

  const run = [
    "uv tool install axor-proxy        # or: pipx install axor-proxy",
    "",
    `export AXOR_PLANE_URL=${window.location.origin}`,
    needsKey ? `export AXOR_INGEST_KEY=${key ?? "<create the key above>"}` : null,
    `axor-proxy --guard${useFiles ? " --config tools.json --manifests axor.manifests.json" : ""} --node-id ${nodeId || "agent-1"}`
      + (port && port !== "8401" ? ` --port ${port}` : ""),
  ].filter((l) => l !== null).join("\n");
  // no tools yet: no addresses — the example's read as if they were already added
  const urls = tools.length
    ? tools.map((t) => `${t.name}  →  ${proxiedUrl(proxyBase, t.name)}`).join("\n")
    : "add your agent's tools in step 1 — each one's address through the proxy appears here";

  return (
    <div data-testid="guard-onboarding">
      <h1 style={{ fontSize: 22, fontWeight: 650, margin: "0 0 4px" }}>A proxy that guards your agent's tools</h1>
      <div style={{ fontSize: 14, color: C.mut, lineHeight: 1.6 }}>
        It runs beside your agent, in front of its tools. Every call is decided before it reaches the
        tool: a value from a tool that brings in outside text cannot drive one that sends something
        out, and pause / stop from this plane hold its tool calls. No change to your agent's code.
      </div>

      {step(1, "YOUR AGENT'S TOOLS — AND WHAT EACH ONE DOES")}
      <div className="flex gap-2 flex-wrap items-center" style={{ marginBottom: 8 }}>
        <ScanTools testId="guard-scan" />
        {tools.length === 0 && !started && (
          <button onClick={() => { for (const t of EXAMPLE) setToolClass(t.name, t); setSavedManifests(false); }}
            data-testid="guard-example"
            style={btn({ color: C.steel, borderColor: C.line, fontSize: 13, padding: "5px 12px" })}>
            <Plug size={12} /> Load example tools
          </button>
        )}
      </div>
      <div style={{ border: `1px solid ${C.line}`, borderRadius: 12 }} data-testid="guard-tools">
        {tools.map((t, i) => (
          <div key={t.name} className="px-3 py-2 flex items-center gap-3 flex-wrap" data-testid={`guard-tool-${t.name}`}
            style={{ borderTop: i ? `1px solid ${C.line}` : "none", fontFamily: SANS, fontSize: 13 }}>
            <span style={{ color: C.text, ...wrapAnywhere, minWidth: 110 }}>{t.name}</span>
            {t.url ? (
              <span style={{ color: C.dim, flex: 1, ...wrapAnywhere, minWidth: 160 }}>{t.url}</span>
            ) : (
              <input placeholder="where it lives: https://… ⏎" aria-label={`where ${t.name} lives`}
                onKeyDown={(e) => { if (e.key === "Enter") setUrl(i, t.name, e.currentTarget.value); }}
                onBlur={(e) => setUrl(i, t.name, e.currentTarget.value)}
                style={{ ...input, flex: 1, minWidth: 160, borderColor: C.amber }} />
            )}
            {urlError?.name === t.name && (
              <span data-testid={`guard-tool-url-error-${t.name}`}
                style={{ color: C.red, flexBasis: "100%", ...wrapAnywhere }}>{urlError.error}</span>
            )}
            <select value={t.klass} onChange={(e) => patch(i, { klass: e.target.value as Klass })}
              aria-label={`what ${t.name} does`} style={{ ...input, fontSize: 13, padding: "3px 6px" }}>
              {CLASSES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
            <label title="its answers come from outside (web, email, files): they cannot drive a send, write or run" style={{ color: C.mut, display: "flex", alignItems: "center", gap: 5, cursor: "pointer" }}>
              <input type="checkbox" checked={t.outside} onChange={(e) => patch(i, { outside: e.target.checked })} />
              its answers are other people's text
            </label>
          </div>
        ))}
        <div className="px-3 py-2 flex items-center gap-2" style={{ borderTop: tools.length ? `1px solid ${C.line}` : "none" }}>
          <input value={draft.name} onChange={(e) => { setDraft({ ...draft, name: e.target.value }); setDraftError(null); }}
            onKeyDown={(e) => e.key === "Enter" && add()} placeholder="tool name ⏎" style={{ ...input, width: 130 }} />
          <input value={draft.url} onChange={(e) => { setDraft({ ...draft, url: e.target.value }); setDraftError(null); }}
            onKeyDown={(e) => e.key === "Enter" && add()} placeholder="https://where-it-lives ⏎" style={{ ...input, flex: 1 }} />
        </div>
        {draftError && (
          <div data-testid="guard-add-error" className="px-3 pb-2" style={{ ...hint, color: C.red, ...wrapAnywhere }}>{draftError}</div>
        )}
      </div>
      <div style={{ ...hint, marginTop: 6 }}>
        an MCP server is one tool here (its URL); its own tools are named by what the agent calls.
        {missingUrl.length > 0 && (
          <span style={{ color: C.amber }}> · the scanner found the tools, not where they live: add the address
            of {missingUrl.join(", ")}.</span>
        )}
      </div>

      {step(2, "NOTHING TO DOWNLOAD — THE PROXY TAKES YOUR POLICY FROM THE PLANE")}
      <div style={hint} data-testid="guard-from-plane">
        what you set above is this workspace's policy. the proxy reads it with its key — and again when it
        changes in Policy, no restart.
        a tool's address is the one it started with; a new one waits for an operator's signature in Policy.
      </div>
      <details data-testid="guard-files" onToggle={(e) => setUseFiles(e.currentTarget.open)} style={{ marginTop: 6 }}>
        <summary style={{ ...hint, color: C.mut, cursor: "pointer" }}>or use files</summary>
        <div className="flex gap-2 flex-wrap" style={{ marginTop: 6 }}>
          <button onClick={() => save("tools.json", { tools: Object.fromEntries(tools.filter((t) => t.url).map((t) => [t.name, t.url])) })}
            disabled={tools.length === 0} data-testid="guard-save-tools"
            style={btn({ color: C.text, borderColor: C.steel, fontSize: 13, padding: "5px 12px" })}>
            <Download size={12} /> tools.json
          </button>
          <button onClick={() => manifests.mutate()} disabled={tools.length === 0 || manifests.isPending}
            data-testid="guard-save-manifests"
            style={btn({ color: C.text, borderColor: C.steel, fontSize: 13, padding: "5px 12px" })}>
            {savedManifests ? <Check size={12} /> : <Download size={12} />} axor.manifests.json
          </button>
        </div>
        <div style={{ ...hint, marginTop: 6 }}>
          put both next to the proxy. tools.json says where each tool lives; axor.manifests.json what each one
          does. after a change in Policy, download them again and restart the proxy.
        </div>
        {manifests.isError && <div style={{ ...hint, color: C.red }}>{(manifests.error as Error).message}</div>}
      </details>

      {step(3, "CONNECT IT TO THIS WORKSPACE")}
      {needsKey && authOn && !signedIn ? (
        <div style={{ border: `1px solid ${C.line}`, borderRadius: 12, padding: 14 }}>
          <div style={{ ...hint, color: C.mut, fontSize: 13, marginBottom: 10 }}>
            The proxy reports into your workspace, so this step needs an account — free, a minute.
          </div>
          <IdentityLogin initialMode="signup" />
        </div>
      ) : (
        <div className="flex items-center gap-2 flex-wrap">
          <span style={{ ...hint, color: C.mut, fontSize: 13 }}>agent name</span>
          <input value={nodeId} onChange={(e) => { setNodeId(e.target.value); setKey(null); }}
            aria-label="agent name" maxLength={AGENT_NAME_MAX} style={{ ...input, width: 160 }} />
          <span style={{ ...hint, color: C.mut, fontSize: 13 }}>port</span>
          <input value={port} onChange={(e) => setPort(e.target.value.replace(/[^\d]/g, "").slice(0, 5))}
            aria-label="proxy port" style={{ ...input, width: 64 }} />
          {needsKey && !key && !mayMint && (
            <RoleNote need="admin" what="make an agent's key" testid="guard-mint-role" inline />
          )}
          {needsKey && !key && mayMint && (
            <button onClick={() => mintOnce()} disabled={!nodeId.trim() || mint.isPending} data-testid="guard-mint"
              style={btn({ color: C.steel, borderColor: C.steel, fontSize: 13, padding: "4px 10px" })}>
              {mint.isPending ? "…" : "create the key"}
            </button>
          )}
          {key && <span style={{ ...hint, color: C.amber }}>the key is shown once — copy it now</span>}
          {!needsKey && <span style={hint}>this plane is open — no key needed</span>}
          {mint.isError && <div style={{ ...hint, color: C.red, width: "100%" }}>{(mint.error as Error).message}</div>}
        </div>
      )}

      {step(4, "RUN THE PROXY BESIDE YOUR AGENT")}
      <Block id="guard-run" text={run} />
      {!useFiles && (
        <div style={{ ...hint, marginTop: 6 }}>
          change the rules later in Policy: the running proxy takes them within seconds — a conversation under
          way keeps the rules it started with
        </div>
      )}

      {step(5, "POINT YOUR AGENT AT IT")}
      <Block id="guard-urls" text={urls} />
      <div style={{ ...hint, marginTop: 6 }}>
        send <span style={{ color: C.mut }}>X-Axor-Session: &lt;conversation id&gt;</span> with each call to keep one
        conversation's outside text out of another's. A refused call answers 403 (MCP: a JSON-RPC error);
        while paused, 503.
      </div>
      <div style={{ ...hint, marginTop: 10 }}>
        and when it has answered, one more line — the proxy sees the tool calls, not what your agent tells
        the customer; with this, an answer that says a failed or held call worked is caught, and the run closes:
      </div>
      <div className="flex gap-2" style={{ margin: "4px 0 6px" }} role="tablist">
        {LANGS.map((l) => (
          <button key={l.id} role="tab" aria-selected={lang === l.id} onClick={() => setLang(l.id)}
            data-testid={`guard-answer-${l.id}`}
            style={btn({ color: lang === l.id ? C.text : C.dim, borderColor: lang === l.id ? C.steel : C.line,
                         fontSize: 13, padding: "3px 10px" })}>
            {l.label}
          </button>
        ))}
      </div>
      <Block id="guard-answer" text={answerSnippet(lang, port || "8401")} />

      {step(6, "RUN IT")}
      <div data-testid="guard-live" className="p-3" style={{ background: C.panel, borderRadius: 12, fontFamily: SANS, fontSize: 13,
        border: `1px solid ${live ? C.green : C.line}` }}>
        {live
          ? <span style={{ color: C.green }}>● {nodeId} reported in — the proxy is guarding it</span>
          : <span style={{ color: C.mut }}>waiting for <span style={{ color: C.text }}>{nodeId || "agent-1"}</span> to report in — start the proxy…</span>}
      </div>
      {live && (
        <button onClick={() => {
          // the agent's tools stay on the connection: a chaos test on this
          // agent offers them, not the demo's web_search / mcp
          connect("adapter", tools.map((t) => ({ name: t.name, url: t.url })));
          navigate(`govern/${encodeURIComponent(nodeId)}`);
        }}
          className="mt-4" style={btn({ color: C.text, borderColor: C.green, fontSize: 14, padding: "7px 16px" })}>
          See it in Agents →
        </button>
      )}
    </div>
  );
}
