// The spec of a running swarm, changed here and signed in axor Keys.
//
// Of a swarm that an agent leads the page edits its lanes; the whole document
// is one click away as JSON, and any other swarm's spec is changed as JSON. The
// plane reads what comes as core's parse_spec does, and keeps it as a signing
// request. Nothing here is authority: `axor-wrap keys sign` shows the change in
// its own words, against the version in force it fetched itself, and signs.
//
// #/govern/swarm/live/<swarm>/edit: starts from the version in force. A new
// swarm is given its work instead (SwarmBuild).
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { lanes as L } from "@axor/client";
import { api, type AgentTemplate, type CompositionBody, type SwarmSpecBody } from "../api";
import { errorWords } from "../refusal";
import { C, MONO, btnPrimary, btnSecondary } from "../theme";
import { LanesEditor, type Draft } from "../components/Lanes";
import { Page, RAW, Sent, input } from "./SwarmBuild";

type Spec = CompositionBody | SwarmSpecBody;
const KEYS = ["pools", "peers", "egress", "lanes",
  "agents", "spawns_total", "run_tokens", "assign", "templates", "lead", "review",        // an agent leads it
  "template", "budgets", "lifetime", "variants"];                                           // it has agents of a kind each

export function SwarmEdit({ swarm }: { swarm: string }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [json, setJson] = useState<string | null>(null);
  const [signed, setSigned] = useState<Record<string, AgentTemplate> | null>(null);        // null: not read yet
  const [sent, setSent] = useState("");
  const [error, setError] = useState("");
  const repo = useQuery({ queryKey: ["program", swarm], queryFn: () => api.program(swarm), retry: false }).data?.program?.repo.toLowerCase();
  const machines = useQuery({ queryKey: ["machines"], queryFn: api.machines }).data?.machines ?? [];
  const near = [...new Set(machines.filter((m) => m.yours).flatMap((m) => m.repos ?? []).filter((r) => r.label.toLowerCase() === repo)
    .flatMap((r) => r.neighbours ?? []).map((n) => n.name))];

  useEffect(() => {
    let gone = false;          // a later read (or a second one in dev) must not undo what was typed since
    api.swarmDocuments(swarm).then((d) => {
      if (gone) return;
      const body = d.spec?.doc.body as unknown as Record<string, unknown> | undefined;
      if (!body) return setError("Nothing is signed for it yet: start it from New swarm.");
      const spec = Object.fromEntries(Object.entries(body).filter(([k]) => KEYS.includes(k)));
      if (L.isComposed(spec)) { setSigned(spec.templates); setDraft(L.draftOf(spec)); }
      else { setSigned({}); setJson(JSON.stringify(spec, null, 2)); }
    }, (e: Error) => { if (!gone) setError(errorWords(e.message)); });
    return () => { gone = true; };
  }, [swarm]);

  const heading = `Change ${swarm}`, back = { label: swarm, to: `govern/swarm/live/${encodeURIComponent(swarm)}` };
  if (!signed) return <Page title={heading} back={back}>{error ? <p style={{ color: C.red }}>{error}</p> : <p style={{ color: C.mut }}>Loading…</p>}</Page>;
  if (sent) return <Page title={heading} back={back}><Sent swarm={swarm} id={sent} words="Your computer shows what changes, in its own words. Say yes, and it signs." open="Open the swarm" to={back.to} /></Page>;

  let spec: Spec | null = null, problem: string | null = null;
  if (json !== null) {
    try { spec = JSON.parse(json) as Spec; } catch { problem = "the JSON does not parse"; }
  } else if (draft) spec = L.specOf(draft);
  let read: Draft | null = null;
  if (spec && L.isComposed(spec)) {
    try { read = L.draftOf(spec); problem = L.lanesProblem(read); } catch { problem = "the JSON is not a swarm's spec yet"; }
  }
  const send = () => {
    if (!spec || problem) return;
    setError("");
    api.swarmAsk(swarm, { kind: "spec", spec }).then((r) => setSent(r.id), (e: Error) => setError(errorWords(e.message)));
  };
  return (
    <Page title={heading} back={back} words={draft ? "It works on while you change it. Agents over a lowered number finish what they do; a pause you signed ends with the new version." : undefined}>
      <div style={{ height: 16 }} />
      {json !== null ? <textarea {...RAW} data-testid="swarm-build-json-text" aria-label="the swarm as JSON" value={json} onChange={(e) => setJson(e.target.value)}
        style={{ ...input, minHeight: 420, fontFamily: MONO, fontSize: 14 }} />
        : draft && <LanesEditor d={draft} onChange={setDraft} near={near} signed={signed} />}
      {(json === null || draft) && <button style={btnSecondary({ marginTop: 14 })} data-testid="swarm-build-json" disabled={json !== null && !read}
        onClick={() => { if (json === null) setJson(JSON.stringify(spec, null, 2)); else { setDraft(read); setJson(null); } }}>
        {json === null ? "Edit it as JSON" : "Back to the form"}</button>}
      <div style={{ marginTop: 22 }}>
        <p data-testid="swarm-build-problem" style={{ fontSize: 14, color: problem ? C.amber : C.mut, margin: "0 0 10px", lineHeight: 1.45 }}>
          {problem ?? "Your computer shows it to you once more before it signs."}</p>
        <button data-testid="swarm-build-send" className="kit-page-action" style={btnPrimary()} disabled={!!problem || !spec} onClick={send}>Ask to sign it</button></div>
      {error && <p data-testid="swarm-build-error" style={{ color: C.red, fontSize: 14 }}>{error}</p>}
    </Page>
  );
}
