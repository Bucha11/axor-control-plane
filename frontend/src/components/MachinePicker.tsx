// Where a job runs: one of your laptops, and — for a job that works in one —
// one of the repositories it reported. A laptop that is on and runs the job's
// kind is offered; one asleep or off, or with an axor-wrap too old for the
// kind, is shown with what that means (the one command that updates it); with
// none, the setup block.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type Machine } from "../api";
import { isGuestToken, useApp } from "../store";
import { C, MONO } from "../theme";
import SetupOnLaptop from "./SetupOnLaptop";
import { LaptopElsewhere } from "./PairPhone";
import { useNarrow } from "../useNarrow";

/** Whether a job of this kind may go to the machine now. */
function workerState(m: Machine, kind: string): "ready" | "offline" | "old" {
  if (!m.online) return "offline";
  // a worker from before it said what it runs runs skill evals
  if (kind === "skill_eval" && !m.jobs) return "ready";
  return m.jobs?.includes(kind) ? "ready" : "old";
}

/** none: the job takes no repository; optional: the worker's own when none is picked */
export type RepoNeed = "none" | "optional" | "required";

/** Your laptops, the one picked (the first ready, until another is) and its repository. */
export function useMachinePick(kind: string, repoNeed: RepoNeed = "none") {
  const [picked, setPicked] = useState("");
  const [pickedRepo, setPickedRepo] = useState("");
  const guest = isGuestToken(useApp((s) => s.apiToken));
  const machines = useQuery({ queryKey: ["machines"], queryFn: api.machines, refetchInterval: 10_000,
                              enabled: !guest });
  // your own machines that run jobs: a bare `axor-wrap host` (no repository, no jobs) does not
  const mine = (machines.data?.machines ?? []).filter((m) => m.yours && (m.repo_label || m.jobs));
  const ready = mine.filter((m) => workerState(m, kind) === "ready");
  const machine: Machine | undefined = ready.find((m) => m.machine_id === picked) ?? ready[0];
  const repos = repoNeed === "none" ? [] : machine?.repos ?? [];
  const repo = repos.find((r) => r.path === pickedRepo) ?? repos[0];
  return { kind, guest, mine, machine, pick: setPicked, repoNeed, repos, repo, pickRepo: setPickedRepo,
           // all that is needed to queue: a machine, and its repository when the job takes one
           ready: !!machine && (repoNeed !== "required" || !!repo) };
}

const small: React.CSSProperties = { fontFamily: MONO, fontSize: 10.5, color: C.dim };
const field: React.CSSProperties = {
  background: C.panel2, border: `1px solid ${C.line}`, borderRadius: 6, color: C.text,
  fontFamily: MONO, fontSize: 11.5, padding: "5px 8px", maxWidth: "100%", minWidth: 0,
};

