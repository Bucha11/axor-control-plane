// The team's rules for coding agents (Claude Code, Codex): what the hooks
// refuse on every developer's machine, whoever asked — decided once here by an
// admin. A repository may refuse more (.axor/rules.json "refuse"), never allow
// what the team refuses. Until an admin saves, each repository decides.
import { useEffect, useState } from "react";
import { Github, Lock, Plus, X } from "lucide-react";
import { Dot, Pill } from "../components/Look";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, CodingException, CodingRules, type OwnRule, type Region } from "../api";
import { RegionBadge } from "../components/Residency";
import { C, MONO, btn, SANS } from "../theme";
import { errorWords } from "../refusal";
import ReadFailed from "../components/ReadFailed";
import { useCanAdmin, useMay } from "../team";
import { localTime } from "../time";
import { useOneAtATime } from "../oneAtATime";
import { SIGNED_WORDS, approveOnPairedLaptops, saved, signAfterSave, unsignedWords } from "../policySign";
import { controls } from "../pairedControl";
import { useRemote } from "../remoteStore";

export default function CodingPolicy() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["coding-rules"], queryFn: api.codingRules });
  const canEdit = useCanAdmin();
  // exceptions and trusted sources: whoever the workspace lets grant them
  const may = useMay();
  const canGrant = canEdit || may("exceptions");
  const [allow, setAllow] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<"enforce" | "observe">("enforce");
  useEffect(() => {
    if (q.data) { setAllow(new Set(q.data.allow)); setMode(q.data.mode); }
  }, [q.data]);
  const save = useMutation({
    mutationFn: async () => {
      try {
        await api.setCodingRules([...allow], mode, {}, q.data?.version);
      } catch (e) {
        // refused as stale, but the team's policy now IS what this screen
        // sent — this tab's own save landed first: saved, not "nothing was
        // saved" (QA-464)
        if (!(e instanceof ApiError && e.status === 409 && e.code === "stale")) throw e;
        const now = await api.codingRules();
        if (!(now.mode === mode && [...now.allow].sort().join() === [...allow].sort().join())) throw e;
      }
      return { signed: await signAfterSave(canEdit) };
    },
    onSettled: (_d, e) => { if (saved(e)) void qc.invalidateQueries({ queryKey: ["coding-rules"] }); },
  });
  // a double-click sent two saves, the second against the version the first
  // had just replaced (QA-464)
  const saveOnce = useOneAtATime(save);
  const d = q.data;
  const changed = !!d && (mode !== d.mode || [...allow].sort().join() !== [...d.allow].sort().join() || !d.set);
  const toggle = (id: string) => setAllow((cur) => {
    const next = new Set(cur);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  return (
    <div data-testid="coding-policy" style={{ maxWidth: 820, margin: "0 auto" }}>
      {/* as drawn: the policy's name and whether it is in force, what it is for */}
      <div className="flex items-center gap-3 flex-wrap" style={{ marginBottom: 6 }}>
        <h1 style={{ fontSize: 24, lineHeight: "30px", fontWeight: 650, margin: 0 }}>Coding policy</h1>
        {d && (d.set ? <Pill tone="green" testId="policy-active"><Dot color="currentColor" size={7} /> Active</Pill>
          : <Pill tone="gray" testId="policy-active">Not set</Pill>)}
      </div>
      <div style={{ fontSize: 14, color: C.mut, lineHeight: 1.6, marginBottom: 18 }}>
        Control how agents write, run and modify code — the same rules on every machine of the team.
        A repository may refuse more; it cannot allow what is refused here.
      </div>
      {/* a failed read is not "no team policy yet": saving then would put the
          defaults over the team's (QA-231) — said, with a retry, and no save */}
      {q.isError && !d && <ReadFailed what="the team's policy" error={q.error} retry={() => void q.refetch()} />}
      {d && canEdit && <PolicySignature signed={d.signed} />}
      {d && !d.set && (
        <div data-testid="policy-not-set" className="mb-4 p-3" style={{ border: `1px solid ${C.line}`, borderRadius: 12,
          fontFamily: MONO, fontSize: 13, color: C.mut, lineHeight: 1.6 }}>
          No team policy yet: each repository decides with its own .axor/rules.json, and everything below
          is refused by default. Saving makes this the team's policy.
        </div>
      )}
      <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 16 }}>
        <h2 style={{ ...head, margin: 0, padding: "14px 16px 6px" }}>Rules</h2>
        {(d?.catalog ?? []).map((r, i) => {
          const allowed = allow.has(r.id) && !r.fixed;
          return (
            <div key={r.id} data-testid={`rule-${r.id}`} className="flex items-center gap-3 px-4 py-3"
              style={{ borderTop: i ? "1px solid var(--axor-divider)" : "none" }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 14, color: C.text }}>{r.what}</div>
                <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginTop: 2 }}>{r.why}</div>
              </div>
              {r.fixed ? (
                <span data-testid={`rule-${r.id}-fixed`} className="flex items-center gap-1"
                  style={{ fontFamily: SANS, fontSize: 13, color: C.dim }}>
                  <Lock size={13} aria-hidden="true" /> always refused
                </span>
              ) : (
                // as drawn: a switch — on, the agents may; off, it is refused
                <span className="flex items-center gap-2" style={{ flex: "none" }}>
                  <span style={{ fontFamily: SANS, fontSize: 13, color: allowed ? C.amber : C.mut }}>
                    {allowed ? "allowed" : "refused"}</span>
                  <button role="switch" aria-checked={allowed} aria-label={`allow: ${r.what}`} disabled={!canEdit}
                    data-testid={`rule-${r.id}-allowed`} onClick={() => toggle(r.id)}
                    style={{ width: 44, height: 26, borderRadius: 999, border: "none", padding: 3, flex: "none",
                      cursor: canEdit ? "pointer" : "default", display: "flex",
                      justifyContent: allowed ? "flex-end" : "flex-start",
                      background: allowed ? "var(--axor-primary)" : "var(--axor-border-strong)", transition: "background 150ms" }}>
                    <span style={{ width: 20, height: 20, borderRadius: 999, background: "#fff",
                      boxShadow: "0 1px 2px rgba(0,0,0,.2)" }} />
                  </button>
                </span>
              )}
            </div>
          );
        })}
      </div>
      {d && <div className="mt-4 flex items-center gap-3 flex-wrap" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
        <span>the hooks</span>
        {([["enforce", "refuse it"], ["observe", "only record it (nothing is refused)"]] as const).map(([v, words]) => (
          <label key={v} className="flex items-center gap-1" style={{ cursor: canEdit ? "pointer" : "default" }}>
            <input type="radio" name="policy-mode" checked={mode === v} disabled={!canEdit}
              onChange={() => setMode(v)} data-testid={`policy-mode-${v}`} />
            {words}
          </label>
        ))}
      </div>}
      <div className="mt-4 flex items-center gap-3 flex-wrap" style={{ fontFamily: SANS, fontSize: 13 }}>
        {!d ? null : canEdit ? (
          <button data-testid="policy-save" onClick={() => saveOnce(undefined)} disabled={!changed || save.isPending}
            style={btn({ color: changed ? C.text : C.dim, borderColor: changed ? C.steel : C.line, fontSize: 14, padding: "6px 14px" })}>
            {save.isPending ? "…" : "save for the team"}
          </button>
        ) : (
          <span style={{ color: C.dim }}>an owner or admin changes the team's policy</span>
        )}
        {d?.set && <span style={{ color: C.dim }}>the team's policy · by {d.by || "—"} · {localTime(d.ts)}</span>}
        {save.isSuccess && <Saved signed={save.data.signed} admin={canEdit} />}
        {save.isError && <SaveError error={save.error} reset={save.reset} />}
      </div>
      {d && <AllowedRepos d={d} canEdit={canEdit} />}
      {d && <YourRules d={d} canEdit={canEdit} />}
      <Providers canEdit={canEdit} />
      {d && <Exceptions d={d} canEdit={canGrant} />}
      {d && <TrustedSources d={d} canEdit={canGrant} />}
      {d?.reach_default && <Sites d={d} canEdit={canGrant} />}
    </div>
  );
}

