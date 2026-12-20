// Team memory — what the team's coding agents verifiably learned in each
// repository, given to every agent at the start of its next session there.
//
// Learned only from what the sidecars recorded (memory.py on the plane): a
// check command that passed, a fix after one that failed, and notes people
// wrote. A command something outside wrote, or one that sends, deletes or
// holds a secret, is kept out and listed as such. Found automatically, an item
// is suggested; it turns on by itself once two developers' agents confirmed
// it, and is marked "stopped working" after failing twice.
import { useState } from "react";
import { ChevronDown, Plus, Trash2 } from "lucide-react";
import { askConfirm } from "../components/Ask";
import ReadFailed from "../components/ReadFailed";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, MemoryChange, MemoryItem, MemoryPlace, MemoryRepo } from "../api";
import { navigate, useRoute } from "../router";
import { C, MONO, btn, SANS } from "../theme";
import { HowItWorks } from "../components/MachineCommand";
import { useWorkStarted } from "../workStarted";
import { localTime } from "../time";
import { useOneAtATime } from "../oneAtATime";

const label: React.CSSProperties = {
  fontFamily: SANS, fontSize: 12, color: C.dim, letterSpacing: "0.1em", marginBottom: 8,
};
const panel: React.CSSProperties = { background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12 };
const link: React.CSSProperties = {
  background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS, fontSize: 13, color: C.steel,
};
// what the plane takes of a note (memory_api.NOTE_MAX)
const NOTE_MAX = 400;
// the example's repository ("see an example", demo.CODING_REPO): listed as one
const EXAMPLE_REPO = "r-example-acme-api";
const day = (ts: string) => localTime(ts);

const GROUPS: { status: MemoryItem["status"]; title: string; color: string; words: string }[] = [
  { status: "on", title: "ON — GIVEN TO AGENTS", color: C.green, words: "" },
  { status: "suggested", title: "SUGGESTED", color: C.amber,
    words: "Passed, not yet confirmed. Turns on by itself once a second developer's agent confirms it, or it passed in three of one developer's sessions — or turn it on now." },
  { status: "stale", title: "STOPPED WORKING", color: C.red,
    words: "Since it last passed it failed for two developers, or three times for one — no longer given. It comes back by itself if it passes again." },
  { status: "dormant", title: "NOT CONFIRMED LATELY", color: C.dim,
    words: "Nobody's agent ran it within the freshness window — not given until it passes again, or someone vouches for it." },
  { status: "replaced", title: "REPLACED", color: C.dim,
    words: "A newer command of the same kind started passing and this one hasn't passed since — the team moved on." },
  { status: "off", title: "TURNED OFF", color: C.dim, words: "" },
  { status: "kept_out", title: "KEPT OUT", color: C.dim,
    words: "Passed, but never given to an agent: something outside wrote it; it sends, deletes or holds a secret; or it makes the check pass without the code passing it — updates snapshots, swallows the failure, leaves tests out." },
];

