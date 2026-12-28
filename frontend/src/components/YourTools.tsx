// Settings → Machines → Your tools (docs/outside-tools-v0.1.md §6, §10, §11):
// on each computer of yours, Orca, bb, T3 Code, Paseo, Vibe Kanban, Symphony, Gas Town,
// Claude Squad, Gnomish and Legion, found or not, how
// much of Axor holds in each, and Add / Remove / Check again — no terminal.
// "Other tool": a named command engine, added to a repository's factory
// settings and signed there as the rest of them; and, for a tool that speaks
// MCP or ACP, the two lines to paste into it.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type FactorySettings, type KnownTool } from "../api";
import { errorWords } from "../refusal";
import { C, MONO, SANS, btnPrimary, btnSecondary } from "../theme";
import { Pill, rowLine, rowsCard } from "./Look";
import { SignOnLaptop } from "./SignOnLaptop";
import { CopyButton, ToolButtons, type ToolMachine } from "./ToolConnect";
import { DEFAULTS, ENGINE_NAME, askToSign } from "../tabs/FactorySettings";
import { PARTS, levelTone, levelWords, toolWords } from "../toolWords";

const KNOWN: KnownTool[] = ["orca", "bb", "t3code", "paseo", "vibekanban", "symphony", "gastown", "claudesquad", "gnomish", "legion"];
const field: React.CSSProperties = { fontFamily: MONO, fontSize: 14, padding: "8px 10px", border: `1px solid ${C.line}`,
  borderRadius: 8, background: C.panel, color: C.text, minWidth: 0, width: "100%", boxSizing: "border-box" };

export function YourTools() {
  const q = useQuery({ queryKey: ["tools"], queryFn: api.tools, refetchInterval: 10_000 });
  const mine = (q.data?.machines ?? []).filter((m) => !m.team);
  return (
    <div data-testid="your-tools" style={{ fontFamily: SANS, color: C.text }}>
      {q.isError && <p style={{ color: C.red, fontSize: 14, margin: 0 }}>{errorWords((q.error as Error).message)}</p>}
      {q.isSuccess && !mine.length && <p data-testid="your-tools-none" style={{ fontSize: 14, color: C.mut, margin: 0 }}>
        No computer has said its tools yet. Update axor-wrap there.</p>}
      {mine.map((m) => <Computer key={m.machine_id} m={m} />)}
      <OtherTool />
    </div>
  );
}

function Computer({ m }: { m: ToolMachine }) {
  return (
    <div data-testid={`your-tools-${m.machine_id}`} style={{ marginBottom: 14 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "baseline", margin: "0 2px 6px" }}>
        <span style={{ fontSize: 15, fontWeight: 600 }}>{m.host}</span>
        <span style={{ fontSize: 12, color: m.online ? C.green : C.dim }}>{m.online ? "online" : "offline"}</span></div>
      <div style={rowsCard}>
        {KNOWN.map((name, n) => {
          const t = m.tools.find((x) => x.name === name);
          const id = `${m.machine_id}-${name}`;
          const top = { borderTop: n ? rowLine : "none", padding: "11px 14px" };
          if (!t) return (
            <div key={name} data-testid={`settings-tool-${id}`} style={{ ...top, fontSize: 14, color: C.mut }}>
              <span style={{ fontWeight: 600, color: C.text }}>{toolWords(name)}</span> · not on this computer</div>);
          return (
            <div key={name} data-testid={`settings-tool-${id}`} style={top}>
              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <span style={{ flex: 1, minWidth: 0, fontSize: 15, fontWeight: 600 }}>{toolWords(name)}
                  <span data-testid={`settings-tool-version-${id}`} style={{ fontWeight: 400, fontSize: 13, color: t.tested ? C.mut : C.amber }}>
                    {" "}{t.version}{t.tested ? "" : " · not tested"}</span></span>
                <Pill tone={levelTone(t.level)} testId={`settings-tool-level-${id}`}>{levelWords(t.level)}</Pill>
              </div>
              <div data-testid={`settings-tool-connected-${id}`} style={{ fontSize: 13, color: C.mut, marginTop: 2 }}>
                {t.connected.length ? `connected: ${t.connected.map((c) => PARTS[c] ?? c).join(", ")}` : "not connected"}</div>
              <ToolButtons t={t} machine={m} />
            </div>);
        })}
      </div>
    </div>
  );
}

