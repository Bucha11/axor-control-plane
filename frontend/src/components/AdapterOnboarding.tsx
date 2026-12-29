// The production way in that governs: wrap the agent in code. Pick the
// framework, let the scanner (the Config Builder's engine, axor-wrap on the
// backend) find the agent's tools and guess what each does, correct it, then a
// key and a snippet built from exactly those tools — and wait for the agent to
// report in. The tool classes are what lets a call be refused: a value from a
// tool that brings in outside text, driving a tool that sends something out, is
// denied. Without them the wrap only pauses and stops.
import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Check, Download, Upload } from "lucide-react";
import { api, type WrapTool } from "../api";
import { navigate } from "../router";
import { isGuestToken, useApp } from "../store";
import { untrustedFields } from "../policyConfig";
import { C, MONO, btn, SANS } from "../theme";
import { IdentityLogin } from "../tabs/Settings";
import { useOneAtATime } from "../oneAtATime";
import { filesFromList, plainGuess } from "../tabs/ConfigBuilder";
import { AGENT_NAME_MAX, Block, wrapAnywhere } from "./GuardOnboarding";
import RoleNote from "./RoleNote";
import { useHasScope } from "../team";

export type Framework = "langchain" | "claude" | "python";
type Klass = "READ" | "WRITE" | "EXPORT" | "EXEC";

const FRAMEWORKS: { id: Framework; label: string; points: string[] }[] = [
  {
    id: "langchain", label: "LangChain",
    points: [
      "your tools are checked before every call — one fed by outside text cannot send it out",
      "pause, stop and a call budget from the plane hold every model and tool call",
      "cut a bad tool result from the agent's context, live",
    ],
  },
  {
    id: "claude", label: "Claude Agent (axor-claude)",
    points: [
      "the session runs on axor-core: its own read / write / bash / search tools are already governed",
      "pause, stop and a call budget from the plane; cut a tool result from the conversation",
    ],
  },
  {
    id: "python", label: "Plain Python",
    points: [
      "your tool functions are checked before every call — one fed by outside text cannot send it out",
      "pause and stop from the plane hold its tool calls",
      "each run posted with its answer: a claimed refund that failed shows as a caught lie",
      "cutting context needs the agent loop in axor-core — use LangChain or the Claude adapter for that",
    ],
  },
];

// what a tool does, in the words of what it touches
const CLASSES: { id: Klass; label: string }[] = [
  { id: "READ", label: "only reads" },
  { id: "WRITE", label: "changes data: files, issues, its own records" },
  { id: "EXPORT", label: "sends data out: email, chat, a webhook" },
  { id: "EXEC", label: "runs code or commands" },
];

interface Row {
  tool: WrapTool;
  klass: Klass;
  outside: boolean; // brings in outside text (web, email, documents)
  // its role is a person's (set here or in Policy before), not the scanner's guess
  set?: boolean;
}

const MANIFESTS_FILE = "axor.manifests.json";

// what can be added to the snippet, per framework — each only when chosen
export type Extra = "probe" | "reputation" | "bench";
const EXTRAS: { id: Extra; label: string; frameworks: Framework[] }[] = [
  { id: "probe", label: "a health check after each run (costs model calls)", frameworks: ["langchain", "claude", "python"] },
  { id: "reputation", label: "reputation across runs", frameworks: ["langchain", "claude"] },
  { id: "bench", label: "a test bench: a copy with no real users, whose tools the plane may break", frameworks: ["langchain", "claude", "python"] },
];

/** What to run where the agent runs (`run`), and the lines that go into its
 *  code (`code`): the fewest that work, with this plane's values in them. The
 *  manifests are read from this plane on the agent's key — the policy set
 *  above — unless a file was saved. */