export default function TeamMemory() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["memory"], queryFn: api.memory });
  // ?repo=: a link to one (search, context health), and what the switcher picks
  const pick = useRoute().query.repo;
  const setPick = (id: string) => navigate("memory", { repo: id });
  const [adding, setAdding] = useState(false);
  const started = useWorkStarted();
  const example = useMutation({
    mutationFn: api.seedMemory,
    onSuccess: (r) => { setPick(r.repo); void qc.invalidateQueries({ queryKey: ["memory"] }); },
  });
  // the one worked in last comes first; the example, after the team's own
  const repos = [...(q.data?.repos ?? [])].sort((a, b) =>
    Number(a.repo === EXAMPLE_REPO) - Number(b.repo === EXAMPLE_REPO) || lastOf(b).localeCompare(lastOf(a)));
  const others = q.data?.others ?? [];
  // the free plan is up to 3 developers: this is their memory; a bigger team shares it on Coding
  const ent = useQuery({ queryKey: ["entitlements"], queryFn: api.entitlements, retry: false });
  const solo = ent.data?.free === true;
  const freshDays = q.data?.fresh_days ?? 30;
  const repo = repos.find((r) => r.repo === pick) ?? repos[0];
  const places = [...repos.filter((r) => r.repo !== EXAMPLE_REPO), ...others];
  return (
    <div data-testid="team-memory" style={{ maxWidth: 860, margin: "0 auto", overflowWrap: "anywhere" }}>
      <div className="flex items-center gap-3" style={{ marginBottom: 6 }}>
        <h1 style={{ fontSize: 22, fontWeight: 650, margin: 0, flex: 1 }}>{solo ? "Your memory" : "Team memory"}</h1>
        {places.length > 0 && (
          <button data-testid="memory-add" onClick={() => setAdding(!adding)} aria-expanded={adding}
            className="flex items-center gap-1" style={btn({ color: C.text, fontSize: 14, padding: "6px 12px" })}>
            <Plus size={15} aria-hidden="true" /> Add a note
          </button>
        )}
      </div>
      <div style={{ fontSize: 14, color: C.mut, lineHeight: 1.5, marginBottom: 22 }}>
        {solo
          ? <>What your agents learned in each repo, given to your agents at the start of their next session —
              up to 3 developers on the free plan; past that, every developer's agents share it on the Coding plan.{" "}
              <button onClick={() => navigate("pricing?for=coding")} style={{ background: "none", border: "none",
                padding: 0, cursor: "pointer", color: C.steel, fontSize: 14 }}>plans →</button></>
          : "What your agents learned in each repo, given to every agent next session."}
        <HowItWorks>
          <li>How to run the tests, lint, typecheck or build — the command itself, once it actually passed. Never what an agent claims it learned.</li>
          <li>Not remembered: the rest of the shell line, and runs on one file, one test or one machine's folder.</li>
          <li>Never handed on: commands from a web page, ones that send, delete or touch secrets, and ones that fake a green check (<code style={{ fontFamily: MONO, fontSize: 14 }}>jest -u</code>, <code style={{ fontFamily: MONO, fontSize: 14 }}>|| true</code>).</li>
        </HowItWorks>
      </div>

      {adding && (
        <AddNote key={repo?.repo ?? ""} places={places} at={repo && repo.repo !== EXAMPLE_REPO ? repo.repo : undefined}
          onAdded={(id) => { setAdding(false); setPick(id); }} onClose={() => setAdding(false)} />
      )}
      {repo && repos.length > 1 && !adding && <Repositories repos={repos} current={repo} onPick={setPick} />}

      {repo ? <RepoMemory repo={repo} freshDays={freshDays} solo={solo} /> : q.isError
        ? <ReadFailed what="the team memory" error={q.error} retry={() => void q.refetch()} /> : !q.isLoading && (
        <div data-testid="memory-empty" style={{ ...panel, padding: 16, fontSize: 14, color: C.mut, lineHeight: 1.6 }}>
          Nothing remembered yet. It fills in as coding sessions with the axor hooks run checks in a repository.
          {!started && <>{" "}<button onClick={() => example.mutate()} data-testid="memory-example" style={{ ...link, fontSize: 14 }}>
            {example.isPending ? "loading…" : "see an example →"}
          </button></>}
        </div>
      )}
      {!started && repo && !repos.some((r) => r.label === "acme/api" && r.items.length) && (
        <div className="mt-6" style={{ fontFamily: SANS, fontSize: 13 }}>
          <button onClick={() => example.mutate()} data-testid="memory-example" style={link}>
            {example.isPending ? "loading…" : "see an example →"}
          </button>
        </div>
      )}
      <div className="mt-6" style={{ fontSize: 14, color: C.dim, lineHeight: 1.6 }}>
        Agents get it when a session starts.
      </div>
    </div>
  );
}

