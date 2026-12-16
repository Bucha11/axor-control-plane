// A call a rule refused, asked of its developer (routers/asks_api): the card a
// push opens (#/ask/<id>). The whole call, the rule, where its values came from
// — and the answers: Allow once (exactly this call, this session, once, for 15
// minutes), Refuse (a note with the reason), Pause (the session), Tell the
// agent… (a note), and Add to rules (what it was refused for — a host, a
// site, a path, a command — let through for the team from now on: an
// exception on Policy, where it is changed or removed). Allow once and Pause go sealed to the laptop when this
// browser is paired with it with control (pairedControl.ts) — no operator key;
// otherwise they are signed with this browser's operator key, as before. The
// hook could not wait for this: the agent was refused at once, and repeats the
// call when it is told it may.
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ChevronLeft, Loader2, TriangleAlert, XCircle } from "lucide-react";
import { AgentAvatar } from "../components/Look";
import MakeKeyAndSend, { needsKey } from "../components/MakeKeyAndSend";
import { api, ApiError } from "../api";
import type { AllowAsk as Ask } from "../api";
import * as opKey from "../opKey";
import { errorWords } from "../refusal";
import { navigate } from "../router";
import { useApp } from "../store";
import { C, MONO, btn, btnPrimary, btnSecondary, SANS } from "../theme";
import { useInbox } from "../needsYou";
import { sayInInbox } from "./Inbox";
import { AGENT_LABEL } from "./Sessions";
import { useNodeNames } from "../useNodeName";
import { sendToLaptop, usePairedSession } from "../pairedControl";
import { signAfterSave } from "../policySign";
import { useCanAdmin } from "../team";
import { swipeBack } from "../swipeBack";

const label: React.CSSProperties = {
  fontFamily: SANS, fontSize: 13, fontWeight: 600, color: C.dim, letterSpacing: "0.06em", margin: "18px 2px 6px",
  textTransform: "uppercase",
};
const link: React.CSSProperties = {
  background: "none", border: "none", padding: "6px 4px", cursor: "pointer", fontFamily: SANS, fontSize: 14,
};

const SOURCE_WORDS: Record<string, string> = {
  web: "a web page the session read", mcp: "an MCP tool's answer", file: "a file from outside",
  api: "an API's answer", child_agent: "another agent's output", memory: "the team's memory",
  provider_tool: "a provider's tool", unknown_external: "text from outside",
};

/** Where the call's values came from, in words. */
export function cameFrom(sources: string[]): string {
  if (!sources.length) return "the agent's own instructions — nothing from outside is in it";
  return "built from " + sources.map((s) => SOURCE_WORDS[s] ?? s).join(", ");
}

const RULES_WORDS: Record<string, string> = {
  host: "Always allow sending to this host", source: "Always trust pages from this site",
  path: "Always allow this path", command: "Always allow this command",
};

function shortCall(detail: string): string {
  const d = detail.split(/\s+/).join(" ");
  return d.length <= 60 ? d : `${d.slice(0, 44)} … ${d.slice(-12)}`;
}

