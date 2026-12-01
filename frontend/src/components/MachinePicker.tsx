// Which of your machines a job runs on: your own `axor-wrap worker`s, in their
// repositories. One on line that runs the job's kind is offered; one gone
// quiet, or too old for the kind, is shown with what to do; with none, the
// commands to start one.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type Machine } from "../api";
import { isGuestToken, useApp } from "../store";
import { C, MONO } from "../theme";
import { MachineCommand } from "./MachineCommand";

/** A machine that runs `axor-wrap worker` for this person, and whether a job of this kind may go to it now. */
function workerState(m: Machine, kind: string): "ready" | "offline" | "old" {
  if (!m.online) return "offline";
  return m.jobs?.includes(kind) ? "ready" : "old";
}

/** Your workers, and the one picked (the first ready, until another is). */
export function useMachinePick(kind: string) {
  const [picked, setPicked] = useState("");
  const guest = isGuestToken(useApp((s) => s.apiToken));
  const machines = useQuery({ queryKey: ["machines"], queryFn: api.machines, refetchInterval: 10_000,
                              enabled: !guest });
  // your own workers: an `axor-wrap host` (no repository, no jobs) is not one
  const mine = (machines.data?.machines ?? []).filter((m) => m.yours && (m.repo_label || m.jobs));
  const ready = mine.filter((m) => workerState(m, kind) === "ready");
  const machine: Machine | undefined = ready.find((m) => m.machine_id === picked) ?? ready[0];
  return { kind, guest, mine, machine, pick: setPicked };
}

const small: React.CSSProperties = { fontFamily: MONO, fontSize: 10.5, color: C.dim };

export function MachinePicker({ pick, testid, what, repo, install }: {
  pick: ReturnType<typeof useMachinePick>;
  testid: string;      // "tree": tree-machines, tree-machine-<id>, tree-no-machine, tree-worker-cmd
  what: string;        // what an older worker does not run: "trees"
  repo: string;        // which repository: "the repository the tree works in"
  install: string;     // the package to install: "axor-wrap[plane]"
}) {
  const { kind, guest, mine, machine } = pick;
  const upgrade = `uv tool install --upgrade '${install}'`;
  if (guest || mine.length === 0) {
    return (
      <div data-testid={`${testid}-no-machine`}>
        <div style={{ ...small, marginBottom: 6, lineHeight: 1.6 }}>
          no machine of yours runs jobs yet · once, in {repo} (it stays open and runs
          what you start here — only yours):
        </div>
        <MachineCommand testId={`${testid}-worker-cmd`} cmd={`${upgrade}\naxor-wrap worker`} />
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
            {state === "ready" ? "● " : "○ "}{m.repo_label || "a repository"} · {m.host}
            {state === "offline" && <span> — off line · start <span style={{ color: C.mut }}>axor-wrap worker</span> in the repository</span>}
            {state === "old" && <span> — its axor-wrap runs no {what} yet · <span style={{ color: C.mut }}>{upgrade}</span>, then start the worker again</span>}
          </button>
        );
      })}
    </div>
  );
}
