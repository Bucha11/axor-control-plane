// Add, Remove and Check again for one of the person's own tools on one of
// their computers (docs/outside-tools-v0.1.md §6, §8.3, §10, §11.3): machine
// jobs tool_connect, tool_disconnect and tool_check, which that computer runs
// (axor-wrap tools connect|disconnect|check). Its steps show as it goes, one
// short line each, then the level it left. Orca may ask to trust the axor
// plugin first: "Trust it" is Add again with the fingerprint it showed.
// Shared by Settings → Machines → Your tools and the Tools tab; the terminal
// command stays as a small fallback line.
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import { api, type MachineJob, type ToolChange, type ToolConnectSpec, type ToolRow, type ToolsView } from "../api";
import { errorWords } from "../refusal";
import { C, MONO, btnPrimary, btnSecondary } from "../theme";
import { levelWords, toolWords } from "../toolWords";
import { LEGION_WORDS } from "../tabs/FactorySettings";

export type ToolMachine = ToolsView["machines"][number];
type Runtime = "claude-code" | "codex";
const RUNTIME: Record<Runtime, string> = { "claude-code": "Claude Code", codex: "Codex" };
const small = { padding: "6px 12px", minHeight: 36, fontSize: 14 };
const IMAGE = /^[a-z0-9][a-z0-9._/:@-]{0,199}$/;
const BOTH: Runtime[] = ["claude-code", "codex"];
/** The tools whose agents are your own Claude Code and Codex: Add says which to guard (Symphony runs Codex only). */
const GUARDED: Record<string, Runtime[]> = { orca: BOTH, bb: BOTH, t3code: BOTH, paseo: BOTH, vibekanban: BOTH,
  symphony: ["codex"], gastown: BOTH, claudesquad: BOTH };
/** The tools that do not run on Windows. */
const NOT_ON_WINDOWS = ["symphony"];
const KNOWN = ["orca", "bb", "t3code", "paseo", "vibekanban", "symphony", "gastown", "claudesquad", "gnomish", "legion"];
const live = (s?: string) => s === "queued" || s === "running";

const NOT_DONE = " — not done";
/** Steps as axor-wrap reports them while it works: its notes, one a step. */
const noteSteps = (notes?: string[]): ToolChange["steps"] => (notes ?? []).map((n) => n.endsWith(NOT_DONE)
  ? { what: n.slice(0, -NOT_DONE.length).trim(), done: false } : { what: n.trim(), done: true }).filter((s) => s.what);

/** A job as the row shows it: what /v1/tools keeps of it, or the job polled now. */
function changeOf(j: MachineJob): ToolChange {
  const result = (j.progress.result ?? {}) as { level?: ToolChange["level"]; steps?: ToolChange["steps"]; ask?: ToolChange["ask"]; why?: string };
  return { job_id: j.job_id, kind: j.kind as ToolChange["kind"], state: j.state, ts: j.updated_ts, level: result.level ?? null,
    steps: result.steps?.length ? result.steps : j.progress.steps?.length ? j.progress.steps : noteSteps(j.progress.notes), ...(j.state === "done" && result.ask ? { ask: result.ask } : {}),
    ...(j.state === "running" && j.progress.current ? { current: j.progress.current } : {}),
    why: result.why ?? j.error ?? "" };
}

/** A small copy button beside a command. */
export function CopyButton({ text, testId }: { text: string; testId?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button type="button" aria-label="copy" data-testid={testId} onClick={() => {
      void navigator.clipboard?.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500);
    }} style={{ background: "none", border: "none", color: copied ? C.green : C.dim, cursor: "pointer", padding: 4, verticalAlign: "middle" }}>
      {copied ? <Check size={13} /> : <Copy size={13} />}</button>
  );
}