function RepoMemory({ repo: held, freshDays, solo = false }: { repo: MemoryRepo; freshDays: number; solo?: boolean }) {
  // the product's example is read, never changed: its switches, the
  // workspace-wide rotation and a note all wrote into the real workspace (QA-005)
  const example = held.repo === EXAMPLE_REPO;
  // the example on the free plan shows what Coding gives — not "given to your
  // agents", beside a plan that gives them nothing from it (QA-441)
  const repo = example && solo ? { ...held, given: false } : held;
  const qc = useQueryClient();
  const fresh = useMutation({
    mutationFn: (days: number) => api.setMemorySettings(days),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["memory"] }),
  });
  const set = useMutation({
    mutationFn: ({ id, status }: { id: number; status: "on" | "off" }) => api.setMemory(id, status),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["memory"] }),
  });
  const remove = useMutation({
    mutationFn: (id: number) => api.deleteMemory(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["memory"] }),
  });
  const forget = useForget();
  const failed = remove.error ?? set.error ?? forget.error;
  const given = new Set(repo.given_ids);
  return (
    <>
      {example && (
        <div data-testid="memory-is-example" className="mb-4" style={{ fontFamily: SANS, fontSize: 13, color: C.amber }}>
          example · made-up sessions and a note, not your team's — to look at, not to change
        </div>
      )}
      {!repo.given && (
        <section data-testid="memory-plan" className="mb-8 p-4" style={{ ...panel, borderLeft: `3px solid ${C.amber}` }}>
          <div style={{ fontSize: 15, fontWeight: 650, color: C.amber, marginBottom: 4 }}>
            Team memory comes with the Coding plan
          </div>
          <div style={{ fontSize: 14, color: C.mut, lineHeight: 1.6 }}>
            It is for a team: what one developer's agent learns, every developer's agent gets. On the free
            plan agents get nothing from it; what it learns is kept — on Coding (or Team and up) every agent
            gets it from its next session.{" "}
            <button onClick={() => navigate("pricing")} style={{ ...link, fontSize: 14 }}>see plans →</button>
          </div>
        </section>
      )}
      {failed && <Problem error={failed} />}
      {repo.drift && <Drift change={repo.drift} onOff={example ? undefined : (id) => set.mutate({ id, status: "off" })} />}
      <section className="mb-8" data-testid="memory-preview">
        <div style={label}>{repo.given ? "WHAT YOUR AGENTS GET AT SESSION START" : "WHAT AGENTS WOULD GET ON THE CODING PLAN"} · {repo.label}</div>
        {repo.preview ? (
          <pre style={{ ...panel, padding: "12px 14px", margin: 0, fontFamily: MONO, fontSize: 13, color: C.text,
                        whiteSpace: "pre-wrap", lineHeight: 1.6 }}>{repo.preview}</pre>
        ) : (
          <div style={{ ...panel, padding: 14, fontSize: 14, color: C.mut }}>Nothing on yet — agents get nothing from memory here.</div>
        )}
        {repo.given && (
          <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginTop: 6 }}>
            given to {repo.sessions_given} session{repo.sessions_given === 1 ? "" : "s"} so far · exactly this text, nothing else
          </div>
        )}
      </section>

      {GROUPS.map((g) => {
        const items = repo.items.filter((i) => i.status === g.status);
        if (!items.length) return null;
        return (
          <section key={g.status} className="mb-8" data-testid={`memory-${g.status}`}>
            <div style={{ ...label, color: g.color }}>
              {g.status === "on" && !repo.given ? "ON — GIVEN TO AGENTS ON THE CODING PLAN" : g.title}
            </div>
            {/* the example's items are read, never changed: no "turn it on now" */}
            {g.words && <div style={{ fontSize: 14, color: C.mut, lineHeight: 1.6, marginBottom: 8 }}>
              {example ? g.words.replace(/ — or turn it on now\.$/, ".") : g.words}</div>}
            <div style={panel}>
              {items.map((i, n) => (
                <Item key={i.id} item={i} first={n === 0} overLimit={i.status === "on" && !given.has(i.id)}
                  onSet={example ? undefined : (status) => set.mutate({ id: i.id, status })}
                  onDelete={example ? undefined : async () => {
                    if (await askConfirm(`Delete this from the memory?\n\n${i.doc.text}\n\n${i.kind === "note"
                      ? "Agents are no longer given it."
                      : "Agents are no longer given it. If it passes in a session again, it is suggested again — to keep it out for good, turn it off instead."}`))
                      remove.mutate(i.id);
                  }}
                  busy={set.isPending || remove.isPending} />
              ))}
            </div>
          </section>
        );
      })}

      {repo.changes.length > 0 && <Changes changes={repo.changes} />}

      {!example && <>
      <section className="mb-8" data-testid="memory-fresh">
        <div style={label}>ROTATION</div>
        {/* one sentence that flows around its select: as flex items the words
            after it fell to their own line (QA-106) */}
        <div data-testid="memory-fresh-sentence" style={{ fontSize: 14, color: C.mut, lineHeight: 1.9 }}>
          A fact nobody's agent confirmed for{" "}
          <select value={freshDays} onChange={(e) => fresh.mutate(Number(e.target.value))} aria-label="freshness window"
            style={{ background: C.bg, border: `1px solid ${C.line}`, borderRadius: 4, color: C.text, fontFamily: SANS, fontSize: 13, padding: "2px 6px", verticalAlign: "middle" }}>
            {[7, 14, 30, 60, 90].map((d) => <option key={d} value={d}>{d} days</option>)}
          </select>{" "}
          is no longer given. Suggestions nobody confirmed are dropped after 14 days; people's notes ask "still true?" after 90.
        </div>
      </section>

      <button data-testid="memory-forget" disabled={forget.isPending} onClick={() => void forget.ask([repo])}
        className="flex items-center gap-1.5 mb-4" style={btn({ color: C.red, fontSize: 13, padding: "6px 12px" })}>
        <Trash2 size={14} aria-hidden="true" /> {forget.isPending ? "deleting…" : `Delete the memory of ${repo.label}`}
      </button>
      </>}
    </>
  );
}