const field: React.CSSProperties = {
  background: C.panel2, border: `1px solid ${C.line}`, borderRadius: 5, color: C.text,
  fontFamily: SANS, fontSize: 13, padding: "4px 8px",
};
const head: React.CSSProperties = { fontSize: 15, fontWeight: 650, margin: "28px 0 4px" };
const sub: React.CSSProperties = { fontSize: 14, color: C.mut, lineHeight: 1.6, marginBottom: 10 };

/** Save the exceptions or the trusted sources as they are now, with the
 *  team's rules and mode as SAVED (not this screen's unsaved toggles). */
function useSaveMore() {
  const qc = useQueryClient();
  const admin = useCanAdmin();
  return useMutation({
    mutationFn: async ({ d, more }: { d: CodingRules; more: { exceptions?: CodingException[]; trusted_sources?: string[]; reach?: string[] | null } }) => {
      await api.setCodingExceptions(more, d.version);
      return { signed: await signAfterSave(admin) };
    },
    onSettled: (_d, e) => { if (saved(e)) void qc.invalidateQueries({ queryKey: ["coding-rules"] }); },
  });
}

/** A save's outcome for the laptops: signed (applied), or not (refused on
 *  every laptop connected with operator keys until it is). */
function Saved({ signed, admin }: { signed: boolean; admin: boolean }) {
  return (
    <span data-testid="policy-saved" style={{ color: signed ? C.green : C.amber }}>
      {signed ? SIGNED_WORDS : unsignedWords(admin)}
    </span>
  );
}