/** A tool of another make: a command engine in a repository's factory, or the lines its MCP or ACP settings take. */
function OtherTool() {
  const machines = useQuery({ queryKey: ["machines"], queryFn: api.machines, refetchInterval: 15_000 });
  const repos = (machines.data?.machines ?? []).filter((m) => m.yours).flatMap((m) => (m.repos ?? [])
    .flatMap((r) => r.factory ? [{ path: r.path, factory: r.factory }] : []));
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [path, setPath] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<{ id: string; swarm: string; repo: string } | null>(null);
  const repo = repos.find((r) => r.path === path) ?? (repos.length === 1 ? repos[0] : undefined);
  const engines = repo?.factory.settings.engines ?? {};
  const missing = !name ? "name it" : !ENGINE_NAME.test(name) || KNOWN.includes(name as KnownTool) ? "a name: a-z, 0-9, - and _"
    : !command.trim() ? "say its command" : !repo ? "pick a repository" : null;
  const add = () => {
    if (!repo || missing) return;
    const settings = { ...DEFAULTS, ...repo.factory.settings,
      engines: { ...engines, [name]: { on: true, command: command.trim() } } } as FactorySettings;
    setBusy(true); setError("");
    askToSign({ repo: repo.factory.repo, checkout: repo.path, check: repo.factory.check }, settings)
      .then((r) => { setSent({ ...r, repo: repo.factory.repo }); setName(""); setCommand(""); },
        (e: Error) => setError(errorWords(e.message)))
      .finally(() => setBusy(false));
  };
  return (
    <div data-testid="other-tool" style={{ borderTop: rowLine, paddingTop: 12, marginTop: 4 }}>
      <div style={{ fontSize: 15, fontWeight: 600 }}>Other tool</div>
      <div style={{ fontSize: 13, color: C.mut, margin: "2px 0 8px" }}>A command a lead may give a piece to.</div>
      {sent ? <div data-testid="other-tool-sent">
        <p style={{ margin: "0 0 8px", fontSize: 14 }}>Sign it for {sent.repo}:</p>
        <SignOnLaptop key={sent.id} swarm={sent.swarm} request={sent.id} />
        <button style={btnSecondary({ marginTop: 10, padding: "6px 12px", minHeight: 36, fontSize: 14 })} onClick={() => setSent(null)}>Done</button>
      </div> : !repos.length ? <p data-testid="other-tool-no-factory" style={{ fontSize: 13, color: C.mut, margin: 0 }}>Turn on a factory for a repository first.</p> : <>
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 2fr)", gap: 8 }}>
          <input aria-label="name" data-testid="other-tool-name" autoCapitalize="none" autoCorrect="off" spellCheck={false} style={field}
            value={name} placeholder="name" onChange={(e) => setName(e.target.value.trim().toLowerCase())} />
          <input aria-label="command" data-testid="other-tool-command" autoCapitalize="none" autoCorrect="off" spellCheck={false} style={field}
            value={command} placeholder="./my-agent --task $AXOR_TASK" onChange={(e) => setCommand(e.target.value)} />
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8, flexWrap: "wrap" }}>
          {repos.length > 1 && <select aria-label="repository" data-testid="other-tool-repo" style={{ ...field, width: "auto", fontFamily: SANS }}
            value={repo?.path ?? ""} onChange={(e) => setPath(e.target.value)}>
            <option value="">repository…</option>
            {repos.map((r) => <option key={r.path} value={r.path}>{r.factory.repo}</option>)}</select>}
          {repos.length === 1 && <span style={{ fontSize: 13, color: C.mut }}>{repos[0].factory.repo}</span>}
          <button data-testid="other-tool-add" style={btnPrimary({ padding: "6px 14px", minHeight: 36, fontSize: 14 })} disabled={!!missing || busy} onClick={add}>
            {name && engines[name] ? "Replace" : "Add"}</button>
          {missing && (name || command) && <span style={{ fontSize: 13, color: C.amber }}>{missing}</span>}
          {error && <span style={{ fontSize: 13, color: C.red }}>{error}</span>}
        </div></>}
      <div data-testid="other-tool-paste" style={{ marginTop: 14 }}>
        <div style={{ fontSize: 13, color: C.mut, marginBottom: 4 }}>Speaks MCP or ACP? Paste into it:</div>
        {([["mcp", "MCP", "axor-wrap work mcp"], ["acp", "ACP", "axor-wrap work acp"]] as const).map(([k, words, line]) => (
          <div key={k} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13 }}>
            <span style={{ width: 34, color: C.dim }}>{words}</span>
            <code data-testid={`other-tool-${k}`} style={{ fontFamily: MONO }}>{line}</code>
            <CopyButton text={line} testId={`other-tool-copy-${k}`} /></div>))}
      </div>
    </div>
  );
}