/** When a repository's memory last moved. */
const lastOf = (r: MemoryRepo) => r.items.reduce((ts, i) => (i.updated_ts > ts ? i.updated_ts : ts), "");

/** What a repository holds, in a line. */
function holds(r: MemoryRepo): string {
  const n = (status: MemoryItem["status"]) => r.items.filter((i) => i.status === status).length;
  const on = n("on"), suggested = n("suggested"), rest = r.items.length - on - suggested;
  return [on && `${on} on`, suggested && `${suggested} suggested`, rest && `${rest} not in use`,
    r.local && "a folder on one machine"].filter(Boolean).join(" · ");
}

function Problem({ error }: { error: Error }) {
  return <div role="alert" data-testid="memory-problem" className="mb-4"
    style={{ fontFamily: SANS, fontSize: 13, color: C.red }}>{error.message}</div>;
}

/** Deletes everything remembered in some repositories, asked first. */
function useForget() {
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: (ids: string[]) => api.forgetMemory(ids),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["memory"] }),
  });
  const ask = async (repos: MemoryRepo[]): Promise<boolean> => {
    const items = repos.reduce((n, r) => n + r.items.length, 0);
    const what = repos.length === 1 ? repos[0].label : `${repos.length} repositories`;
    if (!await askConfirm(`Delete the memory of ${what}?\n\n${items} record${items === 1 ? "" : "s"}, people's notes `
      + "included. Agents are no longer given them, and this cannot be undone. The code is not touched; what passes "
      + "in a session there again is learned again.")) return false;
    return m.mutateAsync(repos.map((r) => r.repo)).then(() => true, () => false);
  };
  return { ask, isPending: m.isPending, error: m.error };
}

/** The repository shown, and behind it the others: found by name, opened, or
 *  deleted — several at once. */