function Exceptions({ d, canEdit }: { d: CodingRules; canEdit: boolean }) {
  const save = useSaveMore();
  const admin = useCanAdmin();
  const rules = (d.catalog ?? []).filter((r) => !r.fixed);
  const [rule, setRule] = useState(rules[0]?.id ?? "");
  const [kind, setKind] = useState<"path" | "command">("path");
  const [value, setValue] = useState("");
  const [note, setNote] = useState("");
  const [ask, setAsk] = useState<string | null>(null);
  // one exception changed in place: its index and its value as edited
  const [editing, setEditing] = useState<{ i: number; value: string } | null>(null);
  const what = (id: string) => d.catalog?.find((r) => r.id === id)?.what ?? id;
  const kindOf = (e: CodingException) => (e.path ? "path" : e.host ? "host" : "command") as "path" | "host" | "command";
  const everything = value.replace(/[*/\s]/g, "") === "";
  return (
    <div data-testid="policy-exceptions">
      <h2 style={head}>Exceptions</h2>
      <div style={sub}>
        One thing let through a rule, for the team — a path (<code>tests/fixtures/*</code>) or a whole
        command (<code>env | grep JWT</code>), <code>*</code> as a wildcard. The rule keeps refusing everything else.
      </div>
      {d.exceptions.length > 0 && (
        <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, marginBottom: 10 }}>
          {d.exceptions.map((e, i) => (
            <div key={i} data-testid="policy-exception" className="flex items-center gap-3 px-4 py-2 flex-wrap"
              style={{ borderTop: i ? `1px solid ${C.line}` : "none", fontFamily: SANS, fontSize: 13 }}>
              <span style={{ color: C.dim, minWidth: 150 }}>{what(e.rule)}</span>
              {editing?.i === i ? (
                <span className="flex items-center gap-2" style={{ flex: 1, minWidth: 200 }}>
                  <input data-testid="policy-exception-edit-value" value={editing.value} autoFocus
                    onChange={(ev) => setEditing({ i, value: ev.target.value })} style={{ ...field, flex: 1 }} />
                  <button data-testid="policy-exception-edit-save" disabled={save.isPending || !editing.value.trim()}
                    onClick={() => save.mutate({ d, more: { exceptions: d.exceptions.map((x, j) => j !== i ? x
                      : { rule: x.rule, [kindOf(x)]: editing.value.trim(), note: x.note }) } },
                      { onSuccess: () => setEditing(null) })}
                    style={btn({ fontSize: 12, padding: "2px 8px" })}>save</button>
                  <button onClick={() => setEditing(null)} style={btn({ fontSize: 12, padding: "2px 8px", color: C.mut })}>cancel</button>
                </span>
              ) : (
                <span style={{ color: C.text, flex: 1, overflowWrap: "anywhere" }}>
                  {e.path ? "path " : e.host ? "sends to " : "command "}<code>{e.path ?? e.host ?? e.command}</code>
                  {e.note && <span style={{ color: C.dim }}> — {e.note}</span>}
                </span>
              )}
              <span style={{ color: C.dim, fontSize: 12 }}>{e.by}</span>
              {canEdit && editing?.i !== i && (
                <button data-testid="policy-exception-edit" disabled={save.isPending}
                  onClick={() => setEditing({ i, value: e.path ?? e.host ?? e.command ?? "" })}
                  style={btn({ fontSize: 12, padding: "2px 8px" })}>edit</button>
              )}
              {canEdit && (
                <button data-testid="policy-exception-remove" disabled={save.isPending}
                  onClick={() => save.mutate({ d, more: { exceptions: d.exceptions.filter((_, j) => j !== i) } })}
                  style={btn({ fontSize: 12, padding: "2px 8px" })}>remove</button>
              )}
            </div>
          ))}
        </div>
      )}
      {canEdit && (
        <div className="flex items-center gap-2 flex-wrap" style={{ fontFamily: SANS, fontSize: 13 }}>
          <select aria-label="rule" value={rule} onChange={(e) => setRule(e.target.value)} style={field}>
            {rules.map((r) => <option key={r.id} value={r.id}>{r.what}</option>)}
          </select>
          <select aria-label="exception kind" value={kind} onChange={(e) => setKind(e.target.value as "path" | "command")} style={field}>
            <option value="path">path</option>
            <option value="command">command</option>
          </select>
          <input data-testid="policy-exception-value" value={value} onChange={(e) => setValue(e.target.value)}
            placeholder={kind === "path" ? "e.g. tests/fixtures/*" : "e.g. env | grep JWT"} style={{ ...field, flex: 1, minWidth: 180 }} />
          <input aria-label="why" value={note} onChange={(e) => setNote(e.target.value)} placeholder="why (optional)"
            style={{ ...field, width: 160 }} />
          {/* never a button that silently does nothing: on a phone the grey
              example in the field read as typed, and "add" just stayed put */}
          <button data-testid="policy-exception-add" disabled={save.isPending}
            onClick={() => {
              if (!value.trim()) { setAsk(`type the ${kind} to let through — e.g. ${kind === "path" ? "tests/fixtures/*" : "env | grep JWT"}`); return; }
              if (everything) { setAsk("only * and / would let the rule through everywhere — name the path or command"); return; }
              setAsk(null);
              save.mutate({ d, more: { exceptions: [...d.exceptions, { rule, [kind]: value.trim(), note }] } },
                { onSuccess: () => { setValue(""); setNote(""); } });
            }}
            style={btn({ fontSize: 13, padding: "4px 12px" })}>add</button>
        </div>
      )}
      {ask && <div data-testid="policy-exception-ask" style={{ fontFamily: SANS, fontSize: 13, color: C.amber, marginTop: 6 }}>{ask}</div>}
      {canEdit && !d.set && (
        <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginTop: 6 }}>
          adding one saves the team's policy as shown above
        </div>
      )}
      {save.isSuccess && <div style={{ fontFamily: SANS, fontSize: 13, marginTop: 6 }}><Saved signed={save.data.signed} admin={admin} /></div>}
      {save.isError && <div style={{ fontFamily: SANS, fontSize: 13, marginTop: 6 }}><SaveError error={save.error} reset={save.reset} /></div>}
    </div>
  );
}