export function ToolButtons({ t, machine }: { t: ToolRow; machine: ToolMachine }) {
  const qc = useQueryClient();
  const id = `${machine.machine_id}-${t.name}`;
  const windows = NOT_ON_WINDOWS.includes(t.name) && (machine.platform ?? "").startsWith("win");
  const known = KNOWN.includes(t.name) && t.kind === "tool" && !windows;
  const guards = t.name in GUARDED;
  const found = (machine.agents ?? []).filter((a): a is Runtime => (GUARDED[t.name] ?? BOTH).includes(a as Runtime));
  const [runtimes, setRuntimes] = useState<Runtime[]>(found);
  const [image, setImage] = useState("");
  const [write, setWrite] = useState(false);
  const [read, setRead] = useState(false);
  const [error, setError] = useState("");
  const [job, setJob] = useState<string | null>(null);
  const done = () => void qc.invalidateQueries({ queryKey: ["tools"] });
  const polled = useQuery({
    queryKey: ["tool-job", job], queryFn: () => api.machineJob(job!), enabled: !!job,
    refetchInterval: (q) => live(q.state.data?.state) || !q.state.data ? 1500 : false,
  });
  const fromView = t.last_change ?? null;
  const change: ToolChange | null = polled.data && (!fromView || fromView.job_id === polled.data.job_id || live(polled.data.state))
    ? changeOf(polled.data) : fromView;
  // it ended: the page reads the tools again (the next heartbeat says what is connected now)
  const ended = !!polled.data && !live(polled.data.state);
  useEffect(() => { if (ended) done(); }, [ended, job]);
  const busy = !!change && live(change.state);
  const queue = (fn: () => Promise<MachineJob>) => { setError(""); return fn().then((j) => { setJob(j.job_id); done(); }); };
  const add = useMutation({
    mutationFn: (approve?: string) => {
      const spec: ToolConnectSpec = { tool: t.name as ToolConnectSpec["tool"] };
      if (guards) spec.runtimes = runtimes;
      if (t.name === "gnomish") { if (image.trim()) spec.image = image.trim(); spec.write = write; }
      if (t.name === "orca" && approve) spec.approve = approve;
      if (t.name === "legion") spec.read_words = true;
      return queue(() => api.queueToolConnect(machine.machine_id, spec));
    },
    onError: (e: Error) => setError(errorWords(e.message)),
  });
  const remove = useMutation({
    mutationFn: () => queue(() => api.queueToolDisconnect(machine.machine_id, { tool: t.name as ToolConnectSpec["tool"] })),
    onError: (e: Error) => setError(errorWords(e.message)),
  });
  const check = useMutation({
    mutationFn: () => api.queueToolCheck(machine.machine_id, { tool: t.name }),
    onMutate: () => setError(""),
    onSuccess: done,
    onError: (e: Error) => setError(errorWords(e.message)),
  });
  const checking = !!t.last_check && live(t.last_check.state);
  const connected = t.connected.length > 0;
  const can = known && !!machine.connects && machine.online && !busy;
  const badImage = !!image.trim() && !IMAGE.test(image.trim());
  const ready = t.name === "legion" ? read : t.name === "gnomish" ? !badImage : true;
  const ask = change?.state === "done" ? change.ask : undefined;
  const tick = (label: string, on: boolean, set: (v: boolean) => void, testId: string) => (
    <label style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 14, cursor: "pointer", marginRight: 14 }}>
      <input type="checkbox" data-testid={testId} checked={on} onChange={(e) => set(e.target.checked)} style={{ width: 16, height: 16, accentColor: C.steel }} />{label}</label>);

  return (
    <div data-testid={`tool-buttons-${id}`} style={{ marginTop: 10 }}>
      {windows && <div data-testid={`tool-windows-${id}`} style={{ marginBottom: 8, fontSize: 14, color: C.mut }}>{toolWords(t.name)} does not run on Windows.</div>}
      {/* what Add takes: the agents to guard, the image, Legion's words */}
      {known && !connected && machine.connects && !busy && !ask && <div style={{ marginBottom: 8, fontSize: 14 }}>
        {guards && (found.length
          ? <div>Guard in: {found.map((r) => <span key={r}>{tick(RUNTIME[r], runtimes.includes(r),
              (on) => setRuntimes(found.filter((x) => x === r ? on : runtimes.includes(x))), `tool-runtime-${id}-${r}`)}</span>)}</div>
          : <div style={{ color: C.mut }}>{t.name === "symphony" ? "No Codex here to guard." : "No Claude Code or Codex here to guard."}</div>)}
        {t.name === "gnomish" && <div style={{ display: "grid", gap: 6 }}>
          <input aria-label="Gnomish image" data-testid={`tool-image-${id}`} autoCapitalize="none" autoCorrect="off" spellCheck={false}
            value={image} onChange={(e) => setImage(e.target.value)} placeholder="image: the project's"
            style={{ fontFamily: MONO, fontSize: 14, padding: "6px 10px", border: `1px solid ${badImage ? C.red : C.line}`, borderRadius: 8, background: C.panel, color: C.text, maxWidth: 360 }} />
          {tick("Change the Gnomish project file", write, setWrite, `tool-write-${id}`)}</div>}
        {t.name === "legion" && <div>
          <p data-testid={`tool-legion-words-${id}`} style={{ margin: "0 0 4px", color: C.amber, lineHeight: 1.5, fontSize: 13 }}>{LEGION_WORDS}</p>
          {tick("I read this", read, setRead, `tool-read-${id}`)}</div>}
      </div>}

      {ask && <div data-testid={`tool-ask-${id}`} style={{ border: `1px solid ${C.amber}`, borderRadius: 10, padding: "10px 12px", marginBottom: 8 }}>
        <div style={{ fontSize: 14, fontWeight: 600 }}>Orca asks to trust the {ask.plugin} plugin</div>
        <code data-testid={`tool-fingerprint-${id}`} style={{ display: "block", fontFamily: MONO, fontSize: 12, color: C.mut, overflowWrap: "anywhere", margin: "4px 0 8px" }}>{ask.fingerprint}</code>
        <button data-testid={`tool-trust-${id}`} style={btnPrimary(small)} disabled={add.isPending || !machine.online}
          onClick={() => add.mutate(ask.fingerprint)}>Trust it</button></div>}

      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        {known && machine.connects && !connected && !ask &&
          <button data-testid={`tool-add-${id}`} style={btnPrimary(small)} disabled={!can || !ready || add.isPending}
            onClick={() => add.mutate(undefined)}>{busy && change?.kind === "tool_connect" ? "Adding…" : "Add"}</button>}
        {known && machine.connects && connected &&
          <button data-testid={`tool-remove-${id}`} style={btnSecondary(small)} disabled={!can || remove.isPending}
            onClick={() => remove.mutate()}>{busy && change?.kind === "tool_disconnect" ? "Removing…" : "Remove"}</button>}
        {machine.checks
          ? <button data-testid={`tool-check-${id}`} style={btnSecondary(small)} disabled={checking || check.isPending || !machine.online}
              onClick={() => check.mutate()}>{checking ? "Checking…" : "Check again"}</button>
          : <span style={{ fontSize: 13, color: C.mut }}>Update axor-wrap there to check it from here.</span>}
        {known && !machine.connects && !machine.team && machine.checks && <span style={{ fontSize: 13, color: C.mut }}>Update axor-wrap there to add it from here.</span>}
        {error && <span data-testid={`tool-error-${id}`} style={{ fontSize: 13, color: C.red }}>{error}</span>}
      </div>

      {change && <Progress change={change} host={machine.host} testId={`tool-steps-${id}`} />}

      {!connected && t.connect && <div style={{ fontSize: 12, color: C.dim, marginTop: 8 }}>
        or in a terminal there: <code data-testid={`tool-connect-${id}`} style={{ fontFamily: MONO }}>{t.connect}</code>
        <CopyButton text={t.connect} /></div>}
    </div>
  );
}