function Repositories({ repos, current, onPick }: { repos: MemoryRepo[]; current: MemoryRepo; onPick: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [find, setFind] = useState("");
  const [ticked, setTicked] = useState<string[] | null>(null);    // null: not choosing several
  const forget = useForget();
  const needle = find.trim().toLowerCase();
  const shown = repos.filter((r) => r.label.toLowerCase().includes(needle));
  const mine = shown.filter((r) => r.repo !== EXAMPLE_REPO);       // the example is only looked at
  const chosen = repos.filter((r) => ticked?.includes(r.repo));
  const folders = mine.filter((r) => r.local);
  const quiet: React.CSSProperties = { ...link, fontSize: 13 };
  return (
    <div className="mb-6" style={panel}>
      <button data-testid="memory-switch" aria-expanded={open} onClick={() => setOpen(!open)}
        className="flex items-center gap-3 px-4 py-3" style={{ width: "100%", background: "none", border: "none",
          cursor: "pointer", textAlign: "left", fontFamily: SANS, color: C.text }}>
        <span style={{ flex: 1, minWidth: 0 }}>
          <span style={{ display: "block", fontSize: 15, fontWeight: 650 }}>
            {current.label}{current.repo === EXAMPLE_REPO ? " · example" : ""}</span>
          <span style={{ display: "block", fontSize: 13, color: C.mut }}>{holds(current)}</span>
        </span>
        <span style={{ fontSize: 13, color: C.mut, flex: "none" }}>{repos.length} repositories</span>
        <ChevronDown size={16} aria-hidden="true" style={{ flex: "none", transform: open ? "rotate(180deg)" : undefined }} />
      </button>
      {open && (
        <div data-testid="memory-repos" style={{ borderTop: `1px solid ${C.line}` }}>
          <div className="flex items-center gap-3 flex-wrap px-4 py-2">
            <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a repository"
              aria-label="find a repository" style={{ flex: "1 1 160px", minWidth: 0, background: C.bg, color: C.text,
                border: `1px solid ${C.line}`, borderRadius: 8, fontFamily: SANS, fontSize: 16, padding: "7px 10px" }} />
            {ticked === null ? (
              mine.length > 0 && <button data-testid="memory-choose" onClick={() => setTicked([])} style={quiet}>Delete several</button>
            ) : (<>
              <button data-testid="memory-choose-all" onClick={() => setTicked(mine.map((r) => r.repo))} style={quiet}>All shown</button>
              {folders.length > 0 && (
                <button data-testid="memory-choose-folders" onClick={() => setTicked(folders.map((r) => r.repo))} style={quiet}>
                  Folders on one machine ({folders.length})</button>
              )}
              <button onClick={() => setTicked(null)} style={quiet}>Cancel</button>
              <button data-testid="memory-delete-chosen" disabled={!chosen.length || forget.isPending}
                onClick={async () => { if (await forget.ask(chosen)) setTicked(null); }}
                style={btn({ color: C.red, fontSize: 13, padding: "4px 12px", opacity: chosen.length ? 1 : 0.5 })}>
                {forget.isPending ? "deleting…" : `Delete ${chosen.length}`}</button>
            </>)}
          </div>
          {forget.error && <div className="px-4"><Problem error={forget.error} /></div>}
          <div className="axor-scroll" style={{ maxHeight: "50vh", overflowY: "auto" }}>
            {shown.map((r) => {
              const example = r.repo === EXAMPLE_REPO;
              const on = ticked?.includes(r.repo) ?? false;
              return (
                <div key={r.repo} data-testid="memory-repo" className="flex items-center"
                  style={{ borderTop: `1px solid ${C.line}`, background: r === current ? "var(--axor-selection)" : undefined }}>
                  <button role={ticked && !example ? "checkbox" : undefined} aria-checked={ticked && !example ? on : undefined}
                    onClick={() => {
                      if (!ticked) { setOpen(false); onPick(r.repo); }
                      else if (!example) setTicked(on ? ticked.filter((x) => x !== r.repo) : [...ticked, r.repo]);
                    }}
                    className="flex items-center gap-3 px-4 py-2" style={{ flex: 1, minWidth: 0, minHeight: 48,
                      background: "none", border: "none", cursor: "pointer", textAlign: "left", fontFamily: SANS, color: C.text }}>
                    {ticked && !example && <span aria-hidden="true" style={{ fontSize: 16 }}>{on ? "☑" : "☐"}</span>}
                    <span style={{ minWidth: 0 }}>
                      <span style={{ display: "block", fontSize: 14 }}>{r.label}{example ? " · example" : ""}</span>
                      <span style={{ display: "block", fontSize: 12, color: C.mut }}>{holds(r)}</span>
                    </span>
                  </button>
                  {!ticked && !example && (
                    <button aria-label={`delete the memory of ${r.label}`} disabled={forget.isPending}
                      onClick={() => void forget.ask([r])}
                      style={{ background: "none", border: "none", cursor: "pointer", color: C.dim, padding: 14, display: "flex" }}>
                      <Trash2 size={16} /></button>
                  )}
                </div>
              );
            })}
            {!shown.length && <div className="px-4 py-3" style={{ fontSize: 14, color: C.mut }}>None by that name.</div>}
          </div>
        </div>
      )}
    </div>
  );
}

/** A note for every agent of a repository — also one nothing is remembered in yet. */
function AddNote({ places, at, onAdded, onClose }: {
  places: MemoryPlace[]; at?: string; onAdded: (repo: string) => void; onClose: () => void;
}) {
  const qc = useQueryClient();
  const shared = places.filter((p) => !p.local || p.repo === at);
  const folders = places.filter((p) => p.local && p.repo !== at);
  const [repo, setRepo] = useState(at ?? shared[0]?.repo ?? "");
  // folders without a remote are one machine's, and often temporary: asked for
  const [all, setAll] = useState(!shared.length);
  const [note, setNote] = useState("");
  const add = useMutation({
    mutationFn: () => api.addMemoryNote(repo, note.trim()),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["memory"] }); onAdded(repo); },
  });
  const addOnce = useOneAtATime(add);
  const ready = !!note.trim() && !!repo;
  const field: React.CSSProperties = { width: "100%", background: C.bg, border: `1px solid ${C.line}`, borderRadius: 8,
    color: C.text, fontFamily: SANS, fontSize: 16, padding: "8px 10px" };
  return (
    <form data-testid="memory-note" className="mb-6 p-4 flex flex-col gap-3" style={panel}
      onSubmit={(e) => { e.preventDefault(); if (ready) addOnce(); }}>
      <label style={{ fontSize: 13, color: C.mut }}>Repository
        <select data-testid="memory-note-repo" value={repo} onChange={(e) => setRepo(e.target.value)} style={{ ...field, marginTop: 4 }}>
          {!repo && <option value="">choose one…</option>}
          {shared.map((p) => <option key={p.repo} value={p.repo}>{p.label}</option>)}
          {all && folders.length > 0 && (
            <optgroup label="folders on one machine">
              {folders.map((p) => <option key={p.repo} value={p.repo}>{p.label}</option>)}
            </optgroup>
          )}
        </select>
      </label>
      {!all && folders.length > 0 && (
        <button type="button" data-testid="memory-note-folders" onClick={() => setAll(true)} style={{ ...link, textAlign: "left" }}>
          Not here? Show folders without a git remote</button>
      )}
      <label style={{ fontSize: 13, color: C.mut }}>What every agent should know there
        <textarea autoFocus value={note} onChange={(e) => setNote(e.target.value)} maxLength={NOTE_MAX} rows={2}
          aria-label="note for every agent" placeholder="e.g. run migrations with --dry-run first"
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (ready) addOnce(); } }}
          style={{ ...field, marginTop: 4, resize: "vertical" }} />
      </label>
      <div style={{ fontSize: 13, color: note.length >= NOTE_MAX ? C.amber : C.mut }}>
        {note.length >= NOTE_MAX ? `A note is at most ${NOTE_MAX} characters — it goes into every agent's context.`
          : "Agents get it at their next session, as your words."}
      </div>
      {add.error && <Problem error={add.error} />}
      <div className="flex gap-2">
        <button type="submit" disabled={!ready || add.isPending}
          style={btn({ color: ready ? C.text : C.dim, fontSize: 14, padding: "6px 14px" })}>add the note</button>
        <button type="button" onClick={onClose} style={btn({ fontSize: 14, padding: "6px 14px" })}>Cancel</button>
      </div>
    </form>
  );
}