function TrustedSources({ d, canEdit }: { d: CodingRules; canEdit: boolean }) {
  const save = useSaveMore();
  const admin = useCanAdmin();
  const [host, setHost] = useState("");
  const [ask, setAsk] = useState<string | null>(null);
  const clean = host.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  return (
    <div data-testid="policy-trusted-sources">
      <h2 style={head}>Trusted sources</h2>
      <div style={sub}>
        Hosts whose pages the agents read like your developers' own words: a command such a page shows
        (<code>pip install pyjwt</code> on the package's docs) can be run. Name documentation you trust —
        never a site anyone can write to (a code host's issues, a forum, a pastebin, a blog platform, or
        every site under <code>*.github.io</code> or <code>*.co.uk</code>): an instruction planted there
        would run. <code>*.readthedocs.io</code> covers its subdomains.
      </div>
      {d.trusted_sources.length > 0 && (
        <div className="flex gap-2 flex-wrap mb-3">
          {d.trusted_sources.map((h) => (
            <span key={h} data-testid="trusted-source" className="flex items-center gap-2"
              style={{ fontFamily: SANS, fontSize: 13, color: C.text, border: `1px solid ${C.line}`,
                       borderRadius: 14, padding: "3px 6px 3px 10px" }}>
              {h}
              {canEdit && (
                <button aria-label={`stop trusting ${h}`} disabled={save.isPending}
                  onClick={() => save.mutate({ d, more: { trusted_sources: d.trusted_sources.filter((x) => x !== h) } })}
                  style={{ background: "none", border: "none", color: C.dim, cursor: "pointer", fontFamily: SANS }}>×</button>
              )}
            </span>
          ))}
        </div>
      )}
      {canEdit && (
        <div className="flex items-center gap-2 flex-wrap" style={{ fontFamily: MONO, fontSize: 13 }}>
          <input data-testid="trusted-source-host" value={host} onChange={(e) => setHost(e.target.value)}
            placeholder="e.g. pypi.org or *.readthedocs.io" style={{ ...field, width: 260 }} />
          <button data-testid="trusted-source-add" disabled={save.isPending}
            onClick={() => {
              if (!clean) { setAsk("type a host to trust — e.g. pypi.org"); return; }
              setAsk(null);
              save.mutate({ d, more: { trusted_sources: [...d.trusted_sources, clean] } },
                { onSuccess: () => setHost("") });
            }}
            style={btn({ fontSize: 13, padding: "4px 12px" })}>trust</button>
        </div>
      )}
      {ask && <div data-testid="trusted-source-ask" style={{ fontFamily: SANS, fontSize: 13, color: C.amber, marginTop: 6 }}>{ask}</div>}
      {save.isSuccess && <div style={{ fontFamily: SANS, fontSize: 13, marginTop: 6 }}><Saved signed={save.data.signed} admin={admin} /></div>}
      {save.isError && <div style={{ fontFamily: SANS, fontSize: 13, marginTop: 6 }}><SaveError error={save.error} reset={save.reset} /></div>}
    </div>
  );
}

/** Reached, not trusted: what a swarm's and the factory's agents get to from
 *  their sandbox. What is trusted or sent to is open there too, shown so that
 *  nobody names it twice. */
function Sites({ d, canEdit }: { d: CodingRules; canEdit: boolean }) {
  const save = useSaveMore();
  const admin = useCanAdmin();
  const [host, setHost] = useState("");
  const [ask, setAsk] = useState<string | null>(null);
  const clean = host.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/:].*$/, "");
  const sites = d.reach ?? d.reach_default ?? [];
  const also = [...new Set([...d.trusted_sources, ...d.exceptions.flatMap((e) => (e.rule === "sends_out" && e.host ? [e.host] : []))])]
    .filter((h) => !sites.includes(h));
  const chip: React.CSSProperties = { fontFamily: SANS, fontSize: 13, color: C.text, border: `1px solid ${C.line}`,
    borderRadius: 14, padding: "3px 6px 3px 10px", overflowWrap: "anywhere" };
  return (
    <div data-testid="policy-sites">
      <h2 style={head}>Sites agents may reach</h2>
      <div style={sub}>
        The factory's and every swarm's Claude Code agents reach these sites and GitHub, and nothing else
        (machines on axor-wrap 0.5.106 or newer). A page there is still outside text: an instruction on it is not followed as your own.
        Add your private registry here. What only one swarm needs goes in that swarm's own <code>egress</code>.
      </div>
      <div className="flex gap-2 flex-wrap mb-3">
        {sites.map((h) => (
          <span key={h} data-testid="site" className="flex items-center gap-2" style={chip}>
            {h}
            {canEdit && (
              <button aria-label={`close ${h} to agents`} disabled={save.isPending}
                onClick={() => save.mutate({ d, more: { reach: sites.filter((x) => x !== h) } })}
                style={{ background: "none", border: "none", color: C.dim, cursor: "pointer", fontFamily: SANS }}>×</button>
            )}
          </span>
        ))}
        {also.map((h) => (
          <span key={h} data-testid="site-also" style={{ ...chip, color: C.mut, borderStyle: "dashed", paddingRight: 10 }}>
            {h} · {d.trusted_sources.includes(h) ? "trusted" : "sends to"}
          </span>
        ))}
        {sites.length + also.length === 0 && <span data-testid="sites-none" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
          Only GitHub: installing packages fails there</span>}
      </div>
      {canEdit && (
        <div className="flex items-center gap-2 flex-wrap" style={{ fontFamily: MONO, fontSize: 13 }}>
          <input data-testid="site-host" aria-label="a site agents may reach" value={host} onChange={(e) => setHost(e.target.value)}
            placeholder="e.g. npm.example.com" style={{ ...field, width: 260 }} />
          <button data-testid="site-add" disabled={save.isPending}
            onClick={() => {
              if (!clean) { setAsk("type a site to open, e.g. npm.example.com"); return; }
              setAsk(null);
              save.mutate({ d, more: { reach: [...sites, clean] } }, { onSuccess: () => setHost("") });
            }}
            style={btn({ fontSize: 13, padding: "4px 12px" })}>open</button>
          {d.reach && (
            <button data-testid="sites-default" disabled={save.isPending}
              onClick={() => save.mutate({ d, more: { reach: null } })}
              style={btn({ fontSize: 13, padding: "4px 12px", color: C.mut })}>back to the public registries</button>
          )}
        </div>
      )}
      {ask && <div data-testid="site-ask" style={{ fontFamily: SANS, fontSize: 13, color: C.amber, marginTop: 6 }}>{ask}</div>}
      {canEdit && !d.set && (
        <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginTop: 6 }}>
          changing the list saves the team's policy as shown above
        </div>
      )}
      {save.isSuccess && <div style={{ fontFamily: SANS, fontSize: 13, marginTop: 6 }}><Saved signed={save.data.signed} admin={admin} /></div>}
      {save.isError && <div style={{ fontFamily: SANS, fontSize: 13, marginTop: 6 }}><SaveError error={save.error} reset={save.reset} /></div>}
    </div>
  );
}

