// The computers a swarm works on: one's own, whose agent leads, and those of
// colleagues it may give pieces to. A colleague's is added here with a yes on
// each of the two: the console carries what they say to each other, each shows
// its owner in its own words what the yes does, and signs with its own keys
// (axor-wrap's neighbours). The pieces go sealed through the console: no VPN,
// no open port.
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Machine, type NeighbourAsk, type SignHow } from "../api";
import { errorWords } from "../refusal";
import { C, btnPrimary, btnSecondary } from "../theme";
import { Group, RUNS, input } from "../tabs/SwarmBuild";
import { Pill, rowLine } from "./Look";
import { SignOnLaptop } from "./SignOnLaptop";

/** The swarm a request about a computer is signed under (axor-wrap neighbours.ASKS). */
const ASKS = "@neighbour";
const POLL = 4000;
const row = (i: number): React.CSSProperties => ({ padding: "10px 14px", borderTop: i ? rowLine : "none" });
const small = btnSecondary({ padding: "6px 12px", minHeight: 36, fontSize: 14 });
const mut: React.CSSProperties = { display: "block", fontSize: 13, color: C.mut, lineHeight: 1.45 };
const runsWords = (runs: string[]) => runs.map((r) => RUNS.find(([x]) => x === r)?.[1] ?? r).join(" and ");

function useAsks() {
  return useQuery({ queryKey: ["neighbour-asks"], queryFn: api.neighbourAsks, refetchInterval: POLL, retry: false });
}