const daysSince = (ts?: string) => (ts ? Math.floor((Date.now() - new Date(ts).getTime()) / 86400000) : 0);

function Item({ item, first, onSet, onDelete, busy, overLimit }: {
  // no onSet, no onDelete: the example's items, which are read, never changed (QA-005)
  item: MemoryItem; first: boolean; onSet?: (s: "on" | "off") => void; onDelete?: () => void; busy: boolean; overLimit: boolean;
}) {
  const d = item.doc;
  const noteAge = item.kind === "note" ? daysSince(d.vouched_ts || d.last_ok_ts) : 0;
  const ev = d.evidence[0];
  // the evidence goes with the runs the plane no longer keeps; the count stays
  const sessions = Math.max(d.sessions?.length ?? 0, new Set(d.evidence.map((e) => e.run_id)).size, 1);
  const how = item.kind === "note"
    ? `written by ${d.by || "someone on the team"}`
    : `passed in ${sessions} session${sessions === 1 ? "" : "s"} · ${d.developers.length} developer${d.developers.length === 1 ? "" : "s"} · last ${day(d.last_ok_ts)}`;
  const decided = item.status === "on"
    ? (d.auto ? (d.developers.length >= 2 ? "on by itself — two developers' agents confirmed it"
                                          : "on by itself — it passed in three of your sessions")
      : d.decided_by ? `turned on by ${d.decided_by}` : "")
    : item.status === "off" && d.decided_by ? `turned off by ${d.decided_by}` : "";
  return (
    <div data-testid={`memory-item-${item.id}`} className="px-4 py-3" style={{ borderTop: first ? "none" : `1px solid ${C.line}` }}>
      <div className="flex items-start gap-3 flex-wrap">
        <span style={{ flex: 1, minWidth: 220, fontSize: 14, color: item.status === "kept_out" ? C.mut : C.text, lineHeight: 1.5 }}>
          <MemoryText text={d.text} />
        </span>
        {onSet && ["suggested", "off", "stale", "dormant", "replaced"].includes(item.status) && (
          <button onClick={() => onSet("on")} disabled={busy} data-testid={`memory-on-${item.id}`}
            style={btn({ color: C.green, borderColor: C.green, fontSize: 12, padding: "3px 10px" })}>
            {item.status === "suggested" || item.status === "off" ? "turn on for the team"
              : item.status === "dormant" ? "still true — vouch for it" : "turn back on"}
          </button>
        )}
        {onSet && item.status === "on" && noteAge >= 90 && (
          <button onClick={() => onSet("on")} disabled={busy} data-testid={`memory-vouch-${item.id}`}
            style={btn({ color: C.amber, borderColor: C.amber, fontSize: 12, padding: "3px 10px" })}>
            still true
          </button>
        )}
        {onSet && item.status === "on" && (
          <button onClick={() => onSet("off")} disabled={busy} data-testid={`memory-off-${item.id}`}
            style={btn({ fontSize: 12, padding: "3px 10px" })}>turn off</button>
        )}
        {onDelete && (
          <button onClick={onDelete} disabled={busy} data-testid={`memory-delete-${item.id}`} aria-label="delete" title="Delete"
            style={{ background: "none", border: "none", cursor: "pointer", color: C.dim, padding: 5, display: "flex" }}>
            <Trash2 size={15} /></button>
        )}
      </div>
      <div className="flex gap-3 flex-wrap" style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginTop: 5, lineHeight: 1.6 }}>
        <span>{how}</span>
        {item.status === "kept_out" && <span data-testid="memory-reason" style={{ color: C.amber }}>kept out: {d.reason}</span>}
        {overLimit && <span data-testid="memory-over-limit" style={{ color: C.amber }}>not given: over the 1500-character limit</span>}
        {item.status === "replaced" && d.replaced_by && <span>replaced by {d.replaced_by}</span>}
        {item.kind === "note" && noteAge >= 90 && <span style={{ color: C.amber }}>written {noteAge} days ago — still true?</span>}
        {!ev && (d.evidence_pruned ?? 0) > 0 && <span>its sessions are older than the plane keeps</span>}
        {item.status === "stale" && d.last_fail_ts && <span style={{ color: C.red }}>failed {d.fails}× since · last {day(d.last_fail_ts)}</span>}
        {decided && <span>{decided}</span>}
        {d.given > 0 && <span>given to agents {d.given}×</span>}
        {ev && (
          <button onClick={() => navigate(`explain/${ev.run_id}`, { seq: ev.seq, node: ev.node_id })}
            style={{ ...link, fontSize: 12 }}>see where it {item.status === "kept_out" ? "ran" : "passed"} →</button>
        )}
      </div>
    </div>
  );
}