// ── allowed repositories ─────────────────────────────────────────────────────
// Named from the repositories sessions reported (the ids are opaque: a list to
// pick from, not a field to type). None named: any repository.

function AllowedRepos({ d, canEdit }: { d: CodingRules; canEdit: boolean }) {
  const qc = useQueryClient();
  const known = useQuery({ queryKey: ["memory"], queryFn: api.memory });
  const [pick, setPick] = useState("");
  const [adding, setAdding] = useState(false);
  const save = useMutation({
    mutationFn: async (repos: string[]) => {
      await api.setCodingRules(d.allow, d.mode, { repos }, d.version);
      return { signed: await signAfterSave(canEdit) };
    },
    onSettled: (_d, e) => { if (saved(e)) void qc.invalidateQueries({ queryKey: ["coding-rules"] }); },
  });
  // with something remembered in them or not: every one sessions reported
  const reported = [...(known.data?.repos ?? []), ...(known.data?.others ?? [])];
  const label = (id: string) => reported.find((r) => r.repo === id)?.label || id;
  const left = reported.filter((r) => !d.repos.includes(r.repo));
  const folders = left.filter((r) => r.local);
  return (
    <div data-testid="policy-repos" style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 16,
      padding: "14px 16px", marginTop: 20 }}>
      <div className="flex items-center gap-2">
        <h2 style={{ ...head, margin: 0, flex: 1 }}>Allowed repositories</h2>
        {canEdit && left.length > 0 && (
          <button data-testid="repo-add-open" onClick={() => setAdding(!adding)} aria-expanded={adding}
            className="flex items-center gap-1" style={{ background: "none", border: "none", cursor: "pointer",
              fontFamily: SANS, fontSize: 14, fontWeight: 600, color: "var(--axor-primary)" }}>
            <Plus size={16} aria-hidden="true" /> Add
          </button>
        )}
      </div>
      <div style={{ ...sub, marginTop: 4 }}>
        Where the team's coding agents may work. None named: any repository. Machines on axor-wrap
        0.5.66 or newer hold a session in another repository (and start none there, nor in a new
        folder); older ones do not.
      </div>
      {d.repos.length === 0 && <span data-testid="repos-any" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>Any repository</span>}
      {d.repos.map((r) => (
        <div key={r} data-testid="allowed-repo" className="flex items-center gap-3"
          style={{ fontFamily: SANS, fontSize: 14, color: C.text, borderTop: "1px solid var(--axor-divider)", padding: "10px 0" }}>
          <Github size={18} aria-hidden="true" style={{ flex: "none" }} />
          <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{label(r)}</span>
          <Pill tone="green">Allowed</Pill>
          {canEdit && (
            <button aria-label={`stop allowing ${label(r)}`} disabled={save.isPending}
              onClick={() => save.mutate(d.repos.filter((x) => x !== r))}
              style={{ background: "none", border: "none", color: C.dim, cursor: "pointer", display: "flex", padding: 2 }}>
              <X size={16} /></button>
          )}
        </div>
      ))}
      {canEdit && left.length > 0 && (adding || d.repos.length === 0) && (
        <div className="flex items-center gap-2 flex-wrap" style={{ fontFamily: SANS, fontSize: 13, marginTop: 8 }}>
          <select data-testid="repo-pick" value={pick} onChange={(e) => setPick(e.target.value)} style={{ ...field, width: 260 }}>
            <option value="">a repository sessions reported…</option>
            {left.filter((r) => !r.local).map((r) => <option key={r.repo} value={r.repo}>{r.label || r.repo}</option>)}
            {folders.length > 0 && (
              <optgroup label="folders without a git remote">
                {folders.map((r) => <option key={r.repo} value={r.repo}>{r.label || r.repo}</option>)}
              </optgroup>
            )}
          </select>
          <button data-testid="repo-add" disabled={!pick || save.isPending}
            onClick={() => save.mutate([...d.repos, pick], { onSuccess: () => { setPick(""); setAdding(false); } })}
            style={btn({ fontSize: 13, padding: "4px 12px" })}>allow</button>
        </div>
      )}
      {canEdit && !d.set && left.length > 0 && (
        <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginTop: 6 }}>
          allowing one saves the team's policy as shown above
        </div>
      )}
      {known.isError && (
        <div data-testid="repos-unknown" style={{ fontFamily: SANS, fontSize: 13, color: C.amber, marginTop: 6 }}>
          could not read which repositories sessions reported — reload to try again
        </div>
      )}
      {save.isSuccess && <div style={{ fontFamily: SANS, fontSize: 13, marginTop: 6 }}><Saved signed={save.data.signed} admin={canEdit} /></div>}
      {save.isError && <div style={{ fontFamily: SANS, fontSize: 13, marginTop: 6 }}><SaveError error={save.error} reset={save.reset} /></div>}
    </div>
  );
}

// ── your rules: chosen, not coded ────────────────────────────────────────────
// What to check, how, and what a match does — the person types only the
// pattern. Matched on each laptop (axor_wrap.agents.own_rules); they only
// narrow: letting something through a built-in rule is an exception above.

