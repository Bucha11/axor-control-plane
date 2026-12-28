// Your own tools on your computers (docs/outside-tools-v0.1.md §12.1): Orca,
// bb, T3 Code, Paseo, Vibe Kanban, Symphony, Gas Town, Claude Squad, Gnomish, Legion
// and named command engines, as each computer's heartbeat
// says them (routers/tools_api) — the version, whether it was tested, how much
// of Axor holds there, when that was last checked, what is connected. A tool
// not connected has "Add" (a tool_connect job its computer runs; Remove is
// tool_disconnect), as in Settings, and the command that connects it in a
// terminal as a small line. "Check again" is a tool_check job.
// #/tools, beside Sessions, Swarms, Factory and Pair.
import { useQuery } from "@tanstack/react-query";
import { api, type ToolRow, type ToolsView } from "../api";
import { errorWords } from "../refusal";
import { C, SANS } from "../theme";
import { Pill, SectionHead, rowLine, rowsCard } from "../components/Look";
import { since } from "../components/LeadTree";
import { ToolButtons } from "../components/ToolConnect";
import { PARTS, levelRank, levelTone, levelWords, toolWords } from "../toolWords";

export function Tools() {
  const q = useQuery({ queryKey: ["tools"], queryFn: api.tools, refetchInterval: 10_000 });
  const machines = q.data?.machines ?? [];
  return (
    <div data-testid="tools" style={{ maxWidth: 860, margin: "0 auto", fontFamily: SANS, color: C.text }}>
      <h1 style={{ margin: 0, fontSize: 24, fontWeight: 700, letterSpacing: "-0.02em" }}>Tools</h1>
      <p style={{ margin: "4px 0 0", fontSize: 14, color: C.mut, lineHeight: 1.5 }}>Orca, bb, T3 Code, Paseo and others on your computers, and how much of Axor holds in each.</p>
      {q.isError && <p style={{ color: C.red, fontSize: 14 }}>{errorWords((q.error as Error).message)}</p>}
      {q.isSuccess && !machines.length && <p data-testid="tools-none" style={{ fontSize: 15, color: C.mut, marginTop: 18 }}>
        No computer has said its tools yet. Update axor-wrap there and run <code>axor-wrap tools list</code>.</p>}
      {machines.map((m) => <Machine key={m.machine_id} m={m} known={q.data!.known} />)}
    </div>
  );
}

function Machine({ m, known }: { m: ToolsView["machines"][number]; known: string[] }) {
  const missing = known.filter((k) => !m.tools.some((t) => t.name === k));
  return (
    <section data-testid={`tools-machine-${m.machine_id}`}>
      <SectionHead style={{ marginTop: 22 }} right={m.online ? "online" : `offline · ${since(Date.parse(m.last_seen) / 1000)}`}
        rightColor={m.online ? C.green : undefined}>{m.host}</SectionHead>
      {m.tools.length > 0 && <div className="rows-card" style={rowsCard}>
        {m.tools.map((t, n) => <Tool key={t.name} t={t} first={!n} machine={m} />)}</div>}
      {missing.length > 0 && <p data-testid={`tools-missing-${m.machine_id}`} style={{ fontSize: 13, color: C.mut, margin: "8px 4px 0" }}>
        Not found here: {missing.map(toolWords).join(", ")}</p>}
    </section>
  );
}

function Tool({ t, first, machine }: { t: ToolRow; first: boolean; machine: ToolsView["machines"][number] }) {
  const last = t.last_check;
  const running = !!last && (last.state === "queued" || last.state === "running");
  const asks = t.wanted.filter((w) => levelRank(t.level) < levelRank(w.level));
  const id = `${machine.machine_id}-${t.name}`;
  return (
    <div data-testid={`tool-${id}`} style={{ borderTop: first ? "none" : rowLine, padding: "13px 16px" }}>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <span style={{ flex: 1, minWidth: 0, fontSize: 15, fontWeight: 600 }}>{toolWords(t.name)}
          <span data-testid={`tool-version-${id}`} style={{ fontWeight: 400, fontSize: 13, color: t.tested ? C.mut : C.amber }}>
            {" "}{t.version || (t.kind === "command" ? "command" : "")}{t.tested || t.kind === "command" ? "" : " · not tested"}</span></span>
        <Pill tone={levelTone(t.level)} testId={`tool-level-${id}`}>{levelWords(t.level)}</Pill>
      </div>
      <div style={{ fontSize: 13, color: C.mut, marginTop: 4, lineHeight: 1.5, overflowWrap: "anywhere" }}>
        <span data-testid={`tool-checked-${id}`}>{t.checked_ts ? `checked ${since(t.checked_ts)} ago` : "never checked"}</span>
        {" · "}<span data-testid={`tool-connected-${id}`}>{t.connected.length ? `connected: ${t.connected.map((c) => PARTS[c] ?? c).join(", ")}` : "not connected"}</span>
        {t.note && <span style={{ display: "block", color: C.amber }}>{t.note}</span>}
        {asks.length > 0 && <span data-testid={`tool-low-${id}`} style={{ display: "block", color: C.red }}>
          {asks.map((w) => `${w.repo} asks ${levelWords(w.level)}`).join("; ")}: its work there is refused.</span>}
        {last && <span data-testid={`tool-last-check-${id}`} style={{ display: "block" }}>
          {running ? "Checking…" : last.state === "done" && last.level ? `Last check: ${levelWords(last.level)}` : last.state === "lost" ? "The check was lost."
            : last.state === "cancelled" ? "The check was cancelled." : `The check failed${last.why ? `: ${last.why}` : "."}`}</span>}
      </div>
      <ToolButtons t={t} machine={machine} />
    </div>
  );
}