/** One short line a step, then the level it left, or why it stopped. */
function Progress({ change, host, testId }: { change: ToolChange; host: string; testId: string }) {
  const verb = change.kind === "tool_connect" ? "Adding" : "Removing";
  return (
    <div data-testid={testId} style={{ fontSize: 13, color: C.mut, marginTop: 8, lineHeight: 1.6 }}>
      {change.steps.map((s, i) => <div key={i} style={{ color: s.done ? C.text : C.mut }}>{s.done ? "✓" : "·"} {s.what}</div>)}
      {change.state === "queued" && <div>Waiting for {host}…</div>}
      {change.state === "running" && (change.current
        ? <div data-testid={`${testId}-current`}>… {change.current}</div> : !change.steps.length && <div>{verb}…</div>)}
      {change.state === "done" && change.level && !change.ask && <div data-testid={`${testId}-level`} style={{ color: C.text }}>Now: {levelWords(change.level)}</div>}
      {change.state === "done" && change.why && <div data-testid={`${testId}-why`} style={{ color: C.amber }}>{change.why}</div>}
      {change.state === "failed" && <div style={{ color: C.red }}>It failed{change.why ? `: ${change.why}` : "."}</div>}
      {change.state === "lost" && <div style={{ color: C.red }}>{host} stopped answering.</div>}
      {change.state === "cancelled" && <div>Cancelled.</div>}
    </div>
  );
}