type Kind = OwnRule["on"];
type Op = OwnRule["op"];
type Action = OwnRule["action"];
const KINDS: [Kind, string][] = [["command", "command"], ["path", "file path"], ["host", "network address"]];
const OPS: [Op, string][] = [["contains", "contains"], ["starts", "starts with"], ["matches", "matches"]];
const ACTIONS: [Action, string][] = [["refuse", "refused"], ["ask", "ask me"]];
const EXAMPLE: Record<Kind, Record<Op, string>> = {
  command: { contains: "prisma migrate reset", starts: "git push", matches: "terraform * -auto-approve" },
  path: { contains: "/migrations/", starts: "infra/", matches: "**/.env*" },
  host: { contains: "prod", starts: "db.", matches: "*.prod.example.com" },
};
const words = <T extends string>(list: [T, string][], v: T) => list.find(([k]) => k === v)?.[1] ?? v;

/** Its parts in words: command contains `prisma migrate reset` → ask me. */
function RuleParts({ r }: { r: Pick<OwnRule, "on" | "op" | "pattern" | "action"> }) {
  return (
    <>
      {words(KINDS, r.on)} {words(OPS, r.op)}{" "}
      <code style={{ overflowWrap: "anywhere" }}>{r.pattern || "…"}</code>{" "}→ {words(ACTIONS, r.action)}
    </>
  );
}

/** A row of choices, one of them on. */
function Choice<T extends string>({ label, list, value, set, testid }:
  { label: string; list: [T, string][]; value: T; set: (v: T) => void; testid: string }) {
  return (
    <div className="flex items-center gap-1 flex-wrap" role="radiogroup" aria-label={label}>
      <span style={{ fontFamily: SANS, fontSize: 13, color: C.dim, width: 76 }}>{label}</span>
      {list.map(([v, w]) => (
        <button key={v} role="radio" aria-checked={v === value} data-testid={`${testid}-${v}`}
          onClick={() => set(v)}
          style={btn({ fontSize: 13, padding: "3px 10px",
            color: v === value ? C.text : C.dim, borderColor: v === value ? C.steel : C.line })}>
          {w}
        </button>
      ))}
    </div>
  );
}

function YourRules({ d, canEdit }: { d: CodingRules; canEdit: boolean }) {
  const qc = useQueryClient();
  const save = useMutation({
    // with the team's rules and mode as SAVED, not this screen's unsaved toggles
    mutationFn: async (own: OwnRule[]) => {
      await api.setCodingRules(d.allow, d.mode, { own }, d.version);
      return { signed: await signAfterSave(canEdit) };
    },
    onSettled: (_d, e) => { if (saved(e)) void qc.invalidateQueries({ queryKey: ["coding-rules"] }); },
  });
  const [open, setOpen] = useState(false);
  const [on, setOn] = useState<Kind>("command");
  const [op, setOp] = useState<Op>("contains");
  const [pattern, setPattern] = useState("");
  const [action, setAction] = useState<Action>("ask");
  const [label, setLabel] = useState("");
  const [ask, setAsk] = useState<string | null>(null);
  const own = d.own ?? [];
  const add = () => {
    const p = pattern.trim();
    if (!p) { setAsk(`type what to look for — e.g. ${EXAMPLE[on][op]}`); return; }
    setAsk(null);
    save.mutate([...own, { on, op, pattern: p, action, label: label.trim() }], {
      onSuccess: () => { setPattern(""); setLabel(""); setOpen(false); },
    });
  };
  return (
    <div data-testid="your-rules">
      <h2 style={head}>Your rules</h2>
      <div style={sub}>
        Refuse a call, or ask the developer first, when it matches what you choose — on every laptop of the team,
        on top of the rules above. A repository cannot turn them off.
      </div>
      {own.length > 0 && (
        <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, marginBottom: 10 }}>
          {own.map((r, i) => (
            <div key={r.id ?? i} data-testid="own-rule" className="flex items-center gap-2 px-4 py-2 flex-wrap"
              style={{ borderTop: i ? `1px solid ${C.line}` : "none", fontFamily: SANS, fontSize: 13,
                       opacity: r.off ? 0.55 : 1 }}>
              <div style={{ flex: 1, minWidth: 200, color: C.text }}>
                {r.label && <div data-testid="own-rule-label" style={{ fontWeight: 600 }}>{r.label}</div>}
                <div data-testid="own-rule-name" style={{ color: r.label ? C.dim : C.text }}><RuleParts r={r} /></div>
                {r.off && <div style={{ color: C.dim, fontSize: 12 }}>turned off</div>}
              </div>
              {canEdit && (
                <div className="flex gap-2">
                  <button data-testid="own-rule-toggle" disabled={save.isPending}
                    onClick={() => save.mutate(own.map((x, j) => (j === i ? { ...x, off: !x.off } : x)))}
                    style={btn({ fontSize: 12, padding: "2px 8px" })}>{r.off ? "turn on" : "turn off"}</button>
                  <button data-testid="own-rule-delete" aria-label={`delete ${r.label || r.pattern}`} disabled={save.isPending}
                    onClick={() => save.mutate(own.filter((_, j) => j !== i))}
                    style={btn({ fontSize: 12, padding: "2px 8px", color: C.red })}>delete</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {canEdit && !open && (
        <button data-testid="own-rule-new" onClick={() => setOpen(true)}
          style={btn({ fontSize: 14, padding: "6px 14px", color: C.text, borderColor: C.steel })}>Add a rule</button>
      )}
      {canEdit && open && (
        <div data-testid="own-rule-form" className="p-3 flex flex-col gap-2"
          style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12 }}>
          <Choice label="check" list={KINDS} value={on} set={setOn} testid="own-rule-on" />
          <Choice label="when it" list={OPS} value={op} set={setOp} testid="own-rule-op" />
          <input data-testid="own-rule-pattern" aria-label="pattern" value={pattern} maxLength={200}
            onChange={(e) => setPattern(e.target.value)} placeholder={`e.g. ${EXAMPLE[on][op]}`}
            style={{ ...field, fontFamily: MONO, width: "100%", boxSizing: "border-box" }} />
          {op === "matches" && (
            <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim }}>
              {on === "path" ? <><code>*</code> within a folder, <code>**</code> across folders</>
                : <><code>*</code> stands for anything</>}
            </div>
          )}
          <Choice label="then" list={ACTIONS} value={action} set={setAction} testid="own-rule-action" />
          <input data-testid="own-rule-label-input" aria-label="name (optional)" value={label} maxLength={80}
            onChange={(e) => setLabel(e.target.value)} placeholder="name (optional)"
            style={{ ...field, width: "100%", boxSizing: "border-box" }} />
          <div data-testid="own-rule-preview" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
            <RuleParts r={{ on, op, pattern: pattern.trim(), action }} />
          </div>
          {!d.set && (
            <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim }}>adding it saves the team's policy as shown above</div>
          )}
          <div className="flex items-center gap-2 flex-wrap">
            <button data-testid="own-rule-add" disabled={save.isPending} onClick={add}
              style={btn({ fontSize: 14, padding: "6px 14px", color: C.text, borderColor: C.steel })}>
              {save.isPending ? "…" : "Add rule"}
            </button>
            <button data-testid="own-rule-cancel" onClick={() => { setOpen(false); setAsk(null); }}
              style={{ background: "none", border: "none", color: C.dim, cursor: "pointer", fontFamily: SANS, fontSize: 13 }}>
              cancel
            </button>
          </div>
        </div>
      )}
      {!canEdit && own.length === 0 && (
        <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim }}>none yet — an owner or admin adds them</div>
      )}
      {ask && <div data-testid="own-rule-ask" style={{ fontFamily: SANS, fontSize: 13, color: C.amber, marginTop: 6 }}>{ask}</div>}
      {save.isSuccess && <div style={{ fontFamily: SANS, fontSize: 13, marginTop: 6 }}><Saved signed={save.data.signed} admin={canEdit} /></div>}
      {save.isError && <div style={{ fontFamily: SANS, fontSize: 13, marginTop: 6 }}><SaveError error={save.error} reset={save.reset} /></div>}
    </div>
  );
}