/** Agents did significantly worse after a change of what they get. */
function Drift({ change, onOff }: { change: MemoryChange; onOff?: (id: number) => void }) {
  const c = change.compare!;
  return (
    <section data-testid="memory-drift" className="mb-8 p-4"
      style={{ ...panel, borderLeft: `3px solid ${C.red}` }}>
      <div style={{ fontSize: 15, fontWeight: 650, color: C.red, marginBottom: 4 }}>
        Agents did worse after the team memory changed — {day(change.ts)}
      </div>
      <div style={{ fontSize: 14, color: C.mut, lineHeight: 1.6, marginBottom: 8 }}>
        Sessions that went wrong (their first check failed, or the agent said the checks passed when they
        failed): {c.before.bad} of {c.before.sessions} before, {c.after.bad} of {c.after.sessions} after
        {c.p != null ? ` (p ${c.p < 0.001 ? "<0.001" : c.p.toPrecision(2)})` : ""}. A sign, not a proof — check it in a sandbox.
      </div>
      {change.added.map((a) => (
        <div key={a.id} className="flex items-center gap-3 flex-wrap" style={{ padding: "3px 0" }}>
          <span style={{ fontSize: 14, color: C.text, flex: 1 }}>added: <MemoryText text={a.text} /></span>
          {onOff && <button onClick={() => onOff(a.id)} data-testid={`memory-drift-off-${a.id}`}
            style={btn({ fontSize: 12, padding: "3px 10px" })}>turn off</button>}
        </div>
      ))}
      {change.removed.map((r) => (
        <div key={r.id} style={{ fontSize: 14, color: C.mut, padding: "3px 0" }}>removed ({r.why}): <MemoryText text={r.text} /></div>
      ))}
      <button onClick={() => navigate("health")} style={{ ...link, marginTop: 8 }}>check it in a sandbox — context health →</button>
    </section>
  );
}