function clock(ts: string | null): string {
  if (!ts) return "";
  const t = new Date(ts);
  return Number.isNaN(t.getTime()) ? "" : t.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export default function AllowAsk({ id }: { id: number }) {
  const qc = useQueryClient();
  // while it waits, polled: a team runner's ask has several people on call,
  // and one of them may answer first
  const q = useQuery({ queryKey: ["ask", id], queryFn: () => api.allowAsk(id), retry: false,
                       refetchInterval: (query) => (query.state.data?.status === "asked" ? 5_000 : false) });
  const myEmail = (useApp((s) => s.identityEmail) || "").toLowerCase();
  // canSign() is sync: it knows the key once it was read from IndexedDB
  const [canSign, setCanSign] = useState(false);
  const [open, setOpen] = useState<"" | "refuse" | "tell">("");
  const [text, setText] = useState("");
  const [said, setSaid] = useState("");
  // Add to rules: the value, as the person edits it (a * for a wildcard)
  const [rulesValue, setRulesValue] = useState<string | null>(null);
  const admin = useCanAdmin();
  const inbox = useInbox(false);
  const { name, describe } = useNodeNames();
  // the laptop this session runs on, when this browser drives it: answered there
  const paired = usePairedSession(q.data?.node_id);
  // a key this workspace does not hold (another account's, revoked) does not
  // sign; the paired laptop needs none, so the keys are not asked for then
  const ops = useQuery({ queryKey: ["operators"], queryFn: api.operators, retry: false, enabled: !paired });
  useEffect(() => {
    void opKey.load().then(() => {
      if (ops.data) opKey.knownHere(ops.data.operators);
      setCanSign(api.canSign());
    });
  }, [ops.data]);
  // after the answer: the next ask that waits, else back to the Inbox
  const next = (inbox.data?.asks ?? []).find((x) => x.id !== id);
  const done = (words: string, final = false) => {
    setSaid(words);
    if (final) sayInInbox(words[0].toUpperCase() + words.slice(1));
    setOpen("");
    setText("");
    void qc.invalidateQueries({ queryKey: ["ask", id] });
    void qc.invalidateQueries({ queryKey: ["inbox"] });
  };
  const allow = useMutation({
    mutationFn: async (a: Ask) => {
      if (!paired) return api.allowOnce(a);
      try {
        await sendToLaptop(paired.machineId, { type: "allow_once", session: paired.session.id, ask: a.id,
          tool: a.tool, args_hash: a.args_hash, detail: a.detail });
      } catch (e) {
        // the call stopped waiting (the agent went on, the session ended):
        // nothing to allow — off the Inbox, not an error to tap again
        if (!(e instanceof Error && /no refused call like this waits/.test(e.message))) throw e;
        await api.askGone(a);
        return { id: a.id, status: "gone", signed: false, paired: true };
      }
      // the laptop let it through: the plane is told, or the ask stays on the
      // Inbox and a second tap finds nothing waiting
      await api.askAllowedOnLaptop(a);
      return { id: a.id, status: "allowed", signed: false, paired: true };
    },
    onMutate: () => setSaid(""),
    onSuccess: (out) => done(out.status === "gone"
      ? "that call no longer waits on the laptop — nothing to allow, taken off the Inbox"
      : "paired" in out
      ? "allowed once from this device — the agent is told to repeat the call"
      : out.signed
      ? "allowed once, signed — the agent is told to repeat the call"
      : "allowed once, not signed — laptops connected with operator keys ignore it", true),
  });
  const answer = useMutation({
    mutationFn: ({ a, kind, words }: { a: Ask; kind: "refuse" | "tell"; words: string }) =>
      api.answerAsk(a, kind, words),
    onMutate: () => setSaid(""),
    onSuccess: (out) => done(out.status === "refused" ? "refused — the agent is told" : "sent to the agent",
      out.status === "refused"),
  });
  const toRules = useMutation({
    mutationFn: async ({ a, value }: { a: Ask; value: string }) => {
      // the call that waits now goes through too, when the laptop is paired
      if (paired && a.status === "asked") {
        await sendToLaptop(paired.machineId, { type: "allow_once", session: paired.session.id, ask: a.id,
          tool: a.tool, args_hash: a.args_hash, detail: a.detail }).catch(() => undefined);
      }
      await api.askToRules(a, value);
      // the laptops take the widened policy signed, or approved by this paired device
      const signed = await signAfterSave(admin).catch(() => false);
      if (paired && !signed) {
        const { payload } = await api.codingPolicyDocument();
        await sendToLaptop(paired.machineId, { type: "policy_approve", payload });
      }
    },
    onMutate: () => setSaid(""),
    onSuccess: () => {
      setRulesValue(null);
      void qc.invalidateQueries({ queryKey: ["coding-rules"] });
      done("added to the team's rules — change or remove it on Policy → Exceptions", true);
    },
  });
  const pause = useMutation({
    mutationFn: async (a: Ask) => {
      if (!paired) return api.pauseForAsk(a);
      await sendToLaptop(paired.machineId, { type: "hold", session: paired.session.id, state: "paused", ask: a.id });
    },
    onMutate: () => setSaid(""),
    onSuccess: () => done("paused — the agent waits until you resume it"),
  });
  const busy = allow.isPending || answer.isPending || pause.isPending || toRules.isPending;
  const failed = (allow.error ?? answer.error ?? pause.error ?? toRules.error) as Error | null;
  // someone else answered first: said as the card's state, not as an error
  const late = failed instanceof ApiError && failed.status === 409;
  useEffect(() => { if (late) void qc.invalidateQueries({ queryKey: ["ask", id] }); }, [late, qc, id]);
  // no key of this workspace here: said in one line, not the plane's 403
  const keyless = needsKey(allow.error) ? "allow" : needsKey(pause.error) ? "pause" : null;
  const err = late || keyless ? null : failed;

  if (q.isPending) {
    return (
      <div className="flex items-center gap-2" style={{ fontFamily: SANS, fontSize: 14, color: C.mut }}>
        <Loader2 size={13} className="animate-spin" /> loading…
      </div>
    );
  }
  if (q.isError) {
    return (
      <div role="alert" data-testid="ask-error" style={{ fontFamily: SANS, fontSize: 14, color: C.text }}>
        could not load this ask: {errorWords((q.error as Error).message)}
      </div>
    );
  }
  const a = q.data;
  const open_ = a.status === "asked";
  // answered by someone else while this card was open (a runner's on-call)
  const other = !!myEmail && !!a.answered_by && a.answered_by.toLowerCase() !== myEmail;
  const send = (kind: "refuse" | "tell") => {
    const t = text.trim();
    const words = kind === "refuse"
      ? `The developer refused \`${shortCall(a.detail)}\`${t ? `: ${t}` : " — do not run it; carry on another way."}`
      : t;
    if (words) answer.mutate({ a, kind, words });
  };

  // the profile's agent, else the one the node's id names, else "The agent"
  const agent = AGENT_LABEL[a.agent as keyof typeof AGENT_LABEL] ?? (a.agent || describe(a.node_id).agent || "The agent");
  // the plane says where by the node's id when it knows nothing better: said in words here
  const where = a.where === a.node_id ? name(a.node_id, a.title) : a.where;
  const asks = inbox.data?.asks ?? [];
  const at = asks.findIndex((x) => x.id === id);
  const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 12, minWidth: 0,
    fontFamily: SANS, fontSize: 14, padding: "5px 0" };
  const key: React.CSSProperties = { color: C.dim, width: 84, flex: "none" };
  return (
    <div data-testid="allow-ask" style={{ maxWidth: 640, margin: "0 auto" }} {...swipeBack(() => navigate("inbox"))}>
      <div className="flex items-center justify-between" style={{ marginBottom: 14 }}>
        <button onClick={() => navigate("inbox")} style={{ display: "flex", alignItems: "center", gap: 4,
          background: "none", border: "none", padding: "4px 0", cursor: "pointer", fontFamily: SANS, fontSize: 15,
          color: C.mut }}>
          <ChevronLeft size={20} /> Inbox
        </button>
        {open_ && at >= 0 && asks.length > 1 && (
          <span data-testid="ask-position" style={{ fontFamily: SANS, fontSize: 13, color: C.dim }}>
            {at + 1} of {asks.length}</span>
        )}
      </div>
      {open_ && (
        <span data-testid="ask-waits" style={{ display: "inline-block", fontFamily: SANS, fontSize: 13, fontWeight: 600,
          color: C.amber, background: "color-mix(in srgb, var(--axor-warning) 12%, transparent)", padding: "5px 10px", borderRadius: 999, marginBottom: 12 }}>
          {a.hold.paused ? "Agent paused · waiting for you" : "Waiting for you"}
        </span>
      )}
      <h1 style={{ fontSize: 26, lineHeight: 1.25, fontWeight: 700, letterSpacing: "-0.02em", margin: 0 }}>
        {open_ ? `${agent} wants to run this` : a.status === "allowed" ? "Allowed once"
          : a.status === "excepted" ? "Added to the rules"
          : a.status === "gone" ? "No longer waits" : "Refused"}
      </h1>

      {/* who asks and where, as drawn: the agent's card with the call in it */}
      <div style={{ marginTop: 16, background: C.panel, border: `1px solid ${C.line}`, borderRadius: 16 }}>
        <div className="flex items-center" style={{ gap: 12, padding: "12px 16px", borderBottom: "1px solid var(--axor-divider)" }}>
          <AgentAvatar agent={a.agent || describe(a.node_id).agent} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontFamily: SANS, fontSize: 14, fontWeight: 500, overflowWrap: "anywhere" }}>
              {agent} · {where}</div>
            <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut, marginTop: 1 }}>
              {a.ts ? `asked at ${clock(a.ts)}` : ""}</div>
          </div>
        </div>
        <div style={{ padding: "8px 16px 12px" }}>
          {a.runner && (
            <div style={row}><span style={key}>Runner</span>
              <span data-testid="ask-runner" style={{ overflowWrap: "anywhere", minWidth: 0 }}>
                team runner {a.runner}{a.asked_for ? ` · a job for ${a.asked_for}` : ""}</span></div>
          )}
          <div style={{ ...row, alignItems: "flex-start" }}><span style={{ ...key, paddingTop: 8 }}>Command</span>
            <pre data-testid="ask-command" style={{
              margin: 0, flex: 1, minWidth: 0, background: C.bg, border: "1px solid var(--axor-border)", borderRadius: 10,
              padding: "8px 10px", fontFamily: MONO, fontSize: 13, color: C.text, whiteSpace: "pre-wrap",
              overflowWrap: "anywhere" }}>{a.detail}</pre>
          </div>
        </div>
      </div>

      {/* Policy check: each line says what it checked, by an icon and words, not by colour alone */}
      <div data-testid="ask-policy-check" style={{ marginTop: 14, background: "color-mix(in srgb, var(--axor-danger) 8%, transparent)",
        border: "1px solid color-mix(in srgb, var(--axor-danger) 25%, transparent)", borderRadius: 16, padding: "14px 16px",
        fontFamily: SANS }}>
        <div style={{ fontSize: 14, fontWeight: 600 }}>Policy check</div>
        <div className="flex items-start" style={{ gap: 10, marginTop: 8 }}>
          <XCircle size={18} aria-label="refused by" style={{ color: C.red, flex: "none", marginTop: 2 }} />
          <div data-testid="ask-rule" style={{ fontSize: 14, color: C.text, lineHeight: 1.5, minWidth: 0 }}>
            {a.rule_what ? a.rule_what.charAt(0).toUpperCase() + a.rule_what.slice(1) : a.rule}
            {/* the team's own rule: its name is in rule_what (axor_wrap.agents.own_rules) */}
            {a.rule !== "own_rule" && <>{" "}<span style={{ fontFamily: SANS, fontSize: 13, color: C.dim }}>({a.rule})</span></>}
          </div>
        </div>
        <div className="flex items-start" style={{ gap: 10, marginTop: 6 }}>
          {a.sources.length
            ? <TriangleAlert size={18} aria-label="from outside" style={{ color: C.amber, flex: "none", marginTop: 2 }} />
            : <CheckCircle2 size={18} aria-label="nothing from outside" style={{ color: C.green, flex: "none", marginTop: 2 }} />}
          <div data-testid="ask-source" style={{ fontSize: 14, color: a.sources.length ? C.text : C.mut, lineHeight: 1.5, minWidth: 0 }}>
            {cameFrom(a.sources)}
          </div>
        </div>
      </div>

      {!open_ && (
        <div data-testid="ask-answered" style={{ fontFamily: SANS, fontSize: 14, color: C.mut, marginTop: 16 }}>
          {other ? `already answered by ${a.answered_by}: ` : ""}
          {a.status === "allowed"
            ? `allowed once${a.expires_ts ? ` until ${clock(a.expires_ts)}` : ""}`
            : a.status === "excepted" ? "let through for the team from now on"
            : a.status === "gone" ? "its call no longer waited on the laptop — taken off" : "refused"}{!other && a.answered_by ? ` by ${a.answered_by}` : ""}
        </div>
      )}

      {open_ && (
        <>
          <div className="flex flex-col" style={{ gap: 10, marginTop: 28 }}>
            <button data-testid="ask-refuse" disabled={busy} onClick={() => setOpen(open === "refuse" ? "" : "refuse")}
              style={btnPrimary({ minHeight: 50, fontSize: 16 })}>Refuse</button>
            <button data-testid="ask-allow" disabled={busy} onClick={() => allow.mutate(a)}
              style={btnSecondary({ minHeight: 50, fontSize: 16 })}>Allow once</button>
          </div>
          <div className="flex justify-center" style={{ gap: 20, marginTop: 6 }}>
            <button data-testid="ask-tell" disabled={busy} onClick={() => setOpen(open === "tell" ? "" : "tell")}
              style={{ ...link, color: C.steel }}>Tell the agent…</button>
            <button data-testid="ask-pause" disabled={busy || a.hold.paused} onClick={() => pause.mutate(a)}
              style={{ ...link, color: C.mut }}>{a.hold.paused ? "Paused" : "Pause session"}</button>
          </div>
          {open && (
            <div className="flex flex-col" style={{ gap: 8, marginTop: 10 }}>
              <textarea data-testid="ask-text" value={text} onChange={(e) => setText(e.target.value)} rows={3}
                placeholder={open === "refuse" ? "why (optional)" : "what the agent should know"}
                style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, color: C.text,
                  fontSize: 15, padding: "10px 12px", width: "100%", boxSizing: "border-box" }} />
              <button data-testid="ask-send" disabled={busy || (open === "tell" && !text.trim())}
                onClick={() => send(open)} style={btnPrimary({ alignSelf: "flex-start" })}>
                {open === "refuse" ? "Refuse" : "Send to the agent"}
              </button>
            </div>
          )}
          <div data-testid="ask-sign-note" style={{ fontFamily: SANS, fontSize: 13, color: C.dim, lineHeight: 1.5, marginTop: 10 }}>
            {paired
              ? `Allow once lets exactly this call through, in this session, once, for 15 minutes — sent to ${paired.host || "the laptop"}, which this device is paired with.`
              : canSign
              ? "Allow once lets exactly this call through, in this session, once, for 15 minutes — signed with this browser's operator key."
              : "This browser has no operator key: the allow goes unsigned, and laptops connected with operator keys ignore it. Make one in Settings → workspace → operator keys."}
          </div>
        </>
      )}

      {a.always && (
        <div data-testid="ask-rules" style={{ marginTop: 14, fontFamily: SANS, fontSize: 14 }}>
          {a.always.allowed ? (
            <div style={{ color: C.mut }}>
              In the team's rules: <code style={{ fontFamily: MONO }}>{a.always.value}</code>{" "}
              <button data-testid="ask-rules-open" onClick={() => navigate("policy")} style={{ ...link, color: C.steel }}>
                change or remove on Policy →</button>
            </div>
          ) : rulesValue === null ? (
            <button data-testid="ask-rules-add" disabled={busy} onClick={() => setRulesValue(a.always!.value)}
              style={btnSecondary({ width: "100%", minHeight: 46 })}>{RULES_WORDS[a.always.kind]}…</button>
          ) : (
            <div className="flex flex-col" style={{ gap: 8 }}>
              <div style={{ color: C.mut, lineHeight: 1.5 }}>
                {RULES_WORDS[a.always.kind]} — for the team, from now on. Edit it first if you like
                {a.always.kind === "path" || a.always.kind === "command" ? " (* matches anything)" : ""};
                it goes on Policy → Exceptions, where you change or remove it.
              </div>
              <input data-testid="ask-rules-value" value={rulesValue} onChange={(e) => setRulesValue(e.target.value)}
                style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 10, color: C.text,
                  fontFamily: MONO, fontSize: 14, padding: "10px 12px", width: "100%", boxSizing: "border-box" }} />
              <div className="flex" style={{ gap: 10 }}>
                <button data-testid="ask-rules-save" disabled={busy || !rulesValue.trim()}
                  onClick={() => toRules.mutate({ a, value: rulesValue.trim() })}
                  style={btnPrimary({ flex: 1 })}>{toRules.isPending ? "adding…" : "Add to rules"}</button>
                <button onClick={() => setRulesValue(null)} disabled={busy} style={{ ...link, color: C.mut }}>cancel</button>
              </div>
            </div>
          )}
        </div>
      )}

      {said && (
        <div role="status" data-testid="ask-said" style={{ fontFamily: SANS, fontSize: 14, color: C.text, marginTop: 12 }}>
          {said}
        </div>
      )}
      {err && (
        <div role="alert" style={{ fontFamily: SANS, fontSize: 13, color: C.red, marginTop: 8 }}>
          {errorWords(err.message)}
        </div>
      )}
      {open_ && keyless && (
        <div role="alert" data-testid="ask-no-key" style={{ fontFamily: SANS, fontSize: 13, color: C.amber, marginTop: 8 }}>
          {`This browser has no operator key of this workspace yet.`}
          <div><MakeKeyAndSend what="" label={`make this browser's operator key and ${keyless}`}
            send={() => { setCanSign(api.canSign()); (keyless === "allow" ? allow : pause).mutate(a); }} /></div>
        </div>
      )}
      {!open_ ? (
        <button data-testid="ask-next" onClick={() => navigate(next ? `ask/${next.id}` : "inbox")}
          style={btnPrimary({ marginTop: 20, width: "100%" })}>
          {next ? "Next question →" : "Back to Inbox"}
        </button>
      ) : null}
    </div>
  );
}