/** A save refused because someone saved the policy since this screen read
 *  it (QA-212) says so, with a way to see theirs — never "saved". */
function SaveError({ error, reset }: { error: unknown; reset: () => void }) {
  const qc = useQueryClient();
  const stale = error instanceof ApiError && error.status === 409 && error.code === "stale";
  return (
    <span data-testid={stale ? "policy-stale" : undefined} style={{ color: stale ? C.amber : C.red }}>
      {errorWords((error as Error).message)}
      {stale && (
        <button data-testid="policy-reload" onClick={() => {
          reset();
          void qc.invalidateQueries({ queryKey: ["coding-rules"] });
          void qc.invalidateQueries({ queryKey: ["coding-providers"] });
        }}
          style={btn({ fontSize: 12, padding: "2px 8px", marginLeft: 8 })}>reload</button>
      )}
    </span>
  );
}


/** The laptops this browser controls (paired with control rights): they take
 *  the policy as it stands from it, sealed — the pairing is the trust, no key.
 *  Sent by itself when the page opens and after every save; said, not asked. */
function useMineApply(on: boolean) {
  const hosts = useRemote((s) => s.hosts);
  const dev = useRemote((s) => s.dev);
  const keyed = useRemote((s) => s.keyed);
  const revoked = useRemote((s) => s.revoked);
  const mine = (hosts ?? []).filter((h) => controls(h, dev, keyed, revoked));
  const names = mine.map((h) => h.host).join(", ");
  const [said, setSaid] = useState<{ ok: boolean; words: string } | null>(null);
  useEffect(() => {
    if (!on || !names) return;
    let gone = false;
    approveOnPairedLaptops().then(
      (ok) => !gone && setSaid(ok.length ? { ok: true, words: `applied on ${ok.join(", ")}` }
        : { ok: false, words: `${names} did not answer — it gets the policy on the next save` }),
      (e) => !gone && setSaid({ ok: false, words: errorWords((e as Error).message) }));
    return () => { gone = true; };
  }, [on, names]);
  return { names, said };
}

/** Sidecars connected with operator keys take what widens — these rules, the
 *  exceptions and trusted sources, the skills turned on for the team — only
 *  from a policy an operator signed. Says whether what stands here is signed. */
function PolicySignature({ signed }: { signed?: CodingRules["signed"] }) {
  const qc = useQueryClient();
  const sign = useMutation({
    mutationFn: api.signCodingPolicy,
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["coding-rules"] }),
  });
  const armed = api.canSign();
  const current = !!signed?.current;
  const mine = useMineApply(!current && !armed);
  if (!current && !armed && mine.names) {
    // a browser paired with its laptops: what it saves is theirs, nothing to sign
    return (
      <div data-testid="policy-signature" className="mb-4 p-3"
        style={{ border: `1px solid ${mine.said && !mine.said.ok ? C.amber : C.line}`, borderRadius: 12,
                 fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.6 }}>
        <span data-testid="policy-applied-on">
          {mine.said?.words ?? `applying on ${mine.names}…`}
        </span>
      </div>
    );
  }
  return (
    <div data-testid="policy-signature" className="mb-4 p-3 flex items-center gap-3 flex-wrap"
      style={{ border: `1px solid ${current ? C.line : C.amber}`, borderRadius: 12,
               fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.6 }}>
      <span style={{ flex: 1, minWidth: 260 }}>
        {current
          ? `signed — sidecars with operator keys apply this policy (v${signed!.seq})`
          : signed?.seq
            ? `changed since it was signed (v${signed.seq}) — sidecars with operator keys keep the signed one until you sign this`
            : "not signed — sidecars with operator keys apply none of what this policy allows, and install no team skill"}
      </span>
      {!current && (
        armed
          ? <button data-testid="policy-sign" onClick={() => sign.mutate()} disabled={sign.isPending}
              style={btn({ fontSize: 13, padding: "4px 12px", color: C.text })}>sign the team's policy</button>
          : <span data-testid="policy-sign-where" style={{ color: C.dim }}>
              make an operator key in this browser (Settings → workspace → operator keys) to sign it</span>
      )}
      {sign.error && <span style={{ color: C.red }}>{(sign.error as Error).message}</span>}
    </div>
  );
}