export function adapterSnippet(
  framework: Framework,
  o: { origin: string; nodeId: string; key: string | null; tools: { name: string; ref: string }[];
       manifestsFile: boolean; extras?: Extra[] },
): { run: string; code: string } {
  const on = new Set(o.extras ?? []);
  const security = on.has("probe") || on.has("reputation");
  const install = framework === "claude" ? `pip install 'axor-claude[${security ? "plane,security" : "plane"}]'`
    : framework === "langchain" ? `pip install 'axor-langchain[${security ? "plane,security" : "plane"}]' axor-wrap httpx`
    : `pip install 'axor-wrap[plane]>=0.4.1'${on.has("probe") ? " axor-probe" : ""}${on.has("bench") ? " axor-eval" : ""}`;
  // an open plane (auth off) takes no key: no line for one
  const run = [install, "", `export AXOR_PLANE_URL=${o.origin}`, `export AXOR_NODE_ID=${o.nodeId}`,
    o.key !== null ? `export AXOR_INGEST_KEY=${o.key}` : null,
    on.has("bench") ? "export AXOR_TEST_BENCH=1" : null].filter((l) => l !== null).join("\n");
  const kwargs = [on.has("reputation") ? "sentinel=True" : null, on.has("probe") ? "probe=True" : null]
    .filter(Boolean).join(", ");
  if (framework === "claude") {
    return { run, code: `import axor_claude

session = axor_claude.make_session(${kwargs})   # live on this plane
await session.run(prompt)` };
  }
  const tools = o.tools.length ? o.tools : [{ name: "search_docs", ref: "search_docs" }, { name: "send_email", ref: "send_email" }];
  const dict = `{${tools.map((t) => `"${t.name}": ${t.ref}`).join(", ")}}`;
  const auth = o.key !== null ? `, headers={"authorization": "Bearer " + os.environ["AXOR_INGEST_KEY"]}` : "";
  const load = o.manifestsFile
    ? `manifests = json.load(open("${MANIFESTS_FILE}"))["manifests"]`
    : `manifests = httpx.get("${o.origin}/v1/plane/${encodeURIComponent(o.nodeId)}/policy"${auth}).raise_for_status().json()["manifests"]`;
  const need = o.manifestsFile ? ["json"] : o.key !== null ? ["os", "httpx"] : ["httpx"];
  if (framework === "langchain") {
    return { run, code: `import ${need.join(", ")}
from langchain.agents import create_agent
from langchain_core.tools import tool
from axor_langchain import AxorMiddleware
from axor_wrap.runtime import wrap_callables

${load}
checked = wrap_callables(${dict}, manifests)
agent = create_agent(model, [tool(f) for f in checked.values()], middleware=[AxorMiddleware(${kwargs})])` };
  }
  const probe = on.has("probe");
  const bench = on.has("bench");
  const runId = probe || bench;
  const imports = [...new Set([...need, "os"])].join(", ");
  const lines = [
    `import ${imports}`,
    "from axor_wrap.plane.link import PlaneLink",
    "from axor_wrap.runtime import WrappedToolset",
    bench || probe ? `from axor_wrap.observe import ${[bench ? "Experiment" : null, probe ? "HealthCheck" : null].filter(Boolean).join(", ")}` : null,
    "",
    "node = PlaneLink.from_env()   # live on this plane, in the background",
    'node.submit(lambda: node.connector.post_profile("agent", agent="axor-wrap"))',
    load,
    probe ? "health = HealthCheck(probes=2)" : null,
    "",
    "def handle(request: str) -> str:",
    runId ? '    run_id = f"{node.node_id}-{os.urandom(5).hex()}"' : null,
    bench ? "    test = node.take_experiment()   # a tool the plane asked to break on this run" : null,
    `    tools = node.connector.gate(WrappedToolset(${dict}, manifests,`,
    `                                               node_id=node.node_id, task=request${bench ? "," : "))"}`,
    bench ? '                                               experiment=Experiment(test["faults"], seed=run_id) if test else None))' : null,
    "    answer = your_agent(request, tools.callables())   # your loop, with the checked tools",
    `    node.submit(lambda: node.connector.post_ingest(tools.run_lines(answer), ${runId ? "run_id" : 'f"{node.node_id}-{os.urandom(5).hex()}"'}))`,
    probe ? "    # infer / infer_sync: your model call, messages -> {\"text\", \"tool_calls\"}; messages: the run's context" : null,
    probe ? "    body = node.deliver(lambda: health.run(infer=infer, infer_sync=infer_sync, system_text=SYSTEM, window=messages[-6:]," : null,
    probe ? "                                           fragments=[], node_id=node.node_id, run_id=run_id), timeout=300)" : null,
    probe ? "    if body:" : null,
    probe ? "        node.submit(lambda: node.connector.post_health_check(body))" : null,
    "    return answer",
  ];
  return { run, code: lines.filter((l) => l !== null).join("\n") };
}

const step = (n: number, text: string) => (
  <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, letterSpacing: "0.06em", margin: "18px 0 6px" }}>
    {n} · {text}
  </div>
);
const hint = { fontFamily: SANS, fontSize: 12, color: C.dim, lineHeight: 1.6 } as const;