/** ``here``: whose agent leads. ``ticked``: the ones it may give pieces to; null: nothing chosen. */
export function Computers({ repo, here, ticked, onTick }: { repo: string; here: Machine | undefined; ticked: string[] | null; onTick: (names: string[] | null) => void }) {
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const asks = (useAsks().data?.asks ?? []).filter((a) => a.asker_machine === here?.machine_id
    && (a.state === "ending" || a.side === "from" && a.repo === repo.toLowerCase()));
  const at = here?.repos?.find((r) => r.label.toLowerCase() === repo.toLowerCase());
  const near = at?.neighbours ?? [], names = near.map((n) => n.name).join(" ");
  const again = () => { void qc.invalidateQueries({ queryKey: ["neighbour-asks"] }); void qc.invalidateQueries({ queryKey: ["machines"] }); };
  // while one is on its way it comes with a heartbeat of this computer
  const waits = asks.length > 0;
  useEffect(() => {
    if (!waits) return;
    const t = setInterval(() => void qc.invalidateQueries({ queryKey: ["machines"] }), POLL);
    return () => clearInterval(t);
  }, [waits, qc]);
  // a computer that is there is asked unless unticked; one that came just now too
  const [seen, setSeen] = useState("");
  useEffect(() => {
    if (names === seen) return;
    const had = seen.split(" ");
    setSeen(names);
    onTick(near.length ? near.filter((n) => (had.includes(n.name) || !seen) && ticked ? ticked.includes(n.name) : n.online !== false).map((n) => n.name) : null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [names, seen]);
  const end = useMutation({ mutationFn: (name: string) => api.endNeighbour(here!.machine_id, name), onSuccess: again });
  const back = useMutation({ mutationFn: (id: string) => api.closeNeighbourAsk(id), onSuccess: again });
  const failed = end.error ?? back.error;
  const pending = asks.filter((a) => a.state !== "joined" || !near.some((n) => n.name === a.name));
  return (
    <Group title="Computers" note={!here ? "Pick the repository first: its computer leads, and a colleague's can take pieces." : near.length
      ? "An agent goes to the first ticked computer with room. A colleague's works on its owner's limits and sends its piece back through the repository." : undefined}>
      <div style={row(0)}><span style={{ fontSize: 15 }}>{here?.host || "Your computer"}</span><span style={mut}>yours, the lead runs here</span></div>
      {near.map((n) => (
        <div key={n.name} data-testid={`computer-${n.name}`} style={{ ...row(1), display: "flex", gap: 12, alignItems: "center" }}>
          <label style={{ display: "flex", gap: 12, alignItems: "center", flex: 1, minWidth: 0, cursor: "pointer" }}>
            <input type="checkbox" checked={!!ticked?.includes(n.name)} style={{ width: 18, height: 18, accentColor: C.steel }}
              onChange={(e) => onTick(e.target.checked ? [...(ticked ?? []), n.name] : (ticked ?? []).filter((x) => x !== n.name))} />
            <span style={{ fontSize: 15, minWidth: 0, overflowWrap: "anywhere" }}>{n.name}
              <span style={mut}>up to {n.agents} agents{n.runs.length ? ` · ${runsWords(n.runs)}` : ""}</span></span></label>
          {n.online !== null && <Pill tone={n.online ? "green" : "gray"}>{n.online ? "connected" : "not connected"}</Pill>}
          <button style={small} aria-label={`Remove ${n.name}`} disabled={end.isPending || asks.some((a) => a.state === "ending" && a.name === n.name)} onClick={() => end.mutate(n.name)}>Remove</button>
        </div>))}
      {pending.map((a) => (
        <div key={a.id} data-testid={`computer-ask-${a.id}`} style={row(1)}>
          <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
            <span style={{ flex: 1, minWidth: 0, fontSize: 15, overflowWrap: "anywhere" }}>{a.state === "ending" ? a.name : a.host}
              <span style={mut}>{WAITS[a.state](a)}</span></span>
            {a.state !== "joined" && <button style={small} disabled={back.isPending} onClick={() => back.mutate(a.id)}>{a.state === "ending" ? "Keep it" : "Take back"}</button>}</div>
          {(a.state === "offered" || a.state === "ending") && <SignOnLaptop key={a.state} swarm={ASKS} request={a.id} machine={a.asker_machine} onDone={again} />}
        </div>))}
      {(at?.pieces_for ?? []).map((who) => (
        <div key={who} style={{ ...row(1), display: "flex", gap: 12, alignItems: "center" }}>
          <span style={{ flex: 1, minWidth: 0, fontSize: 14, overflowWrap: "anywhere" }}>{here!.host} does pieces of this repository for {who}</span>
          <button style={small} aria-label={`Stop for ${who}`} disabled={end.isPending || asks.some((a) => a.state === "ending" && a.name === who)} onClick={() => end.mutate(who)}>Stop</button></div>))}
      <div style={row(1)}>
        {adding && here ? <Add here={here} repo={repo} not={asks.map((a) => a.machine_id)} onDone={() => { setAdding(false); again(); }} />
          : <button data-testid="computer-add" style={btnSecondary()} disabled={!here || !repo} onClick={() => setAdding(true)}>Add a colleague's computer</button>}
        {failed && <p role="alert" style={{ color: C.red, fontSize: 14, margin: "8px 0 0" }}>{errorWords((failed as Error).message)}</p>}
      </div>
    </Group>
  );
}

const WAITS: Record<NeighbourAsk["state"], (a: NeighbourAsk) => string> = {
  asked: (a) => `waits for a yes of ${a.who}: it is in their Inbox`,
  offered: (a) => `${a.who} said yes. Now yours, on ${a.asker_host}:`,
  answered: (a) => `${a.host} finishes it by itself, in a minute`,
  again: (a) => `${a.who} is asked once more: ${a.why}`,
  joined: () => "added, it appears here in a minute",
  ending: (a) => `it ends once ${a.asker_host} signs it:`,
};

function Add({ here, repo, not, onDone }: { here: Machine; repo: string; not: string[]; onDone: () => void }) {
  const all = (useQuery({ queryKey: ["machines"], queryFn: api.machines }).data?.machines ?? [])
    .filter((m) => m.machine_id !== here.machine_id && !m.team && !not.includes(m.machine_id));
  const can = (m: Machine) => m.online && !!m.capabilities?.includes("neighbours");
  const ask = useMutation({ mutationFn: (machine_id: string) => api.askNeighbour({ machine_id, asker_machine: here.machine_id, repo }), onSuccess: onDone });
  if (!here.capabilities?.includes("neighbours")) return <p style={{ ...mut, margin: 0 }}>Update axor-wrap on {here.host} first: it is from before this.</p>;
  return (
    <div data-testid="computer-pick">
      <p style={{ margin: "0 0 4px", fontSize: 15, fontWeight: 600 }}>Whose computer?</p>
      {all.map((m) => (
        <div key={m.machine_id} style={{ display: "flex", gap: 12, alignItems: "center", padding: "8px 0" }}>
          <span style={{ flex: 1, minWidth: 0, fontSize: 15, overflowWrap: "anywhere" }}>{m.host}
            <span style={mut}>{m.yours ? "yours too" : m.who || "a colleague's"}{!m.online ? " · not connected now" : can(m) ? "" : " · its axor-wrap is to be updated first"}</span></span>
          {can(m) && <button data-testid={`computer-ask-for-${m.machine_id}`} aria-label={`Ask for ${m.host}`} style={btnPrimary({ padding: "6px 14px", minHeight: 36, fontSize: 14 })} disabled={ask.isPending} onClick={() => ask.mutate(m.machine_id)}>Ask</button>}
        </div>))}
      <p style={{ ...mut, margin: "6px 0 10px" }}>{all.length ? "They say yes on their computer, then you on yours. "
        : "No other computer is in this workspace yet. "}A colleague's appears here once they are in this workspace and <code>axor-wrap daemon</code> runs on it, with a clone of the repository.</p>
      <button style={small} onClick={onDone}>Cancel</button>
      {ask.isError && <p role="alert" style={{ color: C.red, fontSize: 14, margin: "8px 0 0" }}>{errorWords((ask.error as Error).message)}</p>}
    </div>
  );
}

/** A request that waits for this person's yes, in their Inbox: a colleague
 *  asks for their computer, or said yes to theirs. */
export function NeighbourCard({ a, style }: { a: NeighbourAsk; style: React.CSSProperties }) {
  const qc = useQueryClient();
  const mine = useQuery({ queryKey: ["machines"], queryFn: api.machines }).data?.machines.find((m) => m.machine_id === a.machine_id);
  const has = RUNS.map(([r]) => r).filter((r) => mine?.agents.includes(r));
  const [agents, setAgents] = useState(4);
  const [picked, setPicked] = useState<string[] | null>(null);
  const runtimes = picked ?? has;
  const done = () => { void qc.invalidateQueries({ queryKey: ["inbox"] }); void qc.invalidateQueries({ queryKey: ["neighbour-asks"] }); };
  const no = useMutation({ mutationFn: () => api.closeNeighbourAsk(a.id), onSuccess: done });
  const asked = a.state === "asked", how: SignHow | undefined = asked ? { agents, runtimes } : undefined;
  return (
    <div data-testid={`inbox-neighbour-${a.id}`} style={style}>
      <p style={{ margin: 0, fontSize: 16, fontWeight: 600, overflowWrap: "anywhere" }}>{a.side === "from" ? `${a.who} said yes` : `${a.who} asks for ${a.host}`}</p>
      <p style={{ margin: "4px 0 0", fontSize: 14, color: C.mut, lineHeight: 1.5, overflowWrap: "anywhere" }}>{a.side === "from"
        ? `${a.host} does pieces of ${a.repo} for your swarms once ${a.asker_host} signs it.`
        : asked ? `To do pieces of ${a.repo} for their swarms: your agents, on your accounts, in the clone that is there. You can end it at any time.`
          : `One more yes is needed there: ${a.why}`}</p>
      {asked && <div style={{ display: "flex", gap: "8px 18px", flexWrap: "wrap", alignItems: "center", marginTop: 12, fontSize: 15 }}>
        <label>Agents at once <select aria-label="agents at once" style={{ ...input, width: "auto", marginLeft: 6 }} value={agents} onChange={(e) => setAgents(Number(e.target.value))}>
          {[2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64].map((n) => <option key={n}>{n}</option>)}</select></label>
        {has.length > 1 && RUNS.filter(([r]) => has.includes(r)).map(([r, title]) => (
          <label key={r} style={{ display: "flex", gap: 8, alignItems: "center", minHeight: 44 }}><input type="checkbox" checked={runtimes.includes(r)} style={{ width: 18, height: 18, accentColor: C.steel }}
            onChange={(e) => { const next = has.filter((x) => x === r ? e.target.checked : runtimes.includes(x)); if (next.length) setPicked(next); }} />{title}</label>))}
      </div>}
      <SignOnLaptop key={JSON.stringify(how)} swarm={ASKS} request={a.id} machine={a.side === "from" ? a.asker_machine : a.machine_id} how={how} onDone={done} />
      <button style={{ ...small, marginTop: 10 }} disabled={no.isPending} onClick={() => no.mutate()}>{a.side === "from" ? "Take back" : "No"}</button>
      {no.isError && <p role="alert" style={{ color: C.red, fontSize: 14, margin: "8px 0 0" }}>{errorWords((no.error as Error).message)}</p>}
    </div>
  );
}