/** Where every developer's Claude Code and Qwen Code may send its code: each provider its
 *  machines can start (DeepSeek, Kimi, …), Anthropic's own and a custom
 *  address — all allowed until an admin turns one off, or a whole region. */
function Providers({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["coding-providers"], queryFn: api.codingProviders });
  const [off, setOff] = useState<Set<string>>(new Set());
  const [regions, setRegions] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (q.data) { setOff(new Set(q.data.off)); setRegions(new Set(q.data.regions_off)); }
  }, [q.data]);
  const save = useMutation({
    mutationFn: async () => {
      await api.setCodingProviders([...off].sort(), [...regions].sort(), q.data?.version);
      return { signed: await signAfterSave(canEdit) };
    },
    onSettled: (_d, e) => { if (saved(e)) void qc.invalidateQueries({ queryKey: ["coding-providers"] }); },
  });
  const d = q.data;
  const changed = !!d && ([...off].sort().join() !== [...d.off].sort().join()
    || [...regions].sort().join() !== [...d.regions_off].sort().join());
  const flip = (set: Set<string>, put: (s: Set<string>) => void, id: string) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id); else next.add(id);
    put(next);
  };
  const toggle = (id: string, isOff: boolean, onClick: () => void, label: string, disabled = false) => (
    <div className="flex gap-1" role="radiogroup" aria-label={label}>
      {(["allowed", "off"] as const).map((v) => {
        const on = (v === "off") === isOff;
        return (
          <button key={v} role="radio" aria-checked={on} disabled={!canEdit || disabled}
            data-testid={`${id}-${v}`} onClick={() => { if (!on) onClick(); }}
            style={btn({ fontSize: 13, padding: "3px 10px",
              color: on ? (v === "off" ? C.amber : C.green) : C.dim,
              borderColor: on ? (v === "off" ? C.amber : C.green) : C.line })}>
            {v === "off" ? "turned off" : v}
          </button>
        );
      })}
    </div>
  );
  return (
    <div data-testid="policy-providers">
      <h2 style={head}>Providers</h2>
      <div style={sub}>
        Where every developer's Claude Code and Qwen Code may send its code (Qwen Code's own sign-in is Qwen). Everything is allowed until you turn it off:
        a provider turned off is not offered in New session or as a tree's fallback, a session or job on it
        does not start, and a session someone starts on it by hand becomes an incident.
      </div>
      {q.isError && !d && <ReadFailed what="the team's providers" error={q.error} retry={() => void q.refetch()} />}
      {d && (
        <div style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12 }}>
          {d.regions.map((r, i) => (
            <div key={r.id} data-testid={`provider-region-${r.id}`} className="flex items-center gap-3 px-4 py-2 flex-wrap"
              style={{ borderTop: i ? `1px solid ${C.line}` : "none" }}>
              <span style={{ flex: 1, minWidth: 200, fontSize: 14, color: C.text }}>
                every <RegionBadge region={r.id as Region} testid="provider-region-badge" /> provider
              </span>
              {toggle(`region-${r.id}`, regions.has(r.id), () => flip(regions, setRegions, r.id), `${r.name} providers`)}
            </div>
          ))}
          {d.providers.map((p) => {
            const byRegion = !!p.region && regions.has(p.region);
            return (
              <div key={p.id} data-testid={`provider-${p.id}`} className="flex items-center gap-3 px-4 py-2 flex-wrap"
                style={{ borderTop: `1px solid ${C.line}` }}>
                <span className="flex items-center gap-2" style={{ flex: 1, minWidth: 200, fontSize: 14, color: C.text }}>
                  {p.name} <RegionBadge region={p.region} testid="provider-badge" />
                </span>
                {byRegion
                  ? <span style={{ fontFamily: SANS, fontSize: 13, color: C.amber }}>turned off with its region</span>
                  : toggle(`provider-${p.id}`, off.has(p.id), () => flip(off, setOff, p.id), p.name)}
              </div>
            );
          })}
        </div>
      )}
      {d && (
        <div className="mt-3 flex items-center gap-3 flex-wrap" style={{ fontFamily: SANS, fontSize: 13 }}>
          {canEdit ? (
            <button data-testid="providers-save" onClick={() => save.mutate()} disabled={!changed || save.isPending}
              style={btn({ color: changed ? C.text : C.dim, borderColor: changed ? C.steel : C.line, fontSize: 14, padding: "6px 14px" })}>
              {save.isPending ? "…" : "save for the team"}
            </button>
          ) : (
            <span style={{ color: C.dim }}>an owner or admin changes which providers the team may use</span>
          )}
          {d.by && <span style={{ color: C.dim }}>by {d.by} · {localTime(d.ts)}</span>}
          {save.isSuccess && !changed && <Saved signed={save.data.signed} admin={canEdit} />}
          {save.isError && <SaveError error={save.error} reset={save.reset} />}
        </div>
      )}
    </div>
  );
}