const VERDICT_WORDS: Record<string, [string, string]> = {
  worse: ["worse after", C.red], better: ["better after", C.green],
  same: ["no difference", C.dim], too_few: ["too few sessions to tell", C.dim],
};

/** Every change of what agents get, and how the sessions went before and after. */
function Changes({ changes }: { changes: MemoryChange[] }) {
  return (
    <section className="mb-8" data-testid="memory-changes">
      <div style={label}>CHANGES — WHAT AGENTS GET, AND HOW THEY DID</div>
      <div style={panel}>
        {changes.map((ch, n) => {
          const v = ch.compare ? VERDICT_WORDS[ch.compare.verdict] : null;
          return (
            <div key={ch.id} className="px-4 py-2" style={{ borderTop: n ? `1px solid ${C.line}` : "none", fontSize: 14 }}>
              <div className="flex gap-3 flex-wrap" style={{ fontFamily: SANS, fontSize: 12, color: C.dim }}>
                <span>{day(ch.ts)}</span>
                {!ch.version && <span>nothing given</span>}
                {v && <span style={{ color: v[1] }}>{v[0]}
                  {ch.compare && ch.compare.verdict !== "too_few"
                    ? ` · went wrong ${ch.compare.before.bad}/${ch.compare.before.sessions} → ${ch.compare.after.bad}/${ch.compare.after.sessions}`
                    : ch.compare ? ` · ${ch.compare.before.sessions} before, ${ch.compare.after.sessions} after` : ""}</span>}
              </div>
              {ch.added.map((a) => <div key={`a${a.id}`} style={{ color: C.text }}>+ <MemoryText text={a.text} /> <span style={{ color: C.dim, fontSize: 13 }}>· {a.why}</span></div>)}
              {ch.removed.map((r) => <div key={`r${r.id}`} style={{ color: C.mut }}>− <MemoryText text={r.text} /> <span style={{ color: C.dim, fontSize: 13 }}>· {r.why}{r.replaced_by ? ` by ${r.replaced_by}` : ""}</span></div>)}
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** `backticks` as code. */
function MemoryText({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`)/g);
  return (
    <>
      {parts.map((p, i) => p.startsWith("`") && p.endsWith("`")
        ? <code key={i} style={{ fontFamily: MONO, fontSize: 14, background: "color-mix(in srgb, var(--axor-info) 8%, transparent)", padding: "0 4px", borderRadius: 3 }}>{p.slice(1, -1)}</code>
        : <span key={i}>{p}</span>)}
    </>
  );
}