export default function AdapterOnboarding() {
  const [framework, setFramework] = useState<Framework>("langchain");
  // what Policy (or an earlier scan) already found starts here: the same
  // record, nothing to scan or classify twice
  const [rows, setRows] = useState<Row[]>(() =>
    Object.entries(useApp.getState().toolPolicy)
      .filter(([, c]) => c.source && c.args_schema)
      .map(([id, c]) => ({
        tool: {
          id, source: c.source ?? "", description: "", args_schema: c.args_schema ?? { type: "object" },
          framework: "", schema_confidence: "",
          guess: { default_class: c.klass, driving_args: c.driving ?? [],
                   untrusted_fields: untrustedFields(c), confidence: "high", reason: "" },
        },
        klass: c.klass,
        outside: c.outside,
      })));
  const [scanErr, setScanErr] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [saved, setSaved] = useState(false);
  // files read and no tool in them: the code says so, not with example tools as if they were found
  const [foundNone, setFoundNone] = useState(false);
  const [nodeId, setNodeId] = useState("agent-1");
  const [key, setKey] = useState<string | null>(null);
  const [extras, setExtras] = useState<Set<Extra>>(new Set());
  const connect = useApp((s) => s.connect);
  // the shared record of the agent's tools: a choice made here shows in
  // Policy, in the proxy's onboarding and in a test run
  const policy = useApp((s) => s.toolPolicy);
  const policySave = useApp((s) => s.policySave);
  const policyNotice = useApp((s) => s.policyNotice);
  const setToolClass = useApp((s) => s.setToolClass);
  const email = useApp((s) => s.identityEmail);
  const token = useApp((s) => s.apiToken);
  const auth = useQuery({ queryKey: ["auth-status"], queryFn: api.authStatus, staleTime: 60_000 });
  const authOn = auth.data?.auth_enabled ?? null;
  const signedIn = !!email || (!!token && !isGuestToken(token));
  const nodes = useQuery({ queryKey: ["nodes"], queryFn: api.nodes, refetchInterval: 3000 });
  // the agents already on the plane when this page opened: a name among them is
  // another agent's, and "reported in" for it would be that agent reporting
  const [takenAtOpen, setTakenAtOpen] = useState<Set<string> | null>(null);
  useEffect(() => {
    if (takenAtOpen === null && nodes.data) setTakenAtOpen(new Set(nodes.data.map((n) => n.node_id)));
  }, [nodes.data, takenAtOpen]);
  const taken = takenAtOpen?.has(nodeId.trim()) ?? false;
  const live = !taken && (nodes.data ?? []).some((n) => n.node_id === nodeId.trim());

  const mint = useMutation({
    mutationFn: () => api.createKey(["ingest"], `node ${nodeId}`, nodeId),
    onSuccess: (k) => setKey(k.secret),
  });
  const mintOnce = useOneAtATime(mint);
  const download = useMutation({
    mutationFn: () => api.wrapManifests(rows.map((r) => ({
      id: r.tool.id, source: r.tool.source, description: r.tool.description,
      args_schema: r.tool.args_schema, framework: r.tool.framework,
      schema_confidence: r.tool.schema_confidence,
      effect: {
        default_class: r.klass,
        driving_args: r.tool.guess.driving_args,
        untrusted_fields: untrustedFields({ outside: r.outside, outsideFields: policy[r.tool.id]?.outsideFields }),
      },
    }))),
    onSuccess: (bundle) => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" }));
      a.download = MANIFESTS_FILE;
      a.click();
      setSaved(true);
    },
  });

  const scan = async (files: FileList | null) => {
    setScanErr(null);
    setSaved(false);
    const picked = await filesFromList(files);
    if (picked.length === 0) { setScanErr("no .py files — the scanner reads Python sources"); return; }
    setScanning(true);
    try {
      const res = await api.wrapScan(picked);
      const next = res.tools.map((t) => ({
        tool: t,
        // a tool already classified (here, in Policy, for the proxy) keeps that call
        // unsure is "changes something", not "reads": a wrong "reads" lets outside text drive it
        klass: policy[t.id]?.klass ?? (t.guess.default_class === "UNKNOWN" ? "WRITE" : t.guess.default_class),
        outside: policy[t.id]?.outside ?? t.guess.untrusted_fields.length > 0,
        set: !!policy[t.id],
      }));
      setRows(next);
      setFoundNone(res.tools.length === 0);
      // the agent's name from its file, unless one was typed that no agent has yet;
      // of several files none is the agent's name (a package's are __init__, cli, tools…)
      const stem = picked.length === 1 ? picked[0].path.split("/").pop()?.replace(/\.py$/, "")
        .replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() : "";
      if (stem && stem !== "main" && stem !== "agent" && (nodeId === "agent-1" || takenAtOpen?.has(nodeId.trim()))) {
        setNodeId(stem);
        setKey(null);
      }
      for (const r of next) {
        setToolClass(r.tool.id, { klass: r.klass, outside: r.outside, source: r.tool.source,
                                  args_schema: r.tool.args_schema, driving: r.tool.guess.driving_args });
      }
      if (res.tools.length === 0) setScanErr("no tools found in those files — the scanner finds LangChain @tool / Tool(...), FastMCP @mcp.tool(), {name, description, input_schema} tool lists (also made by a helper function), and a plain-Python dict of your tool functions (TOOLS = {name: function}). Tools your agent calls over HTTP by URL are not in code it can see: add each one by hand");
    } catch (e) {
      const msg = (e as Error).message;
      setScanErr(msg.startsWith("501")
        ? "the scanner is not installed on this plane — use the command line below instead"
        : msg);
    } finally {
      setScanning(false);
    }
  };
  const patch = (i: number, p: Partial<Row>) => {
    const next = rows.map((r, j) => (j === i ? { ...r, ...p, set: true } : r));
    setRows(next);
    setToolClass(next[i].tool.id, { klass: next[i].klass, outside: next[i].outside });
    setSaved(false);
  };

  const needsKey = authOn !== false;
  // an agent's key is the owner's to make (POST /v1/keys): a viewer or member
  // clicking it got a 403 (QA-482)
  const mayMint = useHasScope()("admin");
  const snippet = adapterSnippet(framework, {
    origin: window.location.origin, nodeId: nodeId || "agent-1",
    key: needsKey ? (key ?? "<create the key above>") : null,
    // a @tool is a LangChain tool object; the wrap checks the function inside it
    tools: foundNone && rows.length === 0 ? [{ name: "your_tool", ref: "your_tool_function" }]
      : rows.map((r) => ({ name: r.tool.id,
                           ref: r.tool.source.includes("langchain:@tool") ? `${r.tool.id}.func` : r.tool.id })),
    manifestsFile: saved, extras: [...extras].filter((x) => EXTRAS.find((e) => e.id === x)?.frameworks.includes(framework)),
  });
  const fw = FRAMEWORKS.find((f) => f.id === framework)!;

  return (
    <div data-testid="adapter-onboarding">
      <h1 style={{ fontSize: 22, fontWeight: 650, margin: "0 0 4px" }}>Wrap your agent</h1>
      <div style={{ fontSize: 14, color: C.mut, lineHeight: 1.6 }}>
        A few lines in your agent. Then its tool calls are checked before they run, and you can
        pause, stop and repair it live from this plane.
      </div>

      {step(1, "FRAMEWORK")}
      <div className="flex gap-2 flex-wrap" data-testid="framework-picker">
        {FRAMEWORKS.map((f) => (
          <button key={f.id} onClick={() => setFramework(f.id)}
            style={btn({ color: framework === f.id ? C.text : C.dim,
                         borderColor: framework === f.id ? C.steel : C.line, fontSize: 13, padding: "6px 12px" })}>
            {framework === f.id ? "✓ " : ""}{f.label}
          </button>
        ))}
      </div>
      <ul data-testid="framework-points" style={{ ...hint, margin: "8px 0 0", paddingLeft: 16 }}>
        {fw.points.map((p) => <li key={p}>{p}</li>)}
      </ul>

      {framework !== "claude" && (
        <>
          {step(2, "YOUR TOOLS — WHAT EACH ONE DOES")}
          <div style={{ ...hint, color: C.mut, marginBottom: 8 }}>
            Pick your agent's Python files: Axor finds its tools and guesses what each does — you
            correct it. Mark the tools that bring in outside text (web, email, documents): a value
            from them cannot drive a tool that sends something out.
          </div>
          <label style={btn({ color: C.steel, borderColor: C.steel, fontSize: 13, padding: "6px 12px", cursor: "pointer" })}>
            <Upload size={12} /> {scanning ? "reading…" : "Choose .py files"}
            <input type="file" multiple accept=".py" data-testid="adapter-files" style={{ display: "none" }}
              onChange={(e) => { const input = e.currentTarget; void scan(input.files).finally(() => { input.value = ""; }); }} />
          </label>
          {scanErr && <div style={{ ...hint, color: C.amber, marginTop: 6 }}>{scanErr}</div>}
          {rows.length > 0 && (
            <div style={{ ...hint, marginTop: 10 }} data-testid="adapter-tools-words">
              Say what each tool does. Tick <b>its answers are other people's text</b> for a tool that reads
              web pages, issues, comments or logs: once the agent has read such text, Axor is stricter with
              what it then changes, sends or runs. Each choice is saved on the plane as you make it, and your
              agent reads them from there.
            </div>
          )}
          {rows.length > 0 && (
            <div data-testid="adapter-tools" style={{ marginTop: 10, border: `1px solid ${C.line}`, borderRadius: 12 }}>
              {rows.map((r, i) => (
                <div key={r.tool.id} className="px-3 py-2" data-testid={`adapter-tool-${r.tool.id}`}
                  style={{ borderTop: i ? `1px solid ${C.line}` : "none", fontFamily: SANS, fontSize: 13 }}>
                  <div className="flex items-center gap-3 flex-wrap">
                    <span style={{ color: C.text, minWidth: 130 }}>{r.tool.id}</span>
                    <select value={r.klass} onChange={(e) => patch(i, { klass: e.target.value as Klass })}
                      aria-label={`what ${r.tool.id} does`}
                      style={{ background: C.bg, color: C.text, border: `1px solid ${C.line}`, borderRadius: 4,
                               fontFamily: SANS, fontSize: 13, padding: "3px 6px" }}>
                      {CLASSES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                    </select>
                    <label title="its answers come from outside (web, email, files): they cannot drive a send, write or run" style={{ color: C.mut, display: "flex", alignItems: "center", gap: 5, cursor: "pointer" }}>
                      <input type="checkbox" checked={r.outside} onChange={(e) => patch(i, { outside: e.target.checked })} />
                      its answers are other people's text
                    </label>
                  </div>
                  {r.tool.guess.default_class === "UNKNOWN" && !r.set
                    ? <div data-testid={`adapter-tool-unknown-${r.tool.id}`} style={{ ...hint, color: C.amber, marginTop: 2 }}>
                        not recognised from its name or description: set what it does · {r.tool.source}</div>
                    : <div style={{ ...hint, marginTop: 2 }}>{r.tool.guess.default_class === "UNKNOWN" ? "as you set it" : r.tool.guess.reason ? plainGuess(r.tool.guess.reason, r.tool.guess.confidence) : "from Policy"} · {r.tool.source}</div>}
                </div>
              ))}
              <div className="px-3 py-2" data-testid="adapter-saved" style={{ ...hint, borderTop: `1px solid ${C.line}`,
                color: policyNotice ? C.red : policySave?.state === "saved" ? C.green : C.mut }}>
                {policyNotice ? policyNotice.words
                  : policySave?.state === "saving" ? "saving on the plane…"
                  : policySave?.state === "saved" ? `saved on the plane at ${new Date(policySave.at).toLocaleTimeString()}: your agent reads these from there`
                  : "saved on the plane as you change them: your agent reads these from there"}
              </div>
              <details className="px-3 py-2" data-testid="adapter-file" style={{ borderTop: `1px solid ${C.line}` }}>
                <summary style={{ ...hint, color: C.mut, cursor: "pointer" }}>
                  nothing to download — your agent reads these from the plane. or use a file
                </summary>
                <div style={{ marginTop: 6 }}>
                  <button onClick={() => download.mutate()} disabled={download.isPending} data-testid="adapter-download"
                    style={btn({ color: C.text, borderColor: C.steel, fontSize: 13, padding: "5px 12px" })}>
                    {saved ? <Check size={12} /> : <Download size={12} />} {saved ? `saved ${MANIFESTS_FILE}` : `Save ${MANIFESTS_FILE}`}
                  </button>
                  <span style={{ ...hint, marginLeft: 10 }}>put it next to your agent</span>
                  {download.isError && <div style={{ ...hint, color: C.red }}>{(download.error as Error).message}</div>}
                </div>
              </details>
            </div>
          )}
          <div style={{ ...hint, marginTop: 8 }}>
            or on your machine: <span style={{ color: C.mut }}>axor-wrap manifest ./your_agent -o .axor</span> — same
            scan, its guesses uncorrected. Change what a tool may do later under Policy.
          </div>
        </>
      )}

      {step(framework === "claude" ? 2 : 3, "CONNECT IT TO THIS WORKSPACE")}
      {needsKey && authOn && !signedIn ? (
        <div data-testid="adapter-signin" style={{ border: `1px solid ${C.line}`, borderRadius: 12, padding: 14 }}>
          <div style={{ ...hint, color: C.mut, fontSize: 13, marginBottom: 10 }}>
            Your agent reports into your workspace, so this step needs an account — free, a minute.
            Then its key is one click, right here.
          </div>
          <IdentityLogin initialMode="signup" />
        </div>
      ) : (
        <div className="flex items-center gap-2 flex-wrap">
          <span style={{ ...hint, color: C.mut, fontSize: 13 }}>agent name</span>
          <input value={nodeId} onChange={(e) => { setNodeId(e.target.value); setKey(null); }}
            aria-label="agent name" maxLength={AGENT_NAME_MAX}
            style={{ background: C.bg, border: `1px solid ${C.line}`, borderRadius: 4, color: C.text,
                     fontFamily: SANS, fontSize: 13, padding: "4px 8px", width: 160 }} />
          {needsKey && !key && !mayMint && (
            <RoleNote need="admin" what="make an agent's key" testid="adapter-mint-role" inline />
          )}
          {needsKey && !key && mayMint && (
            <button onClick={() => mintOnce()} disabled={!nodeId.trim() || mint.isPending} data-testid="adapter-mint"
              style={btn({ color: C.steel, borderColor: C.steel, fontSize: 13, padding: "4px 10px" })}>
              {mint.isPending ? "…" : "create the key"}
            </button>
          )}
          {key && <span style={{ ...hint, color: C.amber }}>the key is shown once — copy it now</span>}
          {!needsKey && <span style={hint}>this plane is open — no key needed</span>}
          {mint.isError && <div style={{ ...hint, color: C.red, width: "100%" }}>{(mint.error as Error).message}</div>}
        </div>
      )}

      {step(framework === "claude" ? 3 : 4, "IN YOUR AGENT")}
      <div style={{ ...hint, marginBottom: 4 }}>where it runs:</div>
      <Block id="adapter-run" text={snippet.run} />
      <div style={{ ...hint, margin: "10px 0 4px" }}>
        in its code{framework !== "claude" && !saved
          ? " — its tools' rules come from this plane (what you set above, or later in Policy), read when it starts"
          : ""}:
      </div>
      <Block id="adapter-snippet" text={snippet.code} />
      <div className="flex gap-3 flex-wrap" data-testid="adapter-extras" style={{ ...hint, marginTop: 8 }}>
        <span>add:</span>
        {EXTRAS.filter((e) => e.frameworks.includes(framework)).map((e) => (
          <label key={e.id} style={{ color: C.mut, display: "flex", alignItems: "center", gap: 5, cursor: "pointer" }}>
            <input type="checkbox" data-testid={`adapter-extra-${e.id}`} checked={extras.has(e.id)}
              onChange={(ev) => {
                const next = new Set(extras);
                if (ev.target.checked) next.add(e.id); else next.delete(e.id);
                setExtras(next);
              }} />
            {e.label}
          </label>
        ))}
      </div>

      {step(framework === "claude" ? 4 : 5, "RUN IT")}
      <div data-testid="adapter-live" className="p-3" style={{ background: C.panel, borderRadius: 12, fontFamily: SANS, fontSize: 13,
        border: `1px solid ${live ? C.green : C.line}`, ...wrapAnywhere }}>
        {live
          ? <span style={{ color: C.green }}>● {nodeId} reported in — it is on the plane</span>
          : taken
          ? <span data-testid="adapter-name-taken" style={{ color: C.amber }}>
              {nodeId} is already on this plane — if this is that agent, its new manifests take effect on restart;
              a different agent needs its own name, or their runs mix
            </span>
          : <span style={{ color: C.mut }}>waiting for <span style={{ color: C.text }}>{nodeId || "agent-1"}</span> to report in — run your agent…</span>}
      </div>
      <div className="flex gap-3 mt-4 items-center">
        {live ? (
          <button onClick={() => { connect("adapter", []); navigate(`govern/${encodeURIComponent(nodeId)}`); }}
            data-testid="adapter-done"
            style={btn({ color: C.text, borderColor: C.green, fontSize: 14, padding: "7px 16px" })}>
            See it in Agents →
          </button>
        ) : (
          <button onClick={() => navigate("govern")}
            style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS, fontSize: 13, color: C.dim }}>
            skip — I'll run it later →
          </button>
        )}
      </div>
    </div>
  );
}