export function MachinePicker({ pick, testid, install = "axor-wrap[plane]" }: {
  pick: ReturnType<typeof useMachinePick>;
  testid: string;      // "tree": tree-machines, tree-machine-<id>, tree-repo, tree-no-machine, tree-setup
  install?: string;    // the package an older laptop updates to: "axor-wrap[plane,eval]"
}) {
  const { kind, guest, mine, machine, repoNeed, repos, repo } = pick;
  const upgrade = `uv tool install --upgrade '${install}'`;
  if (guest || mine.length === 0) {
    return (
      <div data-testid={`${testid}-no-machine`}>
        <LaptopElsewhere testId={`${testid}-elsewhere`} />
        <div style={{ ...small, marginBottom: 6, lineHeight: 1.6 }}>no laptop of yours is connected yet</div>
        <SetupOnLaptop for="coding" testId={`${testid}-setup`} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1" data-testid={`${testid}-machines`}>
      {mine.map((m) => {
        const state = workerState(m, kind);
        const on = state === "ready" && m.machine_id === machine?.machine_id;
        return (
          <button key={m.machine_id} data-testid={`${testid}-machine-${m.machine_id}`} disabled={state !== "ready"}
            aria-pressed={on} onClick={() => pick.pick(m.machine_id)}
            style={{ textAlign: "left", background: on ? "rgba(127,168,204,0.08)" : "none",
              border: `1px solid ${on ? C.steel : C.line}`, borderRadius: 6, padding: "6px 10px",
              cursor: state === "ready" ? "pointer" : "default", fontFamily: MONO, fontSize: 11,
              color: state === "ready" ? C.text : C.dim, overflowWrap: "anywhere" }}>
            {state === "ready" ? "● " : "○ "}{m.host || m.machine_id}
            {!m.repos?.length && m.repo_label ? ` · ${m.repo_label}` : ""}
            {state === "offline" && <span> — the laptop is asleep or off</span>}
            {state === "old" && <span> — update axor-wrap: <span style={{ color: C.mut }}>{upgrade}</span></span>}
          </button>
        );
      })}
      {machine && repoNeed !== "none" && (repos.length > 0 ? (
        <label className="flex items-center gap-2 flex-wrap" style={{ ...small, marginTop: 6 }}>
          in
          <select data-testid={`${testid}-repo`} aria-label="repository" value={repo?.path ?? ""} style={field}
            onChange={(e) => pick.pickRepo(e.target.value)}>
            {repos.map((r) => <option key={r.path} value={r.path}>{r.label || r.path}</option>)}
          </select>
        </label>
      ) : repoNeed === "required" && (
        <div data-testid={`${testid}-no-repo`} style={{ ...small, marginTop: 6, lineHeight: 1.6 }}>
          {machine.host || "this laptop"} has reported no repository yet
        </div>
      ))}
    </div>
  );
}

/** The same choice in one line — "<what> on <laptop> · <repository>" — shown
 * only where there is a choice: more than one laptop ready, or repository.
 * A laptop of yours that cannot take the job is said, with why. */
export function MachineLine({ pick, testid, what, children, always = false, install = "axor-wrap[plane]" }: {
  pick: ReturnType<typeof useMachinePick>;
  testid: string;
  what: string;
  children?: React.ReactNode;     // more choices on the same line (an agent)
  always?: boolean;               // said with no choice too: where a job will run
  install?: string;               // the package an older laptop updates to
}) {
  const { kind, mine, machine, repos, repo } = pick;
  const narrow = useNarrow();
  const ready = mine.filter((m) => workerState(m, kind) === "ready");
  if (!machine) {
    return (
      <div data-testid={`${testid}-not-ready`} className="flex flex-col gap-1" style={{ ...small, lineHeight: 1.6 }}>
        {mine.map((m) => (
          <div key={m.machine_id} style={{ overflowWrap: "anywhere" }}>
            {m.host || m.machine_id} — {workerState(m, kind) === "offline" ? "the laptop is asleep or off"
              : narrow ? "update axor-wrap there"
              : <>update axor-wrap there: <span style={{ color: C.mut }}>uv tool install --upgrade '{install}'</span></>}
          </div>
        ))}
      </div>
    );
  }
  if (ready.length < 2 && repos.length < 2 && !children && !always) return null;
  return (
    <div data-testid={`${testid}-where`} className="flex items-center gap-2 flex-wrap" style={small}>
      {what} on{" "}
      {ready.length > 1 ? (
        <select data-testid={`${testid}-machine`} aria-label="laptop" value={machine.machine_id} style={field}
          onChange={(e) => pick.pick(e.target.value)}>
          {ready.map((m) => <option key={m.machine_id} value={m.machine_id}>{m.host || m.machine_id}</option>)}
        </select>
      ) : <span style={{ color: C.mut }}>{machine.host || machine.machine_id}</span>}{" "}
      {repos.length > 1 ? (
        <>· <select data-testid={`${testid}-repo`} aria-label="repository" value={repo?.path ?? ""} style={field}
          onChange={(e) => pick.pickRepo(e.target.value)}>
          {repos.map((r) => <option key={r.path} value={r.path}>{r.label || r.path}</option>)}
        </select></>
      ) : repo && <span style={{ color: C.mut }}>· {repo.label || repo.path}</span>}{" "}
      {children}
    </div>
  );
}
