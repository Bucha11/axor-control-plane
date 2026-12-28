// What a new swarm starts with (#/govern/swarm/settings): for every repository,
// or for one of them, which then has its check and its computers too. They are
// kept on the plane for this person, so the phone and the computer show the
// same. Nothing here is signed: a start is, on the computer that runs it.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { lanes as L } from "@axor/client";
import { api, type SwarmDefaults } from "../api";
import { Choices, useChoices } from "../components/Choices";
import { errorWords } from "../refusal";
import { C, btnPrimary, btnSecondary } from "../theme";
import { Check, Field, NO_WORK, Page, input } from "./SwarmBuild";

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** Yours: by repository, in small letters; "" is for every one of them. */
export function useSwarmSettings() {
  return useQuery({ queryKey: ["swarm-settings"], queryFn: () => api.swarmSettings().then((r) => r.settings), retry: false });
}

export function SwarmSettings() {
  const kept = useSwarmSettings();
  const machines = useQuery({ queryKey: ["machines"], queryFn: api.machines });
  const [repo, setRepo] = useState("");
  const labels = (machines.data?.machines ?? []).filter((m) => m.yours).flatMap((m) => m.repos ?? []).map((r) => r.label).filter((l) => REPO.test(l));
  const all = [...new Map([...Object.keys(kept.data ?? {}).filter(Boolean), ...labels].map((l) => [l.toLowerCase(), l])).values()].sort();
  return (
    <Page title="Swarm settings" words="What each new swarm starts with. New swarm shows them, and you can change them there for that one. A swarm at work keeps its own: open it and press Settings.">
      {kept.isLoading || machines.isLoading ? <p style={{ color: C.mut }}>Loading…</p>
        : kept.error ? <p role="alert" style={{ color: C.red }}>{errorWords((kept.error as Error).message)}</p>
        : kept.data && <><Field label="For">
            <select data-testid="swarm-settings-repo" style={input} value={repo} onChange={(e) => setRepo(e.target.value)}>
              <option value="">Every repository</option>
              {all.map((l) => <option key={l} value={l}>{l}{kept.data[l.toLowerCase()] ? " · settings of its own" : ""}</option>)}</select></Field>
          <Form key={repo} repo={repo} kept={kept.data} /></>}
    </Page>
  );
}

function Form({ repo, kept }: { repo: string; kept: Record<string, SwarmDefaults> }) {
  const qc = useQueryClient();
  const mine = (useQuery({ queryKey: ["machines"], queryFn: api.machines }).data?.machines ?? []).filter((m) => m.yours);
  const here = repo ? mine.find((m) => m.repos?.some((r) => r.label.toLowerCase() === repo.toLowerCase())) : undefined;
  const own = repo ? kept[repo.toLowerCase()] : kept[""];
  const k = useChoices((own ?? kept[""])?.spec, !!own && !!repo, here, repo);
  const [check, setCheck] = useState(own?.check ?? "");
  const [said, setSaid] = useState<[boolean, string] | null>(null);
  // the next line says what is kept, so it stands only until something is changed again
  const send = (spec: SwarmDefaults["spec"] | null, words: string) => {
    setSaid(null);
    api.swarmSettingsPut(repo, spec, spec ? check.trim() : "").then(() => {
      setSaid([true, words]);
      if (!spec) { k.setChoice(null); k.setNear(null); setCheck(""); }
      return qc.invalidateQueries({ queryKey: ["swarm-settings"] });
    }).catch((e: Error) => setSaid([false, errorWords(e.message)]));
  };
  const path = here?.repos?.find((r) => r.label.toLowerCase() === repo.toLowerCase())?.path ?? "";
  return (
    <div data-testid="swarm-settings" onChange={() => setSaid(null)}>
      {repo && <p data-testid="swarm-settings-whose" style={{ margin: "8px 0 0", fontSize: 14, color: C.mut }}>
        {own ? "It has settings of its own." : "It starts with those for every repository. Save here, and it has its own."}</p>}
      {repo && <Check testId="swarm-settings-check" work={{ ...NO_WORK, repo, checkout: path, check }} onChange={setCheck} />}
      <Choices k={k} at={repo ? repo : null} />
      <div style={{ marginTop: 24 }}>
        {k.problem && <p data-testid="swarm-settings-problem" style={{ fontSize: 14, color: C.amber, margin: "0 0 10px" }}>{k.problem}</p>}
        {said && <p data-testid="swarm-settings-said" role="status" style={{ fontSize: 14, color: said[0] ? C.green : C.red, margin: "0 0 10px" }}>{said[1]}</p>}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button data-testid="swarm-settings-save" className="kit-page-action" style={btnPrimary()} disabled={!!k.problem || !k.lanes}
            onClick={() => send(L.specOf(k.lanes!), "Saved. The next swarm starts with this.")}>Save</button>
          {own && <button data-testid="swarm-settings-drop" style={btnSecondary()}
            onClick={() => send(null, repo ? "Its own are gone: it starts with those for every repository." : "Back to the usual.")}>
            {repo ? "Use those for every repository" : "Back to the usual"}</button>}</div>
      </div>
    </div>
  );
}
