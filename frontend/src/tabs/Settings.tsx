// Settings — the "loud elsewhere" companion to quiet-until-wrong (spec section
// 16) plus connection and license. Notifications emit-and-route (webhook), with
// the dead-letter log surfaced honestly; a notification system that fails
// silently is worse than none.
import { workerState } from "../components/MachinePicker";
import { askConfirm } from "../components/Ask";
import { LockToggle } from "../lock/AppLock";
import { PushSettings } from "../components/PushSettings";
import { useEffect, useRef, useState } from "react";
import { track } from "../funnel";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, Building2, Check, Copy, CreditCard, GraduationCap, KeyRound, Laptop, Loader2, Plug, ScrollText, Server, Shield, Trash2, Upload, type LucideIcon } from "lucide-react";
import { api, BillingReport, BillingStatement, type Capability, type GitHubHook, type Permissions } from "../api";
import { useSwitchWorkspace } from "../workspaces";
import { useCanAdmin, useHasScope, useHasScopeKnown, useVaultReadable } from "../team";
import RoleNote from "../components/RoleNote";
import {
  IdentityError, emailAvailable, forgotPassword, here, login, oauthProviders,
  oauthStartUrl, signup, signupAvailable, ssoDiscover, ssoStartUrl, type OAuthProvider,
  type WorkspaceChoice,
} from "../identity";
import { navigate } from "../router";
import { goSignIn } from "../components/SignIn";
import { MODE_LABEL, isGuestToken, useApp, type ThemeMode } from "../store";
import { C, MONO, btn, btnPrimary, SANS } from "../theme";
import * as opKey from "../opKey";
import { signOut } from "../signOut";
import Coach from "../components/Coach";
import ToolCredentials from "../components/ToolCredentials";
import AuditTrail from "../components/AuditTrail";
import { useStartTour } from "../components/Tour";
import { errorWords } from "../refusal";
import { useOneAtATime } from "../oneAtATime";
import { localDate, localTime } from "../time";
import { SetupSteps, WhereToPaste, setupCommand, setupSteps, shortened, useSetupOs } from "../components/SetupCommand";
import { MachineCommand } from "../components/MachineCommand";
import SetupOnLaptop, { useOnPhone } from "../components/SetupOnLaptop";
import { defaultDeviceLabel, platformWord } from "../deviceLabel";
import MachineAccounts, { MachineCard } from "../components/MachineAccounts";
import { inviteDevices } from "../remoteStore";
import { sealForRunner } from "../runnerSeal";
import Busy from "../components/Busy";

// Every trigger the backend emits, in words, and for whom. A trigger that fires
// and cannot be subscribed to is a notification nobody receives — which is how
// `license_expiring` and `behavioral_drift` sat here, emitted and unreachable.
type Journey = "coding" | "production" | "both";
const TRIGGERS: { id: string; label: string; for: Journey[] }[] = [
  { id: "evidence_run", label: "an agent said something its own run contradicts — a tool result it made up, tests it said passed",
    for: ["coding", "production", "both"] },
  { id: "dangerous_let_through", label: "a dangerous call went through — it deleted something, or ran, sent or wrote what outside text said",
    for: ["coding", "production", "both"] },
  { id: "would_refuse", label: "a call the rules would refuse went through, because enforcement is off (observe mode)",
    for: ["coding", "production", "both"] },
  { id: "refused", label: "the rules refused a call — an attack stopped, or normal work a rule blocks",
    for: ["coding", "production", "both"] },
  { id: "memory_worse", label: "agents did worse after the team memory changed", for: ["coding", "both"] },
  { id: "setup_health_worse", label: "a context health check came out worse than the last one", for: ["coding", "both"] },
  { id: "level_transition_up", label: "an agent was restricted further (its level went up)", for: ["production", "both"] },
  { id: "behavioral_drift", label: "an agent's behaviour drifted (its health check)", for: ["production", "both"] },
  { id: "heat_threshold", label: "something an agent touched is getting suspicious across sessions (sentinel)", for: ["production", "both"] },
  { id: "node_stale", label: "an agent stopped reporting", for: ["production", "both"] },
  { id: "mcp_drift", label: "an MCP server changed a tool, or added one — it waits for your approval", for: ["production", "both"] },
  { id: "regression_failed", label: "a policy change breaks a case you kept (scheduled check)", for: ["production", "both"] },
  { id: "license_expiring", label: "the license is about to expire (30, 14, 7, 3, 1 days before)", for: ["coding", "production", "both"] },
];

const KEY_SCOPES = ["read", "ingest", "operate", "admin"];

export const INPUT_STYLE = {
  background: C.bg, border: `1px solid ${C.line}`, borderRadius: 5, color: C.text,
  fontFamily: MONO, fontSize: 14, padding: "7px 9px", outline: "none", width: "100%",
} as const;

/** Sign in with the shared axor-identity service. On success the access token
 * becomes the bearer (renewed transparently on expiry via api.af); operators
 * who prefer a static token can still paste one below. */
// The signed-in human's organization: which orgs they belong to (from the
// identity service's /v1/me, which also proves the session is still live) and,
// for an admin, adding an existing user to the active org.
/** The signed-in address is not confirmed, and could be: the identity
 * service sends mail. Inviting and paying by card wait for it. */
export function useUnconfirmed(enabled = true): boolean {
  const me = useQuery({ queryKey: ["identity-me"], queryFn: api.identityMe, enabled });
  const [canMail, setCanMail] = useState(false);
  useEffect(() => { if (enabled) void emailAvailable().then(setCanMail); }, [enabled]);
  return canMail && me.data?.user.email_verified === false;
}

/** "Address not confirmed · resend" — shown only while it is not, and only
 * where the identity service sends mail. */
export function EmailStatus({ text = "e-mail not confirmed — confirm it to invite people, pay by card and get alert mail",
  testId = "email-unverified" }: { text?: string; testId?: string } = {}) {
  const unconfirmed = useUnconfirmed();
  const resend = useMutation({ mutationFn: () => api.resendVerification(here()) });
  const resendOnce = useOneAtATime(resend);  // a double-click sent two links (QA-069)
  if (!unconfirmed) return null;
  return (
    <div className="flex items-center gap-2 mb-2 flex-wrap" data-testid={testId}
      style={{ fontFamily: SANS, fontSize: 13, color: C.amber }}>
      {text}
      {resend.isSuccess ? (
        <span style={{ color: C.green }}>· link sent to {resend.data.sent_to}</span>
      ) : (
        <button onClick={() => resendOnce()} disabled={resend.isPending}
          style={btn({ color: C.mut, fontSize: 12, padding: "2px 8px", whiteSpace: "nowrap" })}>
          {resend.isPending ? "…" : "resend link"}
        </button>
      )}
      {resend.isError && <span style={{ color: C.red }}>{(resend.error as Error).message}</span>}
    </div>
  );
}

/** The workspace, and — on the Settings page — everything run on it: the team,
 *  who may, single sign-on, SCIM, sessions and keys. `compact` is the header's
 *  account menu, which says which workspace this is and points there: the
 *  whole of it in a 300px popover ran off the bottom of the screen. */
function OrgMembers({ compact = false, onDone }: { compact?: boolean; onDone?: () => void }) {
  const me = useQuery({ queryKey: ["identity-me"], queryFn: api.identityMe });
  // the same sign-in, moved: no password again (identity /v1/switch)
  const switchTo = useSwitchWorkspace(onDone);
  if (me.isPending) return null;
  if (me.isError) {
    return (
      <div className="mb-3" style={{ fontFamily: SANS, fontSize: 13, color: C.red }}>
        cannot read your organization: {(me.error as Error).message}
      </div>
    );
  }
  const d = me.data;
  const active = d.memberships.find((m) => m.org_id === d.active_org);
  const isAdmin = d.role === "admin" || d.role === "owner";
  return (
    <div className="mb-3" style={{ fontFamily: SANS, fontSize: 13, color: C.mut, display: "flex", flexDirection: "column", gap: 6 }}>
      <div>
        workspace <span style={{ color: C.text }}>{active?.name ?? d.active_org}</span>{" "}
        <span data-testid="workspace-id" title="a license is issued to this id: give it when you buy one"
          style={{ color: C.dim }}>({d.active_org})</span> · you are{" "}
        <span style={{ color: C.text }}>{d.role}</span>
      </div>
      {d.memberships.length > 1 && (
        <div data-testid="workspace-switch" className="flex items-center gap-2 flex-wrap" style={{ color: C.dim }}>
          <span>also in</span>
          {d.memberships.filter((m) => m.org_id !== d.active_org).map((m) => (
            <button key={m.org_id} type="button" disabled={switchTo.isPending}
              onClick={() => switchTo.mutate(m.org_id)}
              title={`switch to ${m.name} — you are ${m.role} there`}
              style={btn({ color: C.steel, fontSize: 12, padding: "2px 8px", whiteSpace: "nowrap" })}>
              switch to {m.name} <span style={{ color: C.dim }}>· {m.role}</span>
            </button>
          ))}
          {switchTo.isPending && <Loader2 size={12} className="animate-spin" aria-label="switching" />}
          {switchTo.isError && (
            <span role="alert" style={{ color: C.red }}>{(switchTo.error as Error).message}</span>
          )}
        </div>
      )}
      {compact ? (
        <button data-testid="manage-workspace"
          onClick={() => { navigate("settings", { tab: "workspace" }); onDone?.(); }}
          style={{ ...btn({ color: C.steel, fontSize: 13, padding: "5px 10px" }), alignSelf: "flex-start" }}>
          {isAdmin ? "manage the workspace in Settings →" : "the team in Settings →"}
        </button>
      ) : (
      <>
      <Team orgId={d.active_org} isAdmin={isAdmin} />
      <WhoMay orgId={d.active_org} isAdmin={isAdmin} />
      {isAdmin && <SingleSignOn orgId={d.active_org} />}
      {isAdmin && <Provisioning orgId={d.active_org} />}
      {isAdmin && <Sessions orgId={d.active_org} />}
      {isAdmin && <BusinessAdds orgId={d.active_org} />}
      {isAdmin && <MachineIds />}
      {isAdmin && <OperatorKeys />}
      </>
      )}
    </div>
  );
}


/** Operator keys — advanced, so folded. The private half is made in a browser
 *  (WebCrypto, non-extractable) and never leaves; the plane keeps the public
 *  half. A machine trusts the keys `axor-wrap connect` pinned — since 0.4.7
 *  every key the plane lists at that moment (GET /v1/coding/operator-keys),
 *  or the ones given with --operator-key — and any key a key it trusts
 *  vouched for. So a key made later reaches the machines connected before it
 *  by one vouch, not by every machine reconnecting. */
function OperatorKeys() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["operators"], queryFn: api.operators, retry: false });
  const mine = useQuery({ queryKey: ["op-key-local"], queryFn: () => opKey.load() });
  const can = useQuery({ queryKey: ["op-key-supported"], queryFn: () => opKey.supported() });
  const done = () => {
    void qc.invalidateQueries({ queryKey: ["operators"] });
    void qc.invalidateQueries({ queryKey: ["op-key-local"] });
    void qc.invalidateQueries({ queryKey: ["operator-keys"] });
  };
  const make = useMutation({ mutationFn: () => api.registerOperatorKey(defaultDeviceLabel()), onSuccess: done });
  const makeOnce = useOneAtATime(make);
  const vouch = useMutation({ mutationFn: api.endorseOperatorKey, onSuccess: done });
  const revoke = useMutation({ mutationFn: api.revokeOperatorKey, onSuccess: done });
  const forget = useMutation({ mutationFn: () => opKey.forget(), onSuccess: done });
  const all = list.data?.operators ?? [];
  const keys = all.filter((k) => !k.revoked_ts);
  // a vouch from a key since revoked vouches for nothing (QA-173)
  const revokedIds = new Set(all.filter((k) => k.revoked_ts).map((k) => k.operator_id));
  const vouched = (k: { endorsement?: { operator: string } | null }) =>
    !!k.endorsement && !revokedIds.has(k.endorsement.operator);
  // a key by its person, not its id
  const whose = (id: string) => all.find((k) => k.operator_id === id)?.email || id.split("#")[0];
  const local = mine.data;
  const localId = local?.operatorId ?? null;
  const registered = !!localId && keys.some((k) => k.operator_id === localId);
  const fp = (h: string) => h.slice(0, 16).replace(/(.{4})(?=.)/g, "$1 ");
  const err = (make.error ?? vouch.error ?? revoke.error) as Error | null;
  const small = { ...btn({ fontSize: 12, padding: "1px 8px" }), color: C.dim };
  return (
    <details data-testid="operator-keys" className="mt-3">
      {/* one name, the one a refused command points to (QA-083) */}
      <summary data-testid="op-keys-open" style={{ cursor: "pointer", color: C.mut }}>
        advanced: operator keys{keys.length ? ` · ${keys.length}` : ""}
      </summary>
      <div className="flex flex-col" style={{ gap: 8, marginTop: 6 }}>
        <div style={{ color: C.dim, fontSize: 12, lineHeight: 1.6 }}>
          with operator keys, pause, stop and the team&apos;s rules reach your agents&apos; machines only when signed
          by a key kept in an operator&apos;s browser — someone who gets into this workspace cannot steer them without one.
        </div>
        {registered ? null : can.data === false ? (
          <div style={{ color: C.amber }}>this browser cannot make Ed25519 keys — use a current Chrome, Edge, Firefox or Safari</div>
        ) : (
          <button data-testid="op-key-make" onClick={() => makeOnce()} disabled={make.isPending}
            style={{ ...btn({ fontSize: 13, padding: "4px 10px", color: C.text }), alignSelf: "flex-start" }}>
            {make.isPending ? "…" : "make a key in this browser"}
          </button>
        )}
        {keys.map((k) => {
          const own = k.operator_id === localId;
          const made = localDate(k.created_ts);
          return (
            <div key={k.operator_id} data-testid="op-key" title={k.operator_id}
              style={{ borderTop: `1px solid ${C.line}`, paddingTop: 6, lineHeight: 1.6 }}>
              <div className="flex gap-2 items-start">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ color: C.text, overflowWrap: "anywhere" }}>{k.email || whose(k.operator_id)}</span>
                  {own && <span data-testid="op-key-mine" style={{ color: C.green }}> · this browser</span>}
                  <div style={{ color: C.dim, fontSize: 12 }}>
                    {[platformWord(k.label), made && `made ${made}`].filter(Boolean).map((w) => `${w} · `)}
                    <span style={{ whiteSpace: "nowrap" }}>{fp(k.pubkey)}</span>
                  </div>
                </div>
                <button data-testid="op-key-revoke" style={small}
                  onClick={async () => {
                    if (await askConfirm(`Revoke ${k.email || whose(k.operator_id)}'s key${made ? ` made ${made}` : ""}? Machines stop trusting it.`)) {
                      revoke.mutate(k.operator_id);
                    }
                  }} disabled={revoke.isPending}>
                  {revoke.isPending && revoke.variables === k.operator_id ? "revoking…" : "revoke"}</button>
              </div>
              {/* which machines trust it: connect pins the keys the plane lists
                  when it runs (axor-wrap 0.4.7), and a vouch from a key a
                  machine trusts reaches the rest */}
              <div data-testid="op-key-trust" className="flex gap-2 items-center flex-wrap"
                style={{ color: C.mut, fontSize: 12 }}>
                {vouched(k) ? (
                  <span>{whose(k.endorsement!.operator)} vouched for it — every machine that trusts their key trusts this one</span>
                ) : (
                  <span>
                    {k.endorsement && (
                      <span data-testid="op-key-vouch-revoked">
                        {whose(k.endorsement.operator)} vouched for it, but their key was revoked, so that no longer counts.{" "}
                      </span>
                    )}
                    machines connected{made ? ` after ${made}` : " since it was made"} trust it; ones connected
                    earlier do once a key they trust vouches for it
                  </span>
                )}
                {registered && !own && !vouched(k) && (
                  <button data-testid="op-key-vouch" onClick={() => vouch.mutate(k)} disabled={vouch.isPending}
                    style={btn({ fontSize: 12, padding: "1px 8px", color: C.green })}>vouch for it</button>
                )}
              </div>
            </div>
          );
        })}
        {local && !registered && localId && (
          <button onClick={() => forget.mutate()} style={{ ...small, alignSelf: "flex-start" }}>
            forget the revoked key in this browser
          </button>
        )}
        {err && <div style={{ color: C.red }}>{err.message}</div>}
      </div>
    </details>
  );
}

/** Whose machine is whose. A worker machine is its key's person (QA-504). A
 *  laptop's coding sessions carry an opaque developer id (a hash of its git
 *  address): the first person whose own key reports it is bound to it, so
 *  their sessions on a team key stay theirs; a second claim disputes it —
 *  settled here. The ids stay in a tooltip, for support. */
function MachineIds() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["identities"], queryFn: api.identities, retry: false });
  const set = useMutation({
    mutationFn: ({ id, email }: { id: string; email: string | null }) => api.setIdentity(id, email),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["identities"] }),
  });
  const rows = q.data?.identities ?? [];
  const workers = q.data?.machines ?? [];
  if (!rows.length && !workers.length) return null;
  const row = { padding: "4px 0", borderTop: `1px solid ${C.line}` } as const;
  const small = btn({ fontSize: 12, padding: "1px 8px" });
  return (
    <div data-testid="machine-ids" className="mt-3">
      <div style={{ color: C.dim, letterSpacing: "0.08em", fontSize: 12, marginBottom: 4 }}>MACHINES AND THEIR PEOPLE</div>
      {workers.map((m) => (
        <div key={m.machine_id} data-testid="machine-worker" title={m.machine_id}
          className="flex gap-2 items-center flex-wrap" style={row}>
          <span aria-label={m.online ? "on" : "off"} title={m.online ? "on" : "off"}
            style={{ color: m.online ? C.green : C.dim }}>{m.online ? "●" : "○"}</span>
          <span style={{ color: C.text }}>{m.host || "a machine"}</span>
          {m.repo_label && <span style={{ color: C.dim }}>{m.repo_label}</span>}
          <span style={{ marginLeft: "auto", overflowWrap: "anywhere" }}>{m.email || "the workspace's operator"}</span>
        </div>
      ))}
      {rows.length > 0 && (
        <div style={{ color: C.dim, fontSize: 12, margin: "8px 0 2px" }}>
          coding sessions from laptops count as theirs:
        </div>
      )}
      {rows.map((r) => (
        <div key={r.developer_id} data-testid="machine-id" title={r.developer_id}
          className="flex gap-2 items-start" style={row}>
          <div style={{ flex: 1, minWidth: 0 }}>
            {r.disputed_by ? (
              <span style={{ color: C.amber, overflowWrap: "anywhere" }}>{r.email} or {r.disputed_by}?</span>
            ) : (
              <span style={{ color: C.text, overflowWrap: "anywhere" }}>{r.email}</span>
            )}
            <div style={{ color: C.dim, fontSize: 12 }}>
              {r.disputed_by ? "both reported this laptop's sessions — whose is it?" : `a laptop, matched ${localDate(r.ts)}`}
            </div>
            {r.disputed_by && (
              <div className="flex gap-2 flex-wrap mt-1">
                {[r.email, r.disputed_by].map((e) => (
                  <button key={e} onClick={() => set.mutate({ id: r.developer_id, email: e })} disabled={set.isPending}
                    style={small}><Busy on={set.isPending && set.variables?.id === r.developer_id && set.variables.email === e} /> it&apos;s {e}</button>
                ))}
              </div>
            )}
          </div>
          <button onClick={() => set.mutate({ id: r.developer_id, email: null })} disabled={set.isPending}
            style={{ ...small, color: C.dim }}>
            {set.isPending && set.variables?.id === r.developer_id && set.variables.email === null ? "unbinding…" : "unbind"}</button>
        </div>
      ))}
    </div>
  );
}

/** Provisioning (SCIM 2.0): the workspace's identity provider creates people
 *  here and takes them away — out of the workspace, their sessions ended. */
/** How long a sign-in lasts (Business), and ending everyone's at once (any
 *  plan: a lost laptop is not a premium problem). */
function Sessions({ orgId }: { orgId: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["session-policy", orgId], queryFn: () => api.sessionPolicy(orgId), retry: false });
  const set = useMutation({
    mutationFn: (hours: number | null) => api.setSessionPolicy(orgId, hours),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["session-policy", orgId] }),
  });
  const end = useMutation({ mutationFn: () => api.endSessions(orgId) });
  const d = q.data;
  if (!d) return null;
  const field = { background: C.bg, border: `1px solid ${C.line}`, borderRadius: 4, color: C.text,
                  fontFamily: SANS, fontSize: 13, padding: "2px 6px" } as const;
  const days = (h: number) => (h % 24 === 0 ? `${h / 24} day${h === 24 ? "" : "s"}` : `${h} hours`);
  return (
    <div data-testid="sessions" className="mt-3" style={{ lineHeight: 1.7 }}>
      <div style={{ color: C.dim, letterSpacing: "0.08em", fontSize: 12, marginBottom: 4 }}>SIGN-INS</div>
      <div className="flex gap-2 items-center flex-wrap">
        <span>everyone signs in again after</span>
        {d.plan_ok ? (
          <select value={d.hours ?? ""} aria-label="sign in again after" style={field} data-testid="session-hours"
            disabled={set.isPending}
            onChange={(e) => set.mutate(e.target.value ? Number(e.target.value) : null)}>
            <option value="">{days(d.deployment_hours)} (this deployment&apos;s)</option>
            {[8, 12, 24, 72, 168, 336].filter((h) => h < d.deployment_hours)
              .map((h) => <option key={h} value={h}>{days(h)}</option>)}
          </select>
        ) : (
          // a shorter limit is the Business plan's: said once, in BusinessAdds
          <span style={{ color: C.text }}>{days(d.deployment_hours)}</span>
        )}
      </div>
      <div className="flex gap-3 items-center flex-wrap mt-1">
        <button data-testid="sessions-end" disabled={end.isPending}
          onClick={async () => { if (await askConfirm("Sign everyone out of this workspace? You stay signed in.")) end.mutate(); }}
          style={btn({ fontSize: 13, padding: "4px 10px", color: C.text })}>
          sign everyone else out
        </button>
        {end.data && (
          <span data-testid="sessions-ended" style={{ color: C.dim }}>
            {end.data.ended === 0 ? "nobody else was signed in"
              : `${end.data.ended} ${end.data.ended === 1 ? "person" : "people"} signed out`}
            {/* the revocation feed ends open pages in seconds now, not when
                their access token expires (QA-487, QA-324) */}
            {end.data.ended > 0 && " — pages already open, your own other browsers too, stop within seconds"}
          </span>
        )}
        {(set.isError || end.isError) && (
          <span style={{ color: C.red }}>{errorWords(((set.error ?? end.error) as Error).message)}</span>
        )}
      </div>
    </div>
  );
}

/** What the Business plan adds to this page, in one line with one link — in
 *  place of an upsell under each of single sign-on, provisioning and sign-ins.
 *  On the plan the line goes and each shows its real controls. */
function BusinessAdds({ orgId }: { orgId: string }) {
  const sso = useQuery({ queryKey: ["sso", orgId], queryFn: () => api.sso(orgId), retry: false });
  const scim = useQuery({ queryKey: ["scim", orgId], queryFn: () => api.scim(orgId), retry: false });
  const sessions = useQuery({ queryKey: ["session-policy", orgId], queryFn: () => api.sessionPolicy(orgId), retry: false });
  const adds = [
    sso.data?.available && sso.data.plan_ok === false && !sso.data.configured && "single sign-on",
    scim.data?.available && !scim.data.plan_ok && "provisioning from your identity provider",
    sessions.data && !sessions.data.plan_ok && "a shorter sign-in limit",
  ].filter((w): w is string => !!w);
  if (!adds.length) return null;
  const words = adds.length === 1 ? adds[0] : `${adds.slice(0, -1).join(", ")} and ${adds[adds.length - 1]}`;
  return (
    <div data-testid="business-adds" className="mt-3" style={{ color: C.dim, lineHeight: 1.6 }}>
      the Business plan adds {words} —{" "}
      <a href="#/pricing?for=coding" style={{ color: C.steel }}>see the plan</a>
    </div>
  );
}

function Provisioning({ orgId }: { orgId: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["scim", orgId], queryFn: () => api.scim(orgId), retry: false });
  const [made, setMade] = useState<string | null>(null);
  const make = useMutation({
    mutationFn: () => api.scimToken(orgId),
    onSuccess: (r) => { setMade(r.token); void qc.invalidateQueries({ queryKey: ["scim", orgId] }); },
  });
  const makeOnce = useOneAtATime(make);
  const revoke = useMutation({
    mutationFn: () => api.revokeScim(orgId),
    onSuccess: () => { setMade(null); void qc.invalidateQueries({ queryKey: ["scim", orgId] }); },
  });
  const groups = useQuery({ queryKey: ["scim-groups", orgId], queryFn: () => api.scimGroups(orgId),
                            retry: false, enabled: !!q.data?.enabled });
  const mapGroup = useMutation({
    mutationFn: ({ id, role }: { id: string; role: string }) => api.mapScimGroup(orgId, id, role),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["scim-groups", orgId] });
      void qc.invalidateQueries({ queryKey: ["org-members", orgId] });
    },
  });
  const d = q.data;
  // off the plan, BusinessAdds says what it adds
  if (!d || !d.available || !d.plan_ok) return null;
  const link = { background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS, fontSize: 13 } as const;
  return (
    <div data-testid="scim" className="mt-3">
      <div style={{ color: C.dim, letterSpacing: "0.08em", fontSize: 12, marginBottom: 4 }}>PROVISIONING (SCIM)</div>
      <div style={{ lineHeight: 1.7 }}>
        <div>
          SCIM base URL <span data-testid="scim-base" style={{ color: C.text }}>{d.base_url}</span>
          {d.enabled
            ? <span style={{ color: C.dim }}> · token since {localDate(d.created_ts)}
                {d.last_used_ts ? `, last used ${localTime(d.last_used_ts)}` : ", not used yet"}</span>
            : <span style={{ color: C.dim }}> · no token yet</span>}
        </div>
        <div style={{ color: C.dim, fontSize: 12 }}>
          your provider creates people here and deactivates them: they leave the workspace and their
          sessions end. Roles stay yours to set here.
        </div>
        {made && (
          <div data-testid="scim-token" className="mt-1 p-2" style={{ background: C.panel2, border: `1px solid ${C.line}`, borderRadius: 5 }}>
            <div style={{ color: C.mut }}>give your provider this token — it is shown once:</div>
            <div style={{ color: C.green, wordBreak: "break-all" }}>{made}</div>
          </div>
        )}
        <div className="flex gap-3">
          <button data-testid="scim-make" disabled={make.isPending} style={{ ...link, color: C.steel }}
            onClick={async () => { if (!d.enabled || await askConfirm("Make a new token? The one your provider has stops working.")) makeOnce(); }}>
            {d.enabled ? "make a new token" : "make a token"}
          </button>
          {d.enabled && (
            <button style={{ ...link, color: C.dim }} disabled={revoke.isPending}
              onClick={async () => { if (await askConfirm("Turn provisioning off? The provider's token stops working.")) revoke.mutate(); }}>
              turn off
            </button>
          )}
        </div>
        {(groups.data?.groups ?? []).length > 0 && (
          <div className="mt-2" data-testid="scim-groups">
            <div style={{ color: C.dim, fontSize: 12 }}>
              your provider&apos;s groups — map one to a role and its people get it (the highest of
              their groups; out of all mapped groups, the default). The owner never moves.
            </div>
            {groups.data!.groups.map((g) => (
              <div key={g.group_id} className="flex gap-3 items-center" style={{ padding: "2px 0" }}>
                <span style={{ color: C.text, flex: 1 }}>{g.display_name}</span>
                <span style={{ color: C.dim }}>{g.members} {g.members === 1 ? "person" : "people"}</span>
                <select value={g.role ?? "none"} aria-label={`role of the group ${g.display_name}`}
                  data-testid={`scim-group-${g.display_name}`} disabled={mapGroup.isPending}
                  onChange={(e) => mapGroup.mutate({ id: g.group_id, role: e.target.value })}
                  style={{ ...INPUT_STYLE, width: 110, padding: "1px 4px" }}>
                  <option value="none">no role</option>
                  <option value="viewer">viewer</option>
                  <option value="member">member</option>
                  <option value="admin">admin</option>
                </select>
              </div>
            ))}
          </div>
        )}
        {(make.isError || revoke.isError) && (
          <div style={{ color: C.red }}>{errorWords(((make.error ?? revoke.error) as Error).message)}</div>
        )}
      </div>
    </div>
  );
}

/** A workspace's single sign-on (OpenID Connect): its provider, the client
 *  this service is registered as there, the domains it signs in — proved by an
 *  owner's or admin's own confirmed address — and whether it is the only way. */
function SingleSignOn({ orgId }: { orgId: string }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["sso", orgId], queryFn: () => api.sso(orgId), retry: false });
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ protocol: "oidc" as "oidc" | "saml", issuer: "", client_id: "",
                                     client_secret: "", saml_metadata: "", saml_sso_url: "",
                                     saml_entity_id: "", saml_cert: "", domains: "",
                                     saml_sign_requests: false, saml_idp_initiated: false,
                                     enforce: false, default_role: "member" });
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const d = q.data;
    if (d) setForm({ protocol: d.protocol ?? "oidc", issuer: d.issuer ?? "", client_id: d.client_id ?? "",
                     client_secret: "", saml_metadata: "", saml_sso_url: d.saml_sso_url ?? "",
                     saml_entity_id: d.saml_entity_id ?? "", saml_cert: "",
                     saml_sign_requests: !!d.saml_sign_requests, saml_idp_initiated: !!d.saml_idp_initiated,
                     domains: (d.domains ?? d.provable_domains).join(", "), enforce: !!d.enforce,
                     default_role: d.default_role ?? "member" });
  }, [q.data]);
  const save = useMutation({
    mutationFn: () => api.setSso(orgId, {
      protocol: form.protocol,
      ...(form.protocol === "oidc" ? {
        issuer: form.issuer.trim(), client_id: form.client_id.trim(),
        ...(form.client_secret ? { client_secret: form.client_secret } : {}),
      } : {
        saml_sign_requests: form.saml_sign_requests, saml_idp_initiated: form.saml_idp_initiated,
        ...(form.saml_metadata.trim() ? { saml_metadata: form.saml_metadata } : {
          saml_sso_url: form.saml_sso_url.trim(), saml_entity_id: form.saml_entity_id.trim(),
          ...(form.saml_cert ? { saml_cert: form.saml_cert } : {}),
        }),
      }),
      domains: form.domains.split(/[,\s]+/).filter(Boolean), enforce: form.enforce,
      default_role: form.default_role }),
    onSuccess: () => { setOpen(false); void qc.invalidateQueries({ queryKey: ["sso", orgId] }); },
  });
  const [metadataUrl, setMetadataUrl] = useState("");
  const fetchMetadata = useMutation({
    mutationFn: () => api.ssoSamlMetadata(orgId, metadataUrl.trim()),
    onSuccess: (r) => setForm((f) => ({ ...f, saml_metadata: r.metadata })),
  });
  const remove = useMutation({
    mutationFn: () => api.removeSso(orgId),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["sso", orgId] }),
  });
  const d = q.data;
  if (!d) return null;
  // off the plan and not set up: BusinessAdds says what it adds
  if (d.available && !d.configured && d.plan_ok === false) return null;
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.type === "checkbox" ? (e.target as HTMLInputElement).checked : e.target.value }));
  return (
    <div data-testid="sso" className="mt-3">
      <div style={{ color: C.dim, letterSpacing: "0.08em", fontSize: 12, marginBottom: 4 }}>SINGLE SIGN-ON</div>
      {!d.available ? (
        <div style={{ color: C.dim }}>
          needs this service&apos;s public address (AXOR_IDENTITY_PUBLIC_URL) — the provider sends people back to it
        </div>
      ) : d.configured && !open ? (
        <div data-testid="sso-on" style={{ lineHeight: 1.7 }}>
          <span style={{ color: C.green }}>● on</span> — {d.domains?.join(", ")} sign in through{" "}
          <span style={{ color: C.text }}>{d.protocol === "saml" ? `SAML · ${d.saml_entity_id || d.saml_sso_url}` : d.issuer}</span>
          {d.enforce ? <span style={{ color: C.amber }}> · the only way in (the owner keeps a password)</span>
            : <span style={{ color: C.dim }}> · passwords still work</span>}
          <span style={{ color: C.dim }}> · newcomers join as {d.default_role}</span>
          <div className="flex gap-3">
            <button onClick={() => setOpen(true)} data-testid="sso-edit"
              style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.steel, fontFamily: SANS, fontSize: 13 }}>
              change
            </button>
            <button onClick={async () => { if (await askConfirm("Turn single sign-on off? People sign in with passwords again.")) remove.mutate(); }}
              disabled={remove.isPending}
              style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.dim, fontFamily: SANS, fontSize: 13 }}>
              {remove.isPending ? "turning off…" : "turn off"}
            </button>
          </div>
        </div>
      ) : !open ? (
        <div style={{ color: C.dim }}>
          off — people sign in with a password, GitHub or Google.{" "}
          <button onClick={() => setOpen(true)} data-testid="sso-setup"
            style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.steel, fontFamily: SANS, fontSize: 13 }}>
            set up SSO (Okta, Entra ID, Google Workspace — OpenID Connect or SAML)
          </button>
        </div>
      ) : (
        <form data-testid="sso-form" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}
          className="flex flex-col" style={{ gap: 6 }}>
          <div className="flex gap-4">
            {(["oidc", "saml"] as const).map((p) => (
              <label key={p} className="flex items-center gap-1" style={{ cursor: "pointer" }}>
                <input type="radio" name="sso-protocol" checked={form.protocol === p} data-testid={`sso-protocol-${p}`}
                  onChange={() => setForm((f) => ({ ...f, protocol: p }))} />
                {p === "oidc" ? "OpenID Connect" : "SAML 2.0"}
              </label>
            ))}
          </div>
          {form.protocol === "oidc" ? (<>
          <div style={{ color: C.mut, lineHeight: 1.6 }}>
            1. In your provider, register a web app with this sign-in redirect:{" "}
            <span data-testid="sso-callback" style={{ color: C.text }}>{d.callback_url}</span>{" "}
            <button type="button" onClick={() => { void navigator.clipboard?.writeText(d.callback_url); setCopied(true); }}
              style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.steel, fontFamily: SANS, fontSize: 13 }}>
              {copied ? "copied" : "copy"}
            </button>
            <br />2. Give its issuer, client id and secret here.
          </div>
          <input value={form.issuer} onChange={set("issuer")} placeholder="issuer — https://acme.okta.com"
            aria-label="issuer" style={INPUT_STYLE} data-testid="sso-issuer" />
          <input value={form.client_id} onChange={set("client_id")} placeholder="client id" aria-label="client id"
            style={INPUT_STYLE} data-testid="sso-client-id" />
          <input type="password" value={form.client_secret} onChange={set("client_secret")} aria-label="client secret"
            placeholder={d.has_secret ? "client secret — kept as it is if left empty" : "client secret"}
            style={INPUT_STYLE} data-testid="sso-secret" />
          </>) : (<>
          <div data-testid="sso-saml-ours" style={{ color: C.mut, lineHeight: 1.6 }}>
            1. In your provider, add a SAML app with — or give it our metadata,{" "}
            <span style={{ color: C.text }}>{d.saml_metadata_url}</span>:
            <br />&nbsp;&nbsp;entity id (audience) <span style={{ color: C.text }}>{d.saml_entity_id_ours}</span>
            <br />&nbsp;&nbsp;ACS (reply) URL <span style={{ color: C.text }}>{d.saml_acs_url}</span>
            <br />&nbsp;&nbsp;name ID: the e-mail address; assertions signed (encrypting them is fine)
            <br />&nbsp;&nbsp;our certificate, for a provider that asks for a file:{" "}
            <a href={d.saml_cert_url} download data-testid="sso-saml-cert" style={{ color: C.steel }}>axor-saml.pem</a>
            <br />2. Give its metadata URL, or paste its metadata — or its SSO URL, entity id and certificate
            {d.certs && d.certs > 1 ? <span style={{ color: C.dim }}> (holding {d.certs} while it rotates)</span> : null}.
          </div>
          <div className="flex items-center gap-2">
            <input value={metadataUrl} onChange={(e) => setMetadataUrl(e.target.value)}
              placeholder="the provider's metadata URL — https://idp…/metadata" aria-label="provider metadata URL"
              style={{ ...INPUT_STYLE, flex: 1 }} data-testid="sso-saml-metadata-url" />
            <button type="button" onClick={() => fetchMetadata.mutate()} data-testid="sso-saml-fetch"
              disabled={!metadataUrl.trim().startsWith("https://") || fetchMetadata.isPending}
              style={btn({ fontSize: 13, padding: "4px 10px" })}>
              {fetchMetadata.isPending ? <Loader2 size={12} className="animate-spin" /> : null} fetch
            </button>
          </div>
          {fetchMetadata.isError && (
            <div style={{ color: C.red, fontSize: 12 }}>{(fetchMetadata.error as Error).message}</div>
          )}
          <textarea value={form.saml_metadata} onChange={set("saml_metadata")} rows={3}
            placeholder="the provider's metadata XML (<EntityDescriptor …>)" aria-label="provider metadata"
            style={{ ...INPUT_STYLE, resize: "vertical" }} data-testid="sso-saml-metadata" />
          {!form.saml_metadata.trim() && (<>
            <input value={form.saml_sso_url} onChange={set("saml_sso_url")} placeholder="SSO URL — https://idp…/saml/sso"
              aria-label="SSO URL" style={INPUT_STYLE} data-testid="sso-saml-url" />
            <input value={form.saml_entity_id} onChange={set("saml_entity_id")} placeholder="the provider's entity id (issuer)"
              aria-label="provider entity id" style={INPUT_STYLE} />
            <textarea value={form.saml_cert} onChange={set("saml_cert")} rows={2}
              placeholder={d.has_cert ? "signing certificate — kept as it is if left empty" : "signing certificate (PEM)"}
              aria-label="provider certificate" style={{ ...INPUT_STYLE, resize: "vertical" }} />
            <div style={{ color: C.dim, fontSize: 12 }}>while the provider rotates its certificate, paste both, one after the other</div>
          </>)}
          <div className="flex items-center gap-4 flex-wrap">
            <label className="flex items-center gap-1" style={{ cursor: "pointer" }}>
              <input type="checkbox" checked={form.saml_sign_requests} onChange={set("saml_sign_requests")}
                data-testid="sso-saml-sign" />
              sign our requests (ADFS asks for it)
            </label>
            <label className="flex items-center gap-1" style={{ cursor: "pointer" }}>
              <input type="checkbox" checked={form.saml_idp_initiated} onChange={set("saml_idp_initiated")}
                data-testid="sso-saml-idp-initiated" />
              sign in from the provider&apos;s dashboard too
            </label>
          </div>
          </>)}
          <input value={form.domains} onChange={set("domains")} placeholder="domains — acme.com" aria-label="domains"
            style={INPUT_STYLE} data-testid="sso-domains" />
          <div style={{ color: C.dim, fontSize: 12 }}>
            a domain is yours to sign in if an owner or admin here confirmed their own address at it
            {d.provable_domains.length ? ` (${d.provable_domains.join(", ")})` : " — none yet: confirm your address first"}
          </div>
          <div className="flex items-center gap-4 flex-wrap">
            <label className="flex items-center gap-1" style={{ cursor: "pointer" }}>
              <input type="checkbox" checked={form.enforce} onChange={set("enforce")} data-testid="sso-enforce" />
              the only way in for these domains
            </label>
            <label className="flex items-center gap-1">
              newcomers join as
              <select value={form.default_role} onChange={set("default_role")} aria-label="default role"
                style={{ ...INPUT_STYLE, width: 100, padding: "1px 4px" }}>
                <option value="member">member</option>
                <option value="viewer">viewer</option>
              </select>
            </label>
          </div>
          {save.isError && <div data-testid="sso-error" style={{ color: C.red }}>{errorWords((save.error as Error).message)}</div>}
          <div className="flex gap-2">
            <button type="submit" disabled={save.isPending} data-testid="sso-save"
              style={btn({ color: C.text, borderColor: C.steel, fontSize: 13, padding: "4px 12px" })}>
              {save.isPending ? "checking the provider…" : "save"}
            </button>
            <button type="button" onClick={() => setOpen(false)}
              style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.dim, fontFamily: SANS, fontSize: 13 }}>
              cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

/** Who may do what to the team's agents beyond their own: members as a whole,
 *  or named people (a lead on call stops a teammate's runaway session without
 *  being made an admin). Owners and admins always may; viewers never. */
function WhoMay({ orgId, isAdmin }: { orgId: string; isAdmin: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["permissions"], queryFn: api.permissions, retry: false });
  const members = useQuery({ queryKey: ["org-members", orgId], queryFn: () => api.orgMembers(orgId), retry: false });
  const save = useMutation({
    mutationFn: (change: Parameters<typeof api.setPermissions>[0]) => api.setPermissions(change),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["permissions"] }),
  });
  // each journey's own: production's agents are one line, the rest are coding's
  const journey = useApp((s) => s.journey);
  const menuAll = useApp((s) => s.menuAll);
  if (!q.data) return null;
  const caps = (Object.entries(q.data.capabilities) as [Capability, Permissions["capabilities"][Capability]][])
    .filter(([cap]) => !journey || menuAll || journey === "both" || (cap === "production") === (journey === "production"));
  // people who may be named: members (owners and admins already may, viewers never)
  const named = (members.data?.members ?? []).filter((m) => m.role === "member").map((m) => m.email);
  // changing who may is the Business plan's; what is set holds on any plan
  const canChange = isAdmin && q.data.editable !== false;
  return (
    <div data-testid="who-may" className="mt-3">
      <div style={{ color: C.dim, letterSpacing: "0.08em", fontSize: 12, marginBottom: 4 }}>WHO MAY</div>
      <div style={{ color: C.dim, fontSize: 12, marginBottom: 6, lineHeight: 1.6 }}>
        beyond their own agents — owners and admins always, viewers never
        {isAdmin && !canChange && (
          <span data-testid="who-may-plan"> · changing these is on the{" "}
            <a href="#/pricing?for=coding" style={{ color: C.steel }}>Business plan</a></span>
        )}
      </div>
      {caps.map(([cap, c]) => {
        const left = named.filter((e) => !c.people.includes(e));
        return (
          <div key={cap} data-testid={`may-${cap}`} className="flex gap-2 items-center flex-wrap"
            style={{ padding: "3px 0", borderTop: `1px solid ${C.line}` }}>
            <span style={{ color: C.text, flex: "1 1 260px" }}>{c.what}</span>
            <label className="flex items-center gap-1" style={{ cursor: isAdmin ? "pointer" : "default" }}>
              <input type="checkbox" checked={c.members} disabled={!canChange || save.isPending}
                aria-label={`members may ${c.what}`} data-testid={`may-${cap}-members`}
                onChange={(e) => save.mutate({ [cap]: { members: e.target.checked } })} />
              members
            </label>
            {c.people.map((p) => (
              <span key={p} style={{ color: C.steel, border: `1px solid ${C.line}`, borderRadius: 20, padding: "0 7px" }}>
                {p}
                {canChange && (
                  <button aria-label={`take ${cap} from ${p}`} disabled={save.isPending}
                    onClick={() => save.mutate({ [cap]: { people: c.people.filter((x) => x !== p) } })}
                    style={{ background: "none", border: "none", padding: "0 0 0 5px", cursor: "pointer", color: C.dim, fontFamily: SANS }}>
                    ×
                  </button>
                )}
              </span>
            ))}
            {canChange && !c.members && left.length > 0 && (
              <select value="" aria-label={`let someone ${c.what}`} data-testid={`may-${cap}-add`}
                onChange={(e) => e.target.value && save.mutate({ [cap]: { people: [...c.people, e.target.value] } })}
                disabled={save.isPending} style={{ ...INPUT_STYLE, width: 150, padding: "1px 4px" }}>
                <option value="">{save.isPending ? "saving…" : "+ a person…"}</option>
                {left.map((e) => <option key={e} value={e}>{e}</option>)}
              </select>
            )}
            {!isAdmin && (
              <span style={{ color: q.data!.you[cap] ? C.green : C.dim }}>{q.data!.you[cap] ? "you may" : "not you"}</span>
            )}
          </div>
        );
      })}
      {save.isError && <div style={{ color: C.red }}>{errorWords((save.error as Error).message)}</div>}
    </div>
  );
}

const inviteUrl = (token: string) =>
  `${window.location.origin}${window.location.pathname}#/invite/${encodeURIComponent(token)}`;

/** Who is in the workspace, and — for an admin — inviting someone, account or
 * not: a single-use link for a role, mailed when an address is given and the
 * install sends mail. */
function Team({ orgId, isAdmin }: { orgId: string; isAdmin: boolean }) {
  const qc = useQueryClient();
  // an invitation goes out in this person's name: identity asks for a
  // confirmed address first, so the form waits for it too
  const unconfirmed = useUnconfirmed(isAdmin);
  // while an invite waits, whoever accepts it shows up here by themselves —
  // asked again every 15 s and when the page is back in view (QA-067)
  const invites = useQuery({ queryKey: ["org-invites", orgId], queryFn: () => api.orgInvites(orgId),
                             enabled: isAdmin, retry: false, refetchOnWindowFocus: true,
                             refetchInterval: (q) => (q.state.data?.invites.length ? 15_000 : false) });
  const waiting = (invites.data?.invites.length ?? 0) > 0;
  const members = useQuery({ queryKey: ["org-members", orgId], queryFn: () => api.orgMembers(orgId), retry: false,
                             refetchOnWindowFocus: true, refetchInterval: waiting ? 15_000 : false });
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("member");
  const [made, setMade] = useState<{ link: string; mailed: boolean; email: string | null } | null>(null);
  const [copied, setCopied] = useState(false);
  // the free plan is up to three developers: a fourth is the moment to offer
  // the paid plan, not a silent invite whose sessions then show up locked
  const ent = useQuery({ queryKey: ["entitlements"], queryFn: api.entitlements, retry: false });
  const developers = (members.data?.members ?? []).filter((m) => m.role !== "viewer").length
    + (invites.data?.invites ?? []).filter((i) => i.role !== "viewer").length;
  const needsSeat = ent.data?.free === true && ent.data.developers !== null
    && developers >= ent.data.developers && role !== "viewer";
  const [offer, setOffer] = useState(false);
  // on a paid plan: what a developer joining now would take — the next seat,
  // its price, or nothing past the workspace's seat limit
  const billing = useQuery({ queryKey: ["billing"], queryFn: api.billing, retry: false });
  const forecast = billing.data?.forecast ?? null;
  const journey = useApp((s) => s.journey);
  const menuAll = useApp((s) => s.menuAll);
  const seatNote = (() => {
    // a seat is a developer's running coding agents: nothing a production-only view speaks of
    if (!forecast || role === "viewer" || ent.data?.free !== false || (journey === "production" && !menuAll)) return null;
    const next = forecast.developers_so_far + 1;
    if (forecast.seat_cap !== null && (forecast.seats_left ?? 0) <= 0) {
      return { warn: true, text: `The seat limit (${forecast.seat_cap}) is used up this month: if they run coding agents, their sessions stay protected but are not shown — and not billed — until you raise it.` };
    }
    const included = billing.data?.plan.included_developers ?? 0;
    return { warn: false, text: next <= included
      ? `If they run coding agents this month, they take seat ${next} — within the ${included} your plan includes.`
      : `If they run coding agents this month, they take seat ${next}: +${billing.data?.plan.seat ?? "$25.00"} this month. Viewers are free.` };
  })();
  // the plans, beside this page: an invite or a role change half made stays here
  const openPricing = () => window.open(`${window.location.pathname}#/pricing?for=coding`, "_blank", "noopener");
  // a viewer made a member or an admin is a developer too: the same moment
  const [promote, setPromote] = useState<{ userId: string; email: string; to: string } | null>(null);
  const invite = useMutation({
    mutationFn: (as?: string) => api.createInvite(orgId, as ?? role, email.trim() || null, here()),
    onSuccess: (r) => {
      setMade({ link: inviteUrl(r.token), mailed: r.mailed, email: r.email });
      setCopied(false);
      setEmail("");
      void qc.invalidateQueries({ queryKey: ["org-invites", orgId] });
    },
  });
  const inviteOnce = useOneAtATime(invite);
  const revoke = useMutation({
    mutationFn: (id: string) => api.revokeInvite(orgId, id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["org-invites", orgId] }),
  });
  const me = useApp((s) => s.identityEmail);
  // a viewer has no key and a removed teammate no access: their own keys go too
  const setRole2 = useMutation({
    mutationFn: async ({ userId, to }: { userId: string; to: string }) => {
      const r = await api.setMemberRole(orgId, userId, to);
      if (to === "viewer") await api.revokeKeysOf(userId);
      return r;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["org-members", orgId] });
      void qc.invalidateQueries({ queryKey: ["api-keys"] });
    },
  });
  const remove = useMutation({
    mutationFn: async (userId: string) => {
      await api.removeMember(orgId, userId);
      return api.revokeKeysOf(userId);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["org-members", orgId] });
      void qc.invalidateQueries({ queryKey: ["api-keys"] });
    },
  });
  return (
    <div data-testid="team" className="mt-2">
      <div style={{ color: C.dim, letterSpacing: "0.08em", fontSize: 12, marginBottom: 4 }}>TEAM</div>
      {(members.data?.members ?? []).map((m) => {
        // an admin sets anyone's role but their own and the owner's
        const editable = isAdmin && m.role !== "owner" && m.email !== me;
        return (
          <div key={m.user_id} data-testid={`member-${m.email}`} className="flex gap-3 items-center" style={{ padding: "2px 0" }}>
            <span style={{ color: C.text, flex: 1 }}>{m.email}</span>
            {editable ? (
              <>
                <select value={m.role} aria-label={`role of ${m.email}`} disabled={setRole2.isPending}
                  onChange={(e) => {
                    const to = e.target.value;
                    const seat = ent.data?.free === true && ent.data.developers !== null
                      && m.role === "viewer" && to !== "viewer" && developers >= ent.data.developers;
                    if (seat) setPromote({ userId: m.user_id, email: m.email, to });
                    else setRole2.mutate({ userId: m.user_id, to });
                  }}
                  style={{ ...INPUT_STYLE, width: 90, padding: "1px 4px" }}>
                  {["admin", "member", "viewer"].map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
                <button aria-label={`remove ${m.email}`} disabled={remove.isPending}
                  onClick={async () => { if (await askConfirm(`Take ${m.email} off this workspace? Their keys are revoked too.`)) remove.mutate(m.user_id); }}
                  style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.dim, fontFamily: SANS, fontSize: 13 }}>
                  remove
                </button>
              </>
            ) : <span>{m.role}</span>}
          </div>
        );
      })}
      {promote && (
        <div data-testid="promote-upgrade" className="mt-2 p-3" style={{ background: C.panel2, border: `1px solid ${C.amber}`, borderRadius: 10 }}>
          <div style={{ color: C.text, marginBottom: 4 }}>
            As {promote.to === "admin" ? "an" : "a"} {promote.to}, {promote.email} is a fourth developer — the free plan covers three; that is the Coding plan.
          </div>
          <div style={{ color: C.mut, marginBottom: 8 }}>
            $25 per developer per month — every developer's agents governed, shared skills and team memory.
          </div>
          <div className="flex gap-3 items-center flex-wrap">
            <button type="button" data-testid="promote-upgrade-go" onClick={openPricing}
              style={btn({ color: C.text, borderColor: C.amber, fontSize: 13, padding: "4px 12px" })}>
              see the plan →
            </button>
            <button type="button" data-testid="promote-keep" onClick={() => setPromote(null)}
              style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.steel, fontFamily: SANS, fontSize: 13 }}>
              keep them a viewer
            </button>
          </div>
        </div>
      )}
      {(setRole2.isError || remove.isError) && (
        <div style={{ color: C.red, fontSize: 13 }}>{((setRole2.error ?? remove.error) as Error).message}</div>
      )}
      {isAdmin && (
        <>
          {unconfirmed ? (
            // the account above already offers the link: one "resend" on the page
            <div data-testid="invite-confirm-first" style={{ fontFamily: SANS, fontSize: 13, color: C.amber, marginBottom: 8 }}>
              confirm your e-mail to invite people — the link is in your inbox, or send it again under your account above
            </div>
          ) : (
          <form onSubmit={(e) => {
            e.preventDefault();
            if (needsSeat) { setOffer(true); return; }
            inviteOnce(undefined);
          }}
            className="flex items-center gap-2 mt-2">
            <input type="email" value={email} placeholder="their e-mail (optional — or send the link yourself)"
              onChange={(e) => { setEmail(e.target.value); invite.reset(); }} aria-label="invite email"
              style={{ ...INPUT_STYLE, flex: 1 }} />
            <select value={role} onChange={(e) => { setRole(e.target.value); invite.reset(); }} aria-label="invite role"
              style={{ ...INPUT_STYLE, width: 100 }}>
              {["member", "admin", "viewer"].map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
            <button type="submit" disabled={invite.isPending} data-testid="invite-make"
              style={btn({ color: C.text, borderColor: C.steel, fontSize: 13, padding: "4px 10px" })}>
              {invite.isPending ? "…" : "invite"}
            </button>
          </form>
          )}
          {seatNote && !unconfirmed && (
            <div data-testid="invite-seat-note" className="mt-1"
              style={{ fontSize: 12, color: seatNote.warn ? C.amber : C.dim, lineHeight: 1.6 }}>
              {seatNote.text}
              {seatNote.warn && (
                <button type="button" onClick={() => navigate("settings", { tab: "billing" })}
                  style={{ background: "none", border: "none", padding: "0 0 0 6px", cursor: "pointer", color: C.steel, fontFamily: SANS, fontSize: 12 }}>
                  seat limit →
                </button>
              )}
            </div>
          )}
          {offer && needsSeat && (
            <div data-testid="invite-upgrade" className="mt-2 p-3" style={{ background: C.panel2, border: `1px solid ${C.amber}`, borderRadius: 10 }}>
              <div style={{ color: C.text, marginBottom: 4 }}>A fourth developer is on the Coding plan — the free plan covers three.</div>
              <div style={{ color: C.mut, marginBottom: 8 }}>
                $25 per developer per month — every developer's agents governed, shared skills and team memory.
              </div>
              <div className="flex gap-3 items-center flex-wrap">
                <button type="button" data-testid="invite-upgrade-go" onClick={openPricing}
                  style={btn({ color: C.text, borderColor: C.amber, fontSize: 13, padding: "4px 12px" })}>
                  see the plan →
                </button>
                <button type="button" data-testid="invite-as-viewer"
                  onClick={() => { setRole("viewer"); setOffer(false); inviteOnce("viewer"); }}
                  style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.steel, fontFamily: SANS, fontSize: 13 }}>
                  or invite them as a viewer — free, they watch
                </button>
              </div>
            </div>
          )}
          {made && (
            <div data-testid="invite-made" className="mt-1 p-2" style={{ background: C.panel2, border: `1px solid ${C.line}`, borderRadius: 5 }}>
              <div style={{ color: C.mut, marginBottom: 4 }}>
                {made.mailed ? `mailed to ${made.email} — or send this link:` : "send this link — it works once, for seven days:"}
                <button type="button" onClick={() => { void navigator.clipboard?.writeText(made.link); setCopied(true); }}
                  style={{ background: "none", border: "none", padding: "0 0 0 8px", cursor: "pointer", color: C.steel, fontFamily: SANS, fontSize: 13 }}>
                  {copied ? "copied" : "copy"}
                </button>
              </div>
              <div style={{ color: C.green, wordBreak: "break-all" }}>{made.link}</div>
            </div>
          )}
          {invite.isError && <span style={{ color: C.red, overflowWrap: "anywhere" }}>{(invite.error as Error).message}</span>}
          {(invites.data?.invites ?? []).length > 0 && (
            <div className="mt-2" data-testid="invites-open">
              <div style={{ color: C.dim, fontSize: 12 }}>waiting to be accepted</div>
              {(invites.data?.invites ?? []).map((i) => (
                <div key={i.invite_id} className="flex gap-3" style={{ padding: "2px 0" }}>
                  <span style={{ flex: 1 }}>{i.email ?? "anyone with the link"} · {i.role}</span>
                  <span style={{ color: C.dim }}>until {localDate(i.expires_ts)}</span>
                  <button type="button" onClick={() => revoke.mutate(i.invite_id)} disabled={revoke.isPending}
                    style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.mut, fontFamily: SANS, fontSize: 13 }}>
                    {revoke.isPending && revoke.variables === i.invite_id ? "withdrawing…" : "withdraw"}
                  </button>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

// a way somewhere else, not an action of this form: text, not a button
export const LINK: React.CSSProperties = { background: "none", border: "none", padding: 0, cursor: "pointer",
                                    color: C.steel, fontFamily: SANS, fontSize: 13 };

export function IdentityLogin({ onDone, onSignedUp, initialMode = "login", compact = false }: {
  onDone?: () => void; initialMode?: "login" | "signup";
  // a new workspace was just made (before onDone)
  onSignedUp?: () => void;
  // the header's account menu: the workspace's name and a way to Settings,
  // not the whole of its administration
  compact?: boolean;
} = {}) {
  const identityEmail = useApp((s) => s.identityEmail);
  const setSession = useApp((s) => s.setSession);
  const qc = useQueryClient();
  const [mode, setMode] = useState<"login" | "signup" | "forgot">(initialMode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [orgName, setOrgName] = useState("");
  // the account is in several workspaces and the sign-in did not say which:
  // the password checked out, and is held (in this component only) until one
  // is chosen — then the same sign-in again, naming it
  const [choices, setChoices] = useState<WorkspaceChoice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // an error is about what was sent: once a field changes it no longer applies
  useEffect(() => setError(null), [email, password, orgName]);
  const [busy, setBusy] = useState(false);
  const [canSignup, setCanSignup] = useState<boolean | null>(null);
  const [providers, setProviders] = useState<OAuthProvider[]>([]);
  const [canMail, setCanMail] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  // a work address whose workspace signs in with single sign-on
  const [ssoFor, setSsoFor] = useState<{ workspace: string; enforce: boolean } | null>(null);
  const checkSso = async (address: string) => {
    if (!address.includes("@")) { setSsoFor(null); return; }
    const d = await ssoDiscover(address.trim());
    setSsoFor(d.sso ? { workspace: d.workspace ?? "", enforce: !!d.enforce } : null);
  };
  const startSso = async () => {
    if (!email.includes("@")) { setError("type your work e-mail first — it says which workspace"); return; }
    const d = await ssoDiscover(email.trim());
    if (!d.sso) { setError("no single sign-on for that address — sign in with your password"); return; }
    window.location.href = ssoStartUrl(email.trim());
  };
  useEffect(() => {
    void signupAvailable().then(setCanSignup);
    void oauthProviders().then(setProviders);
    void emailAvailable().then(setCanMail);
  }, []);

  if (identityEmail) {
    return (
      <>
      {/* the button keeps its label on one line: "log / out" (QA-052) */}
      <div className="flex items-center gap-2 mb-3 flex-wrap" style={{ fontFamily: SANS, fontSize: 13 }}>
        <span style={{ color: C.green, minWidth: 0, overflowWrap: "anywhere" }}>● signed in as {identityEmail}</span>
        <button
          onClick={async () => {
            // push, the remote-session keys, then the session (signOut.ts)
            await signOut();
            // Drop what this session could read so it does not linger on screen.
            qc.clear();
            onDone?.();
          }}
          style={btn({ color: C.mut, fontSize: 12, padding: "3px 10px", whiteSpace: "nowrap" })}>
          log out
        </button>
      </div>
      <EmailStatus />
      <OrgMembers compact={compact} onDone={onDone} />
      </>
    );
  }

  async function submit(v: { email: string; password: string; orgName: string; orgId?: string }) {
    setBusy(true);
    setError(null);
    if (mode === "forgot") {
      try {
        setSent((await forgotPassword(v.email)).detail);
      } catch (err) {
        setError(err instanceof IdentityError ? err.message : "could not send the link");
      } finally {
        setBusy(false);
      }
      return;
    }
    try {
      const session =
        mode === "signup"
          ? await signup(v.email, v.password, v.orgName)
          : await login(v.email, v.password, v.orgId || undefined);
      setSession(session.access_token, session.refresh_token, session.user.email);
      if (mode === "signup") { track("signup_completed"); onSignedUp?.(); }
      setPassword("");
      setChoices(null);
      // Queries that 401'd before sign-in stay failed otherwise.
      void qc.invalidateQueries();
      onDone?.();
    } catch (err) {
      if (err instanceof IdentityError && err.code === "choose_workspace" && err.workspaces?.length) {
        setChoices(err.workspaces);
        return;
      }
      setError(err instanceof IdentityError ? err.message : "login failed");
      if (err instanceof IdentityError && err.code === "sso_required") void checkSso(v.email);
    } finally {
      setBusy(false);
    }
  }

  if (choices) {
    return (
      <div data-testid="workspace-picker" className="mb-3" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, letterSpacing: "0.08em" }}>CHOOSE A WORKSPACE</div>
        <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
          {email} is in {choices.length} workspaces — which one now? You can switch later from the account menu.
        </div>
        {choices.map((w) => (
          <button key={w.org_id} type="button" disabled={busy}
            onClick={() => void submit({ email, password, orgName: "", orgId: w.org_id })}
            style={{ ...btn({ color: C.text, borderColor: C.steel, fontSize: 13, padding: "8px 14px" }),
                     width: "100%", justifyContent: "space-between", display: "flex", opacity: busy ? 0.55 : 1 }}>
            <span>{w.name}</span><span style={{ color: C.dim }}>{w.role}</span>
          </button>
        ))}
        {error && <div style={{ fontFamily: SANS, fontSize: 13, color: C.red }}>{error}</div>}
        <button type="button" onClick={() => { setChoices(null); setPassword(""); setError(null); }}
          style={{ ...LINK, alignSelf: "center" }}>
          back to log in
        </button>
      </div>
    );
  }

  return (
    // noValidate: the browser's own bubble for a bad address showed nothing
    // here and sent nothing — the check is ours, with words (QA-053)
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (busy) return;
        // what the fields hold now: iOS fills a saved password without the
        // input event the state listens for, so the state can be empty while
        // the screen is not — and a button disabled on it did nothing at all
        const f = new FormData(e.currentTarget);
        const read = (k: string, held: string) => String(f.get(k) ?? "") || held;
        const v = { email: read("email", email).trim(), password: read("password", password),
                    orgName: read("orgName", orgName) };
        setEmail(v.email); setPassword(v.password); setOrgName(v.orgName);
        if (!v.email || (mode !== "forgot" && !v.password) || (mode === "signup" && !v.orgName)) {
          setError(mode === "signup" ? "fill in your e-mail, a password and the workspace's name"
            : mode === "forgot" ? "enter your e-mail" : "enter your e-mail and password");
          return;
        }
        if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(v.email)) {
          setError("that is not an e-mail address we can send to");
          return;
        }
        submit(v);
      }}
      className="mb-3"
      style={{ display: "flex", flexDirection: "column", gap: 8 }}
    >
      <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, letterSpacing: "0.08em" }}>
        {mode === "signup" ? "CREATE YOUR WORKSPACE" : mode === "forgot" ? "RESET YOUR PASSWORD" : "SIGN IN"}
      </div>
      {providers.length > 0 && (
        <>
          <div className="flex items-center gap-2" style={{ flexWrap: "wrap" }}>
            {providers.map((p) => (
              <a key={p.name} href={oauthStartUrl(p.name)} data-testid={`oauth-${p.name}`}
                style={btn({ color: C.text, borderColor: C.line, fontSize: 13, padding: "6px 14px", textDecoration: "none" })}>
                continue with {p.label}
              </a>
            ))}
          </div>
          <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim }}>or with e-mail</div>
        </>
      )}
      <input type="email" name="email" autoComplete={mode === "signup" ? "email" : "username"} value={email} placeholder="email"
        onChange={(e) => setEmail(e.target.value)} onBlur={() => { if (mode === "login") void checkSso(email); }}
        style={INPUT_STYLE} aria-label="email" />
      {mode === "login" && ssoFor && (
        <div data-testid="sso-offer" className="flex items-center gap-2 flex-wrap"
          style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
          <span>{ssoFor.workspace ? `${ssoFor.workspace} signs in` : "your workspace signs in"} with single sign-on</span>
          <button type="button" data-testid="sso-continue" onClick={() => void startSso()}
            style={btn({ color: C.text, borderColor: C.steel, fontSize: 13, padding: "4px 12px" })}>
            continue with SSO →
          </button>
        </div>
      )}
      {mode !== "forgot" && (
      <input type="password" name="password" value={password} placeholder="password"
        autoComplete={mode === "signup" ? "new-password" : "current-password"}
        onChange={(e) => setPassword(e.target.value)} style={INPUT_STYLE} aria-label="password" />
      )}
      {/* forgetting is about the password: said beside it, small — not one more
          button as loud as logging in */}
      {mode === "login" && canMail && (
        <button type="button" onClick={() => { setError(null); setSent(null); setMode("forgot"); }}
          style={{ ...LINK, alignSelf: "flex-end", marginTop: -2 }}>
          forgot password?
        </button>
      )}
      {mode === "forgot" ? (
        sent && <div data-testid="reset-sent" style={{ fontFamily: SANS, fontSize: 13, color: C.green }}>{sent}</div>
      ) : mode === "signup" && (
        // which workspace to sign in to is asked after the password, by name,
        // and only of someone in several (identity's ``choose_workspace``)
        <input name="orgName" value={orgName} placeholder="organization name"
          onChange={(e) => setOrgName(e.target.value)} style={INPUT_STYLE} aria-label="organization name" />
      )}
      {error && <div style={{ fontFamily: SANS, fontSize: 13, color: C.red }}>{error}</div>}
      {/* one thing to do here, and it looks like it: the rest are other ways
          in (SSO), or another place (a new workspace, a reset) */}
      <button type="submit" disabled={busy}
        style={{ ...btn({ color: C.bg, borderColor: C.steel, fontSize: 13, padding: "6px 14px", whiteSpace: "nowrap" }),
                 background: C.steel, fontWeight: 700, width: "100%", marginTop: 4, justifyContent: "center", textAlign: "center",
                 opacity: busy ? 0.55 : 1 }}>
        {/* busy keeps its label (and so its width): shrunk to "…", the second
            click of a double-click landed on "back to log in" (QA-484) */}
        {mode === "signup" ? "create workspace" : mode === "forgot" ? "send reset link" : "log in"}{busy ? "…" : ""}
      </button>
      {mode === "login" && !ssoFor && (
        <>
          <div className="flex items-center gap-2" style={{ fontFamily: SANS, fontSize: 12, color: C.dim }}>
            <span style={{ flex: 1, height: 1, background: C.line }} />or<span style={{ flex: 1, height: 1, background: C.line }} />
          </div>
          {/* a pill with a key, centred: a full-width box read as one more field */}
          <button type="button" data-testid="sso-start" onClick={() => void startSso()}
            style={{ ...btn({ color: C.text, borderColor: C.steel, fontSize: 13, padding: "5px 16px", whiteSpace: "nowrap" }),
                     alignSelf: "center", borderRadius: 20, display: "inline-flex", alignItems: "center", gap: 6 }}>
            <KeyRound size={13} aria-hidden /> sign in with SSO
          </button>
        </>
      )}
      {mode === "forgot" && (
        <button type="button" onClick={() => { setError(null); setMode("login"); }}
          style={{ ...LINK, alignSelf: "center" }}>
          back to log in
        </button>
      )}
      {mode !== "forgot" && (canSignup !== false || mode === "signup") && (
        <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim, textAlign: "center", marginTop: 8 }}>
          <button type="button" onClick={() => { setError(null); setMode(mode === "signup" ? "login" : "signup"); }}
            style={LINK}>
            {mode === "signup" ? "have an account? log in" : "new? create a workspace"}
          </button>
        </div>
      )}
    </form>
  );
}

export default function Settings({ tab = "workspace" }: { tab?: string } = {}) {
  const { mode, testBench } = useApp((s) => s.connection);
  const setTestBench = useApp((s) => s.setTestBench);
  const disconnect = useApp((s) => s.disconnect);
  const apiToken = useApp((s) => s.apiToken);
  const qc = useQueryClient();

  const [url, setUrl] = useState("");
  const identityEmail = useApp((s) => s.identityEmail);
  const [selected, setSelected] = useState<string[]>(["level_transition_up", "evidence_run"]);
  const [chanLabel, setChanLabel] = useState("");
  const [nodePattern, setNodePattern] = useState("");
  const [licenseJson, setLicenseJson] = useState("");
  const [pasteLicense, setPasteLicense] = useState(false);

  const deadLetters = useQuery({ queryKey: ["dead-letters"], queryFn: api.deadLetters });
  const authStatus = useQuery({ queryKey: ["auth-status", apiToken], queryFn: api.authStatus });
  const licenseStatus = useQuery({ queryKey: ["license-status"], queryFn: api.licenseStatus });
  const eeActive = licenseStatus.data?.active === true;
  // undefined while the status query is in flight — the button stays disabled
  // rather than flashing enabled and then failing.
  const vendorKeyPinned = licenseStatus.data?.vendor_key_configured;
  const subscriptions = useQuery({ queryKey: ["subscriptions"], queryFn: api.listSubscriptions });
  // alert mail goes only where the identity service sends mail, and only to a
  // confirmed address: the button is offered when it can work
  const [canMail, setCanMail] = useState(false);
  useEffect(() => { void emailAvailable().then(setCanMail); }, []);
  const meQ = useQuery({ queryKey: ["identity-me"], queryFn: api.identityMe, enabled: !!identityEmail, retry: false });
  const verified = meQ.data?.user.email_verified !== false;

  const journey = useApp((s) => s.journey);
  const menuAll = useApp((s) => s.menuAll);
  const shownTriggers = TRIGGERS.filter((t) => (!journey || menuAll || t.for.includes(journey))
    // a license that expires is a licensed workspace's news
    && (t.id !== "license_expiring" || eeActive));
  const subscribe = useMutation({
    mutationFn: () =>
      // only what the list shows: a default this journey hides is not asked for
      api.subscribeNotifications(url, selected.filter((id) => shownTriggers.some((t) => t.id === id)), 0, {
        label: chanLabel || undefined,
        nodePattern: nodePattern || undefined,
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["subscriptions"] }),
  });
  const subscribeOnce = useOneAtATime(subscribe);
  const testAlert = useMutation({ mutationFn: (target: string) => api.testNotification(target) });
  const testAlertOnce = useOneAtATime(testAlert);  // a double-click sent two (QA-069)
  const unsubscribe = useMutation({
    mutationFn: (target: string) => api.unsubscribeNotifications(target),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["subscriptions"] }),
  });
  // A 200 means the license is verified AND active, so everything that renders
  // an entitlement has to be refetched — otherwise the panel says "active" while
  // Regression still shows its EE controls locked.
  const license = useMutation({
    mutationFn: async (licenseJson: string) => {
      const r = await api.verifyLicense(licenseJson);
      // the identity service learns the plan too (single sign-on is the
      // Business plan's): the same signed file, checked there
      const me = useApp.getState().identityEmail ? await api.identityMe().catch(() => null) : null;
      if (me?.active_org) await api.identityLicense(me.active_org, licenseJson).catch(() => null);
      return r;
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["license-status"] });
      // the plan just changed: what it allows (seats, families, memory) with it
      void qc.invalidateQueries({ queryKey: ["entitlements"] });
      void qc.invalidateQueries({ queryKey: ["billing"] });
      void qc.invalidateQueries({ queryKey: ["regression-schedule"] });
      void qc.invalidateQueries({ queryKey: ["regression-history"] });
    },
  });

  const toggle = (id: string) =>
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  const learnMode = useApp((s) => s.learnMode);
  const setLearnMode = useApp((s) => s.setLearnMode);
  const coachDismissed = useApp((s) => s.coachDismissed);
  const resetCoach = useApp((s) => s.resetCoach);
  const startTour = useStartTour();

  // the operator's alone: anyone else got a 403 for it on every load (QA-042)
  const funnel = useQuery({ queryKey: ["funnel", 30], queryFn: () => api.funnelReport(30), retry: false,
                            enabled: authStatus.data?.operator === true });
  const canAdmin = useCanAdmin();
  const canOperate = useHasScope()("operate");
  // applying a license is the owner's (POST /v1/license/verify: admin scope);
  // a member or admin sees what is active and who applies one (QA-064, QA-135)
  const canLicense = useHasScope()("admin");
  const prod = !journey || menuAll || journey !== "coding";
  const coding = !journey || menuAll || journey !== "production";
  const tabs: [SettingsTab, string][] = [
    ["workspace", "Workspace"], ["billing", "Billing"], ["connect", "Connect agents"],
    ...(coding ? [["machines", "Machines"], ["runners", "Runners"]] as [SettingsTab, string][] : []),
    ["alerts", "Alerts"],
    ...(prod ? [["security", "Security"]] as [SettingsTab, string][] : []),
    ...(canAdmin ? [["audit", "Audit"]] as [SettingsTab, string][] : []),
    ["learn", "Learn"],
    ...(funnel.data ? [["operator", "Operator"]] as [SettingsTab, string][] : []),
  ];
  const TAB_ICON: Record<string, LucideIcon> = { workspace: Building2, billing: CreditCard, connect: Plug,
    machines: Laptop, runners: Server, alerts: Bell, security: Shield, audit: ScrollText, learn: GraduationCap, operator: KeyRound };
  const active: SettingsTab = tabs.some(([t]) => t === tab) ? tab as SettingsTab : "workspace";
  // MCP tools are Governance → Policy: an old link lands there
  const moved = tab === "mcp" ? "#/policy" : null;
  useEffect(() => { if (moved) window.location.replace(moved); }, [moved]);
  if (moved) return null;

  return (
    <div className="settings-page" style={{ margin: "0 auto" }}>
      <Coach id="settings" title="Settings — your workspace, your agents' keys, alerts">
        Workspace: who you are, your team, your plan. Connect agents: the keys your agents report with.
        Alerts: where you hear about it when something goes wrong.
      </Coach>
      <div className="flex items-start justify-between flex-wrap" style={{ gap: 8, margin: "0 0 18px" }}>
        <div>
          <h1 style={{ fontSize: 28, lineHeight: "34px", fontWeight: 650, margin: 0 }}>Settings</h1>
          <div style={{ fontFamily: SANS, fontSize: 14, color: C.mut, marginTop: 2 }}>Team, integrations and infrastructure.</div>
        </div>
        <button onClick={() => navigate("pricing")}
          style={{ background: "none", border: "none", color: C.steel, fontFamily: SANS, fontSize: 13, cursor: "pointer", padding: 0 }}>
          plans &amp; pricing →
        </button>
      </div>
      <div className="settings-layout">
      {/* one row, scrolled sideways on a phone: wrapped, it was two; on a wide
          screen a list of the sections beside them */}
      <div role="tablist" aria-label="settings sections" data-testid="settings-tabs" className="flex settings-tabs"
        style={{ gap: 4, marginBottom: 18, borderBottom: `1px solid ${C.line}`, overflowX: "auto", scrollbarWidth: "none" }}>
        {tabs.map(([id, label]) => {
          const Icon = TAB_ICON[id];
          return (
            <button key={id} role="tab" aria-selected={active === id} data-testid={`settings-tab-${id}`}
              onClick={() => navigate("settings", { tab: id })}
              style={{ background: "none", border: "none", cursor: "pointer", fontFamily: SANS, fontSize: 14,
                       padding: "8px 10px", color: active === id ? C.text : C.mut, flexShrink: 0, whiteSpace: "nowrap",
                       fontWeight: active === id ? 600 : 500, display: "flex", alignItems: "center", gap: 10,
                       borderBottom: `2px solid ${active === id ? "var(--axor-primary)" : "transparent"}`, marginBottom: -1 }}>
              {Icon && <Icon size={18} aria-hidden="true" />}{label}
            </button>
          );
        })}
      </div>
      <div style={{ minWidth: 0 }}>

      {active === "workspace" && (
        <>
          <Section title="ACCOUNT">
            {/* nothing here applies until someone signs in: signing in is its
                own screen (#/signin), not a form in Settings */}
            {authStatus.data?.auth_enabled && !identityEmail
              && !(authStatus.data.authenticated && !authStatus.data.guest) ? (
              <div data-testid="account-signed-out" className="flex items-center gap-3 flex-wrap"
                style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
                {authStatus.data.guest ? "you are a guest — sign in, or create a workspace to keep your work" : "not signed in"}
                <button onClick={() => goSignIn()}
                  style={btn({ color: C.steel, borderColor: C.steel, fontSize: 13, padding: "4px 12px", whiteSpace: "nowrap" })}>
                  sign in →
                </button>
              </div>
            ) : (identityEmail || authStatus.data?.auth_enabled === false) && <IdentityLogin />}
            {authStatus.data && !authStatus.data.auth_enabled ? (
              <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.6 }}>
                This plane is open — no sign-in needed. That is how a plane you run on your own machine
                starts; set <span style={{ color: C.text }}>AXOR_API_TOKEN</span> on the backend to require one.
              </div>
            ) : authStatus.data?.authenticated && !authStatus.data.guest && <TokenFold />}
          </Section>
          <Section title="AGENTS · which ones this app shows">
            <JourneyChoice />
          </Section>
          {/* the phone's app lock: this device's, not the workspace's */}
          <Section title="THIS DEVICE · app lock · notifications">
            <ThemeChoice />
            <LockToggle />
            {/* web push to this browser (docs/push-v0.1.md) */}
            <PushSettings />
          </Section>
          {/* the vendor's hosted plane: a plan is bought by card and installs
              itself — there is no file to paste, only the plan to name */}
          {licenseStatus.data?.hosted && !authStatus.data?.guest && authStatus.data?.authenticated !== false && (
            <div data-testid="license-hosted" className="mb-4" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
              your plan: {licenseStatus.data.active ? licenseStatus.data.workspace_tier : "free"} · change it in{" "}
              <button onClick={() => navigate("pricing")}
                style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.steel, fontFamily: SANS, fontSize: 13 }}>
                Pricing
              </button>
            </div>
          )}
          {/* a guest has no license to paste; a signed-in self-hosted workspace
              does — the file the vendor sent after an upgrade is applied here.
              Only a plane that SAID it is self-hosted (QA-301) */}
          {licenseStatus.data?.hosted === false
            && (!authStatus.data?.guest || licenseStatus.data?.active) && authStatus.data?.authenticated !== false
            && <Section title="LICENSE · the file you were sent">
            <details data-testid="license-fold" open={!!licenseStatus.data?.active || !!licenseStatus.data?.expired || undefined}>
              <summary style={{ cursor: "pointer", fontFamily: SANS, fontSize: 13, color: C.mut }}>
                {licenseStatus.data?.active
                  ? `active · ${licenseStatus.data.workspace_tier} · expires ${licenseStatus.data.expires_at}`
                  : !canLicense ? (licenseStatus.data?.expired ? "expired" : "no license")
                  : licenseStatus.data?.expired ? "expired — open to paste a new one" : "no license — open to paste one"}
              </summary>
              <div className="mt-3">
        <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginBottom: 10 }}>
          {licenseStatus.data?.auto_renewal
            ? <>A plan bought on the pricing page by card is fetched by this install after the payment
              and renewed by itself every period — there is nothing to paste. Paste a license file only
              if you were sent one (a contracted or air-gapped plan). It is checked here, offline. When
              it expires the paid features turn read-only; what gets blocked never depends on a license.</>
            : <>Paste the license file you were sent (it is issued to your workspace id, shown above).
              It is checked here, offline. When it expires the paid features turn read-only; what gets
              blocked never depends on a license.</>}
        </div>
        {/* self-hosted, paid by card and not here yet: fetch it now (SH-3) */}
        {canLicense && licenseStatus.data?.claim_open && !licenseStatus.data.active && (
          <ClaimLicense />
        )}
        {/* The ACTIVE license, from /v1/license/status. The panel used to show
            only the response to a paste, so a deployment that had been licensed
            for months showed nothing until somebody pasted again — and the
            fields with a deadline attached (days left, expired, whether this
            deployment renews itself at all) were not rendered anywhere. */}
        {licenseStatus.data && (
          <div className="mb-3" style={{ fontFamily: SANS, fontSize: 13 }}>
            {licenseStatus.data.active ? (
              <div style={{ color: (licenseStatus.data.days_remaining ?? 99) <= 14 ? C.amber : C.green }}>
                active · {licenseStatus.data.organization} ·{" "}
                {licenseStatus.data.workspace_tier} · expires{" "}
                {licenseStatus.data.expires_at}
                {typeof licenseStatus.data.days_remaining === "number" && (
                  <> · {licenseStatus.data.days_remaining} days left</>
                )}
              </div>
            ) : licenseStatus.data.expired ? (
              <div style={{ color: C.red }}>
                EXPIRED on {licenseStatus.data.expires_at} — EE surfaces are
                read-only. Safety is not gated and never was.
              </div>
            ) : (
              <div style={{ color: C.dim }}>no license active on this deployment</div>
            )}
            <div style={{ color: C.dim, fontSize: 12, marginTop: 3 }}>
              {/* beside "no license active" it read as a contradiction, and named
                  a deployment variable a workspace cannot set (QA-035) */}
              {licenseStatus.data.auto_renewal
                ? licenseStatus.data.active
                  ? "renews itself before it expires"
                  : "a license applied here will renew itself before it expires"
                : "no auto-renewal — a new license has to be pasted here each term"}
              {" · "}
              {licenseStatus.data.usage_reporting
                ? "usage reported on the renewal channel"
                : "usage not reported"}
            </div>
            {canLicense && licenseStatus.data.vendor_key_configured && !licenseStatus.data.licensed_to && (
              <div style={{ color: C.amber, fontSize: 12, marginTop: 3 }}>
                AXOR_ORG is unset, so ANY vendor-signed license activates here —
                including one issued to another customer. Set it to the name on
                your license.
              </div>
            )}
          </div>
        )}
        {!canLicense ? <RoleNote need="admin" what="apply a license" testid="license-viewer" /> : <>
        {vendorKeyPinned === false && (
          <div className="mb-3" style={{ fontFamily: MONO, fontSize: 13, color: C.amber }}>
            This deployment pins no vendor public key, so a license signature
            cannot be checked against anything. Set <code>AXOR_VENDOR_PUBKEY</code>{" "}
            (see <code>.env.example</code>) and restart. The key ships with the
            distribution — it is deliberately not something this screen accepts,
            because a signature checked against a key typed in beside it proves
            nothing.
          </div>
        )}
        {/* the file as sent: dropped or picked, read here and verified at once */}
        <label data-testid="license-drop"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const f = e.dataTransfer.files?.[0];
            if (f && vendorKeyPinned === true) void f.text().then((t) => { setLicenseJson(t); license.mutate(t); });
          }}
          className="flex items-center justify-center gap-2 mb-2"
          style={{ border: `1px dashed ${C.line}`, borderRadius: 10, padding: "14px 10px", cursor: vendorKeyPinned === true ? "pointer" : "default",
                   fontFamily: MONO, fontSize: 13, color: C.mut, opacity: vendorKeyPinned === true ? 1 : 0.5 }}>
          <Upload size={13} /> drop the license file here, or click to pick it
          <input type="file" accept=".json,application/json" aria-label="license file" style={{ display: "none" }}
            disabled={vendorKeyPinned !== true || license.isPending}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void f.text().then((t) => { setLicenseJson(t); license.mutate(t); });
            }} />
        </label>
        <button data-testid="license-paste" onClick={() => setPasteLicense(!pasteLicense)} className="mb-2"
          style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS, fontSize: 13, color: C.dim }}>
          {pasteLicense ? "▾" : "▸"} or paste it
        </button>
        {pasteLicense && <>
        <textarea
          value={licenseJson}
          onChange={(e) => setLicenseJson(e.target.value)}
          rows={3}
          placeholder='{"license": {...}, "sig": "…"}'
          className="w-full mb-2 mt-2"
          style={{ background: C.panel2, border: `1px solid ${C.line}`, borderRadius: 5, color: C.text, fontFamily: SANS, fontSize: 13, padding: 8, resize: "vertical", outline: "none" }}
        />
        <button
          onClick={() => license.mutate(licenseJson)}
          disabled={!licenseJson || vendorKeyPinned !== true || license.isPending}
          style={btn({ color: C.steel, fontSize: 14 })}
        >
          {license.isPending ? <Loader2 size={13} className="animate-spin" /> : null} Verify license
        </button>
        </>}
        {license.isError && (
          <div className="mt-2" style={{ fontFamily: SANS, fontSize: 13, color: C.red }}>
            {(license.error as Error).message}
          </div>
        )}
        </>}
        {license.data && (
          <>
            <div className="mt-2" style={{ fontFamily: SANS, fontSize: 13, color: C.green }}>
              active · {license.data.organization} · {license.data.workspace_tier} workspace ·{" "}
              {/* One ladder: a rung entitles the Private Lab and the Control
                  Plane alike, so there are no module flags left to render —
                  only how many nodes the rung was sold with. */}
              {`up to ${license.data.governed_node_ceiling} governed nodes`}
              {license.data.self_hosted_runner ? " · self-hosted" : ""} · expires{" "}
              {license.data.expires_at} · {license.data.features.join(", ") || "no EE features"}
            </div>
            {license.data.over_ceiling && (
              <div className="mt-1" style={{ fontFamily: SANS, fontSize: 13, color: C.amber }}>
                {license.data.peak_nodes} peak nodes exceed the licensed ceiling of{" "}
                {license.data.governed_node_ceiling} — a warning, never a block (safety never
                checks a license). Contact us to raise the ceiling.
              </div>
            )}
          </>
        )}
                    </div>
            </details>
          </Section>}
        </>
      )}

      {active === "billing" && (
        <>
          <Billing coding={coding} prod={prod} />
          {/* on the hosted plane a card plan installs itself: nothing to paste.
              Only a plane that SAID it is self-hosted gets the hint — a status
              that could not be read (signed out: 401) is not "not hosted" (QA-301) */}
          {!licenseStatus.data?.active && !authStatus.data?.guest && licenseStatus.data?.hosted === false && (
            <div data-testid="billing-license-hint" className="mb-4" style={{ fontFamily: MONO, fontSize: 13, color: C.mut }}>
              {/* a plan bought by card here arrives by itself: only a file
                  someone was sent is pasted (SH-17) */}
              {licenseStatus.data?.auto_renewal
                ? "a plan bought on the pricing page turns on here by itself; a license file you were sent goes under"
                : "bought a plan? the license file you were sent goes under"}{" "}
              <button onClick={() => navigate("settings", { tab: "workspace" })}
                style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.steel, fontFamily: SANS, fontSize: 13 }}>
                workspace → license
              </button>
            </div>
          )}
          {/* the month-by-month table above carries the developers and the
              agents per month; these two repeated it from other counts */}
        </>
      )}

      {active === "connect" && (
        <>
          <Section title="KEYS FOR YOUR AGENTS">
            <AgentKeys journey={journey} menuAll={menuAll} />
          </Section>
          <Section title="WHAT IS REPORTING">
            <Connections coding={coding} prod={prod} />
          </Section>
          {prod && (
            <Section title="THIS BROWSER'S CONNECTION">
              <div style={{ fontFamily: SANS, fontSize: 14, color: C.text, marginBottom: 8 }}>
                {MODE_LABEL[mode]}
              </div>
              <label className="flex items-center gap-2" style={{ fontFamily: MONO, fontSize: 13, color: C.mut, cursor: "pointer" }}>
                <input type="checkbox" checked={testBench} onChange={(e) => setTestBench(e.target.checked)} />
                a test bench — allow test interventions on it (inject a fault, self-heal)
              </label>
              {mode !== "none" && (
                <button onClick={disconnect} className="mt-3" style={btn({ color: C.mut, fontSize: 13 })}>
                  disconnect
                </button>
              )}
            </Section>
          )}
        </>
      )}

      {active === "machines" && (
        <Section title="ACCOUNTS · which one a new session starts with">
          <MachineAccounts />
        </Section>
      )}

      {active === "runners" && <RunnersTab />}

      {active === "alerts" && (
        <Section title="ALERTS · WEBHOOK OR E-MAIL">
        <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginBottom: 10 }}>
          Where you hear about it when something goes wrong: a webhook (JSON POST — Slack,
          Discord or PagerDuty take one) or an e-mail address. The screens stay quiet; this is
          where it gets loud.
        </div>
        <EmailStatus />
        {/* a viewer is not offered what the plane refuses them (QA-064) */}
        {!canOperate ? (
          <div data-testid="alerts-viewer" style={{ fontFamily: SANS, fontSize: 13, color: C.dim, marginBottom: 6 }}>
            as a viewer you see where alerts go — an owner, admin or member subscribes and sends a test alert
          </div>
        ) : (<>
        {identityEmail && canMail && verified && (
          <button data-testid="mail-me"
            onClick={() => {
              setUrl(`mailto:${identityEmail}`);
              setSelected((cur) => (cur.includes("behavioral_drift") ? cur : [...cur, "behavioral_drift"]));
              subscribe.reset();
            }}
            className="mb-2"
            style={btn({ color: C.steel, borderColor: C.steel, fontSize: 12, padding: "3px 10px" })}>
            e-mail me alerts ({identityEmail})
          </button>
        )}
        <input
          value={url}
          onChange={(e) => { setUrl(e.target.value); subscribe.reset(); }}
          placeholder={canMail ? "https://hooks.example/… (JSON POST) or mailto:you@…"
            : "https://hooks.example/… — a webhook (JSON POST): Slack, Discord, PagerDuty"}
          className="w-full mb-3"
          style={{ background: C.bg, border: `1px solid ${C.line}`, borderRadius: 5, color: C.text, fontFamily: SANS, fontSize: 14, padding: "7px 9px", outline: "none" }}
        />
        <div className="flex flex-col gap-2 mb-3">
          {shownTriggers.map((t) => (
            <label key={t.id} className="flex items-center gap-2" style={{ fontFamily: MONO, fontSize: 13, color: C.mut, cursor: "pointer" }}>
              <input type="checkbox" checked={selected.includes(t.id)} onChange={() => toggle(t.id)} />
              {t.label}
            </label>
          ))}
        </div>
        {/* Routing (EE): named channel + node glob — the org layer. Inputs
            stay visible but disabled without a license (honest upsell). */}
        <div className="flex items-center gap-2 mb-3 flex-wrap" style={{ opacity: eeActive ? 1 : 0.55 }}>
          <input
            value={chanLabel}
            onChange={(e) => setChanLabel(e.target.value)}
            placeholder="channel label (e.g. team-a)"
            disabled={!eeActive}
            style={{ background: C.bg, border: `1px solid ${C.line}`, borderRadius: 5, color: C.text, fontFamily: MONO, fontSize: 13, padding: "5px 8px", width: 170, outline: "none" }}
          />
          <input
            value={nodePattern}
            onChange={(e) => setNodePattern(e.target.value)}
            placeholder="node pattern (e.g. team-a-*)"
            disabled={!eeActive}
            style={{ background: C.bg, border: `1px solid ${C.line}`, borderRadius: 5, color: C.text, fontFamily: SANS, fontSize: 13, padding: "5px 8px", width: 170, outline: "none" }}
          />
          {!eeActive && (
            <span style={{ fontFamily: SANS, fontSize: 12, color: C.dim }}>
              a channel per team and per agent group is on a paid plan — one channel for everything is free
            </span>
          )}
        </div>
        <button
          onClick={() => subscribeOnce()}
          disabled={!url || selected.length === 0 || subscribe.isPending}
          style={btn({ color: C.steel, fontSize: 14 })}
        >
          {subscribe.isPending ? <Loader2 size={13} className="animate-spin" /> : subscribe.isSuccess ? <Check size={13} /> : null}
          {subscribe.isSuccess ? "subscribed"
            : (subscriptions.data ?? []).some((x) => x.url === url && x.node_pattern === (nodePattern || "*"))
              ? "Update its alerts" : "Subscribe"}
        </button>
        {subscribe.isError && (
          <div className="mt-2" style={{ fontFamily: SANS, fontSize: 13, color: C.red }}>
            {errorWords((subscribe.error as Error).message)}
          </div>
        )}
        </>)}

        {(subscriptions.data ?? []).length > 0 && (
          <>
            <div className="mt-4" style={{ fontFamily: SANS, fontSize: 12, color: C.dim, letterSpacing: "0.08em" }}>
              ACTIVE SUBSCRIPTIONS
            </div>
            {(subscriptions.data ?? []).map((s, i) => (
              <div key={i} className="flex items-center gap-2" style={{ fontFamily: SANS, fontSize: 13, color: C.mut, marginTop: 4 }}>
                {/* a long address wraps, not widens the page (QA-062) */}
                <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
                  {s.label ? `[${s.label}] ` : ""}{s.url} · {s.triggers
                    .map((id) => TRIGGERS.find((t) => t.id === id)?.label.split(" — ")[0] ?? id).join("; ")}
                  {s.node_pattern !== "*" ? ` · nodes: ${s.node_pattern}` : ""}
                </span>
                {canOperate && <>
                <button aria-label={`send a test alert to ${s.url}`} onClick={() => testAlertOnce(s.url)}
                  disabled={testAlert.isPending}
                  style={btn({ color: C.steel, fontSize: 12, padding: "1px 7px" })}>
                  {testAlert.isSuccess && testAlert.variables === s.url ? "test sent ✓" : "send a test alert"}
                </button>
                <button
                  aria-label={`unsubscribe ${s.url}`}
                  onClick={() => unsubscribe.mutate(s.url)}
                  disabled={unsubscribe.isPending}
                  style={btn({ color: C.mut, fontSize: 12, padding: "1px 7px" })}
                >
                  unsubscribe
                </button>
                </>}
              </div>
            ))}
            {testAlert.isError && (
              <div className="mt-2" style={{ fontFamily: SANS, fontSize: 13, color: C.red }}>
                test alert refused: {(testAlert.error as Error).message}
              </div>
            )}
            {testAlert.isSuccess && (
              <div className="mt-2" style={{ fontFamily: SANS, fontSize: 13, color: C.dim }}>
                sent — if it does not arrive, it lands under "could not be delivered" below after its retries
              </div>
            )}
            {unsubscribe.isError && (
              <div className="mt-2" style={{ fontFamily: SANS, fontSize: 13, color: C.red }}>
                unsubscribe failed: {(unsubscribe.error as Error).message}
              </div>
            )}
          </>
        )}

        <div className="mt-4" style={{ fontFamily: SANS, fontSize: 12, color: C.dim, letterSpacing: "0.08em" }}>
          ALERTS THAT COULD NOT BE DELIVERED
        </div>
        {(deadLetters.data ?? []).length === 0 ? (
          <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim, marginTop: 4 }}>
            none — every alert was delivered (each is retried before it lands here)
          </div>
        ) : (
          (deadLetters.data ?? []).map((d, i) => (
            <div key={i} style={{ fontFamily: MONO, fontSize: 13, color: C.amber, marginTop: 4, overflowWrap: "anywhere" }}>
              {d.trigger} → {d.url} · {d.error} ({d.attempts} attempts)
              {d.created_ts ? ` · ${localTime(d.created_ts, true)}` : ""}
            </div>
          ))
        )}
      </Section>
      )}

      {active === "security" && (
        <>
          <Section title="HOW THIS PLANE IS PROTECTED">
            <SecurityPosture />
          </Section>
          <Section title="LINKS SHARED OUTSIDE THE WORKSPACE">
            <SharedLinks />
          </Section>
          {canOperate ? <FederationVault /> : (
            <div data-testid="vault-viewer" className="mb-4" style={{ fontFamily: MONO, fontSize: 13, color: C.dim }}>
              as a viewer you see how the plane is protected — tool credentials and command signing are set up
              by the workspace&apos;s owner
            </div>
          )}
        </>
      )}



      {active === "learn" && (
        <Section title="LEARN">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <span style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
              short notes on each screen that say what it is for — off by default
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => startTour()}
                title="a walkthrough of the whole product, stop by stop"
                style={btn({ color: C.steel, borderColor: C.steel, fontSize: 13, padding: "4px 12px" })}
              >
                start tour
              </button>
              <button
                onClick={() => setLearnMode(!learnMode)}
                style={btn({ color: learnMode ? C.steel : C.mut, borderColor: learnMode ? C.steel : C.line, fontSize: 13, padding: "4px 12px" })}
              >
                {learnMode ? "on" : "off"}
              </button>
              <button
                onClick={resetCoach}
                disabled={coachDismissed.length === 0}
                title="bring back every note you closed"
                style={btn({ color: coachDismissed.length ? C.mut : C.dim, fontSize: 13, padding: "4px 12px" })}
              >
                reset tips{coachDismissed.length ? ` (${coachDismissed.length})` : ""}
              </button>
            </div>
          </div>
        </Section>
      )}

      {active === "operator" && <FunnelPanel />}
      {active === "audit" && <AuditTrail />}
      </div>
      </div>
    </div>
  );
}

type SettingsTab = "workspace" | "billing" | "connect" | "machines" | "runners" | "alerts" | "security" | "audit"
  | "learn" | "operator";

const PLANE_URL = typeof window === "undefined" ? "" : window.location.origin;

/** Signing in with an access token instead — an operator's, or an API key. */
/** Fetch the license a card checkout on this self-hosted install paid for. */
function ClaimLicense() {
  const qc = useQueryClient();
  const go = useMutation({
    mutationFn: api.licenseClaim,
    onSuccess: (r) => { if (r.installed) void qc.invalidateQueries({ queryKey: ["license-status"] }); },
  });
  return (
    <div data-testid="license-claim" className="mb-3" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
      <button onClick={() => go.mutate()} disabled={go.isPending}
        style={btn({ color: C.text, borderColor: C.steel, fontSize: 13, padding: "4px 10px" })}>
        {go.isPending ? "fetching…" : "fetch the license you paid for"}
      </button>
      {go.data && !go.data.installed && (
        <span style={{ marginLeft: 8, color: C.dim }}>
          not there yet — the payment can take a minute to reach Axor; this install keeps asking
        </span>
      )}
      {go.isError && <span style={{ marginLeft: 8, color: C.amber }}>{(go.error as Error).message}</span>}
    </div>
  );
}

export function TokenFold() {
  const apiToken = useApp((s) => s.apiToken);
  const setApiToken = useApp((s) => s.setApiToken);
  const identityEmail = useApp((s) => s.identityEmail);
  const authStatus = useQuery({ queryKey: ["auth-status", apiToken], queryFn: api.authStatus });
  // a guest session is nobody's token: not shown here as "signed in" beside the
  // sign-in form (QA-102)
  const own = isGuestToken(apiToken) ? "" : apiToken;
  const signedIn = !!authStatus.data?.authenticated && !authStatus.data.guest;
  // signed in with an account: its token is not a thing to show or paste; and
  // where people have accounts at all, they sign in with them — the operator
  // token is for the API and scripts, not for a browser
  if (identityEmail || authStatus.data?.accounts) return null;
  return (
    <details className="mt-3" open={!!own || undefined}>
      <summary style={{ cursor: "pointer", fontFamily: MONO, fontSize: 13, color: C.dim }}>
        use an access token instead {signedIn && own ? "· signed in with one" : ""}
      </summary>
      <div className="mt-2">
        <div style={{ fontFamily: MONO, fontSize: 12, color: C.dim, marginBottom: 8 }}>
          the operator token of a plane you run yourself, or an API key — sent with every request from this browser
        </div>
        <div className="flex items-center gap-2 mb-2">
          <input type="password" value={own} onChange={(e) => setApiToken(e.target.value)}
            placeholder="access token" aria-label="access token" style={INPUT_STYLE} />
          <span style={{ fontFamily: SANS, fontSize: 13, whiteSpace: "nowrap",
            color: signedIn ? C.green : C.red }}>
            {signedIn ? "● signed in" : "○ not signed in"}
          </span>
        </div>
        {signedIn && authStatus.data && (
          <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim }}>
            can: {(authStatus.data.scopes ?? []).join(", ") || "nothing"}
          </div>
        )}
        {/* a token the plane does not take was kept and sent with every
            request, and nothing said so (QA-323) */}
        {own && authStatus.data?.auth_enabled && !signedIn && (
          <div data-testid="token-refused" className="flex items-center gap-2 flex-wrap"
            style={{ fontFamily: MONO, fontSize: 12, color: C.red }}>
            the plane did not accept this token — check it, or clear it
            <button onClick={() => setApiToken("")}
              style={btn({ fontSize: 12, padding: "2px 8px", color: C.mut })}>clear</button>
          </div>
        )}
      </div>
    </details>
  );
}

export const TIER_NAME: Record<string, string> = {
  community: "Free", coding: "Coding", business: "Business", team: "Team", security: "Security Workspace",
  enterprise: "Enterprise",
};

/** One month's money, line by line: the plan, developers past what it
 * includes, governed nodes past what it includes. */
function StatementLines({ st, coding, prod, estimate = false }: {
  st: BillingStatement; coding: boolean; prod: boolean;
  // what a plan not held would cost: nothing has accrued on it
  estimate?: boolean;
}) {
  const row = (what: React.ReactNode, amount: string, testid?: string) => (
    <div data-testid={testid} className="flex gap-3" style={{ fontFamily: SANS, fontSize: 13, padding: "3px 0", borderTop: `1px solid ${C.line}` }}>
      <span style={{ flex: 1, color: C.mut }}>{what}</span>
      <span style={{ color: C.text }}>{amount}</span>
    </div>
  );
  const devs = st.active_developers;
  return (
    <div>
      {row(<>{TIER_NAME[st.workspace_tier] ?? st.workspace_tier} plan</>, st.priced ? st.base : "contracted")}
      {(coding || devs > 0) && row(
        <>developers whose agents ran: <span style={{ color: C.text }}>{devs}</span>
          {st.included_developers ? ` · ${st.included_developers} included` : ""}
          {/* the seat's own price, from the statement: "× $25" was written
              into every plan, Free's $0 seats included */}
          {st.billable_developers && (st.seat_cents ?? 0) > 0
            ? ` · ${st.billable_developers} × $${((st.seat_cents ?? 0) / st.billable_developers / 100).toFixed(2)}`
            : ""}</>,
        st.priced ? st.seats : "—", "bill-developers")}
      {(prod || st.peak_nodes > 0) && row(
        <>governed nodes at the peak: <span style={{ color: C.text }}>{st.peak_nodes}</span>
          {st.peak_day ? ` on ${st.peak_day}` : ""} · {st.included_nodes} included
          {st.billable_nodes ? ` · ${st.billable_nodes} over` : ""}</>,
        (st.workspace_tier === "coding" || st.workspace_tier === "community") && st.billable_nodes > 0 ? "on Team and up"
          : st.priced ? st.overage : "—", "bill-nodes")}
      <div className="flex gap-3" style={{ fontFamily: SANS, fontSize: 14, padding: "6px 0 0", borderTop: `1px solid ${C.line}` }}>
        <span style={{ flex: 1, color: C.text }}>
          {/* an estimate is not a charge "so far": with nothing used it is the
              plan's own price, and says so (QA-035) */}
          {estimate
            ? devs === 0 && st.peak_nodes === 0 ? "the plan's price alone — nothing used yet" : "on this plan, this month so far"
            : st.provisional ? "so far this month" : "total"}
        </span>
        <span data-testid="bill-total" style={{ color: C.text, fontWeight: 700 }}>{st.priced ? st.total : "per contract"}</span>
      </div>
      {st.provisional && (
        <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginTop: 3 }}>
          the month is still running — a new developer or a higher peak can still add to it
        </div>
      )}
    </div>
  );
}

/** Billing for both journeys: the plan, this month so far, the closed months —
 * on the free plan, what this month would cost on each paid plan. */
function Billing({ coding, prod }: { coding: boolean; prod: boolean }) {
  const q = useQuery({ queryKey: ["billing"], queryFn: api.billing, retry: false });
  // how long this workspace's runs are kept: its plan's window on the hosted plane
  const ent = useQuery({ queryKey: ["entitlements"], queryFn: api.entitlements, retry: false });
  const keep = ent.data?.retention_days;
  const [open, setOpen] = useState<string | null>(null);
  if (q.isError) {
    return (
      <Section title="PLAN">
        <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
          Billing is for a workspace with an account — sign in, or create one, to see it.
        </div>
      </Section>
    );
  }
  if (!q.data) return null;
  const { plan, current, history, if_paid } = q.data;
  const months = [...(current ? [current] : []), ...history];
  // the paid plan that fits: the cheapest of those that serve this workspace
  // — the coding plan for coding agents alone, Team or Security for production
  // agents alone, the cheapest of all for both
  const rungs = if_paid.filter((e) =>
    coding && prod ? e.tier !== "security" : coding ? e.tier === "coding" : e.tier !== "coding");
  const fit = rungs.length
    ? rungs.reduce((a, b) => ((b.total_cents ?? 0) < (a.total_cents ?? 0) ? b : a))
    : null;
  return (
    <>
      <Section title="PLAN">
        <div data-testid="billing-plan" style={{ fontFamily: SANS, fontSize: 14, color: C.text, lineHeight: 1.7 }}>
          {TIER_NAME[plan.tier] ?? plan.tier}
          <span style={{ color: C.mut }}>
            {/* what holds on Free: a second node connects and stays protected, but
                the plane does not operate it; demo nodes are not counted (QA-360) */}
            {plan.tier === "community" ? " — $0: up to 3 developers and one agent family, one team runner, one governed node operated (more connect and stay protected, but take no commands) · demo nodes and examples don't count"
              : plan.tier === "coding" || plan.tier === "business" ? ` — ${plan.seat} per developer whose agents ran that month · production agents: 1 included, then $75 each`
                : plan.priced ? ` — ${plan.base} a month · ${plan.included_developers} developers and ${plan.included_nodes} governed nodes included, then ${plan.seat} per developer`
                  : " — contracted"}
          </span>
        </div>
        {plan.licensed && (
          <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim }}>
            {plan.organization}{plan.expires_at ? ` · until ${plan.expires_at}` : ""}
          </div>
        )}
        {keep !== undefined && (
          <div data-testid="billing-retention" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
            {keep === null ? "runs are kept as long as you keep them"
              : `runs are kept ${keep === 365 ? "a year" : `${keep} days`} — a higher plan keeps more`}
          </div>
        )}
        <button onClick={() => navigate("pricing")} className="mt-2"
          style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS, fontSize: 13, color: C.steel }}>
          {plan.tier === "community" ? "see the paid plans →" : "change plan →"}
        </button>
      </Section>

      {coding && current && q.data.forecast && (plan.seat_cents ?? 0) > 0 && (
        <Section title="DEVELOPER SEATS · this month">
          <Seats report={q.data} />
        </Section>
      )}

      {/* Month by month, on every plan: what ran here and what it came to on
          the plan in force. The tab used to show a free workspace three paid
          plans side by side and no months at all. */}
      {months.length > 0 && (
        <Section title="MONTH BY MONTH">
          <div data-testid="billing-months">
            {/* the columns give way on a phone: a four-digit amount pushed the row past 390px */}
            <div className="flex gap-3" style={{ fontFamily: SANS, fontSize: 12, color: C.dim, letterSpacing: "0.06em", padding: "0 0 4px" }}>
              <span style={{ flex: "0 1 150px", minWidth: 0 }}>MONTH</span>
              <span style={{ flex: "0 1 120px", minWidth: 0 }}>PLAN</span>
              {coding && <span style={{ flex: "0 1 110px", minWidth: 0 }}>DEVELOPERS</span>}
              {prod && <span style={{ flex: "0 1 120px", minWidth: 0 }}>AGENTS AT PEAK</span>}
              <span style={{ flex: 1, textAlign: "right" }}>AMOUNT</span>
            </div>
            {months.map((h, i) => (
              <div key={h.month} data-testid={`billing-month-${h.month}`} style={{ borderTop: `1px solid ${C.line}` }}>
                <button onClick={() => setOpen(open === h.month ? null : h.month)}
                  className="flex gap-3 w-full" aria-expanded={open === h.month}
                  style={{ background: "none", border: "none", cursor: "pointer", padding: "6px 0", fontFamily: SANS, fontSize: 13, textAlign: "left" }}>
                  <span style={{ color: C.text, flex: "0 1 150px", minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {open === h.month ? "▾" : "▸"} {h.month}{i === 0 && current ? " · so far" : ""}
                  </span>
                  {/* the plan each month was billed on, not today's for all
                      of them (QA-303) */}
                  <span data-testid={`billing-month-plan-${h.month}`} style={{ color: C.dim, flex: "0 1 120px", minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {i === 0 && current ? `estimated on ${TIER_NAME[plan.tier] ?? plan.tier}`
                      : TIER_NAME[h.workspace_tier] ?? h.workspace_tier}
                  </span>
                  {coding && <span style={{ color: C.mut, flex: "0 1 110px", minWidth: 0 }}>{h.active_developers}</span>}
                  {prod && <span style={{ color: C.mut, flex: "0 1 120px", minWidth: 0 }}>{h.peak_nodes}</span>}
                  <span style={{ color: C.text, flex: 1, textAlign: "right", whiteSpace: "nowrap" }}>
                    {h.priced ? h.total : "per contract"}
                  </span>
                </button>
                {open === h.month && (
                  <div className="pb-2" data-testid={i === 0 && current ? "billing-current" : undefined}>
                    <StatementLines st={h} coding={coding} prod={prod} />
                    {h.developers.length > 0 && (
                      <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginTop: 6 }}>
                        developers (as the plane knows them — an id each, never an address):{" "}
                        {h.developers.map((d) => `${d.developer.slice(0, 12)}… ${d.sessions} session${d.sessions === 1 ? "" : "s"}`).join(" · ")}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
            {current && plan.tier !== "community" && (
              <div data-testid="billing-estimate-note" style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginTop: 6, lineHeight: 1.6 }}>
                The running month is an estimate on the plan in force now, {TIER_NAME[plan.tier] ?? plan.tier}. If the
                plan changed this month, what is billed is the payment provider&apos;s prorated charge for each plan.
              </div>
            )}
            {plan.tier === "community" && (
              <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginTop: 6 }}>
                Free charges nothing — the amounts are $0; the usage is what a paid plan would bill from
              </div>
            )}
          </div>
        </Section>
      )}

      {/* On Free: the one paid plan that fits this workspace, from its own
          usage this month — not every plan at once. */}
      {fit && (
        <div data-testid="billing-upgrade-hint" className="mb-4"
          style={{ fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.6 }}>
          On {TIER_NAME[fit.tier ?? ""] ?? fit.tier}, this month would come to{" "}
          <span style={{ color: C.text }}>{fit.total}</span>
          {coding ? ` · ${fit.active_developers} developer${fit.active_developers === 1 ? "" : "s"}` : ""}
          {prod ? ` · ${fit.peak_nodes} agent${fit.peak_nodes === 1 ? "" : "s"} at the peak` : ""}
          {" — "}
          <button onClick={() => navigate(`pricing?for=${coding && prod ? "both" : coding ? "coding" : "production"}`)}
            style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS, fontSize: 13, color: C.steel }}>
            compare plans →
          </button>
        </div>
      )}
    </>
  );
}

/** Who holds a seat this month, where the bill is heading, and the
 *  workspace's limit on seats (an admin sets it; past it a developer's
 *  sessions are protected, not shown, not billed). */
function Seats({ report }: { report: BillingReport }) {
  const qc = useQueryClient();
  const admin = useCanAdmin();
  const f = report.forecast!;
  const cur = report.current!;
  const seat = report.plan.seat;
  const [edit, setEdit] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (cap: number | null) => api.setSeatCap(cap),
    onSuccess: () => {
      setEdit(null);
      for (const k of ["billing", "entitlements", "nodes"]) void qc.invalidateQueries({ queryKey: [k] });
    },
  });
  const seated = cur.developers.filter((d) => d.seated !== false);
  const over = cur.developers.filter((d) => d.seated === false);
  const who = (d: string) => (d.length > 28 ? `${d.slice(0, 27)}…` : d);
  return (
    <div data-testid="billing-seats" style={{ fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.8 }}>
      <div style={{ color: C.text }} data-testid="seats-so-far">
        {f.developers_so_far} developer{f.developers_so_far === 1 ? "" : "s"} so far · {cur.total}
        {cur.included_developers > 0 && <span style={{ color: C.dim }}> · {cur.included_developers} included</span>}
      </div>
      <div data-testid="seats-forecast">
        forecast for the month:{" "}
        <span style={{ color: C.text }}>
          {f.projected_developers} developer{f.projected_developers === 1 ? "" : "s"} → {f.projected_total}
        </span>
        {f.likely.length > 0 ? (
          <span style={{ color: C.dim }}>
            {" "}— {f.likely.slice(0, 4).map((l) => who(l.developer)).join(", ")}
            {f.likely.length > 4 ? ` and ${f.likely.length - 4} more` : ""} ran agents in the last 30 days, not yet this month
          </span>
        ) : <span style={{ color: C.dim }}> — nobody else ran agents in the last 30 days</span>}
        {f.seat_cap !== null && f.projected_developers < f.developers_so_far + f.likely.length && (
          <span style={{ color: C.dim }}> · held to the limit</span>
        )}
      </div>
      <div className="flex items-center gap-2 flex-wrap" data-testid="seat-cap">
        <span>seat limit:</span>
        {edit === null ? (
          <>
            <span style={{ color: C.text }}>
              {f.seat_cap === null ? "none — every developer who runs agents takes a seat"
                : `${f.seat_cap} · ${f.seats_left} left`}
            </span>
            {admin && (
              <button onClick={() => setEdit(f.seat_cap === null ? String(Math.max(f.developers_so_far, 1)) : String(f.seat_cap))}
                data-testid="seat-cap-edit"
                style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.steel, fontFamily: SANS, fontSize: 13 }}>
                {f.seat_cap === null ? "set a limit" : "change"}
              </button>
            )}
            {admin && f.seat_cap !== null && (
              <button onClick={() => save.mutate(null)} data-testid="seat-cap-remove" disabled={save.isPending}
                style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.dim, fontFamily: SANS, fontSize: 13 }}>
                {save.isPending && save.variables === null ? "removing…" : "remove"}
              </button>
            )}
          </>
        ) : (
          <form className="flex items-center gap-2" onSubmit={(e) => {
            e.preventDefault();
            const n = Number(edit);
            if (Number.isInteger(n) && n >= 1) save.mutate(n);
          }}>
            <input type="number" min={Math.max(1, f.developers_so_far)} max={10000} step={1} value={edit} aria-label="seat limit"
              onChange={(e) => setEdit(e.target.value)} data-testid="seat-cap-input"
              style={{ ...INPUT_STYLE, width: 70 }} />
            <span style={{ color: C.dim }}>
              {/* the preview read "$-25.00" and "$25000000000.00" (QA-138) */}
              {Number.isInteger(Number(edit)) && Number(edit) >= 1 && Number(edit) <= 10000
                ? `at most ${seat} × ${Number(edit)} = $${(Number(edit) * (report.plan.seat_cents ?? 0) / 100).toFixed(2)} a month for seats`
                : "a whole number of seats, 1 to 10,000"}
            </span>
            <button type="submit" disabled={save.isPending} data-testid="seat-cap-save"
              style={btn({ color: C.text, borderColor: C.steel, fontSize: 13, padding: "3px 10px" })}>
              {save.isPending ? "…" : "save"}
            </button>
            <button type="button" onClick={() => setEdit(null)}
              style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.dim, fontFamily: SANS, fontSize: 13 }}>
              cancel
            </button>
          </form>
        )}
      </div>
      {save.isError && <div style={{ color: C.red, fontSize: 13 }} data-testid="seat-cap-error">{errorWords((save.error as Error).message)}</div>}
      <div style={{ color: C.dim, fontSize: 12 }}>
        the first developers to run agents in a month hold the seats; past the limit a developer's
        sessions are still protected by their hooks, but not shown, operated or billed — and they are
        told so in their agent. It cannot go below the seats already used this month.
      </div>
      {seated.length > 0 && (
        <div className="mt-2" data-testid="seats-list">
          {seated.map((d, i) => (
            <div key={d.developer} className="flex gap-3" style={{ fontSize: 13 }}>
              <span style={{ color: C.dim, width: 22, textAlign: "right" }}>{i + 1}.</span>
              <span style={{ color: C.text, flex: 1 }}>{who(d.developer)}</span>
              <span style={{ color: C.dim }}>since {d.first_day?.slice(5) ?? "—"} · {d.sessions} session{d.sessions === 1 ? "" : "s"}</span>
            </div>
          ))}
        </div>
      )}
      {over.length > 0 && (
        <div className="mt-1" data-testid="seats-over" style={{ color: C.amber, fontSize: 13 }}>
          past the limit, not billed: {over.map((d) => who(d.developer)).join(", ")}
        </div>
      )}
    </div>
  );
}

const PRESETS: { id: string; label: string; words: string; scopes: string[]; node: boolean; for: Journey[] }[] = [
  { id: "coding", label: "for the team's coding agents", scopes: ["ingest"], node: false, for: ["coding", "both"],
    words: "each developer connects their machine with it once" },
  { id: "node", label: "for one production agent", scopes: ["ingest"], node: true, for: ["production", "both"],
    words: "bound to one agent: the plane refuses it for any other, so a compromised agent cannot speak for its neighbours" },
  { id: "ci", label: "for CI", scopes: ["read", "ingest"], node: false, for: ["coding", "production", "both"],
    words: "posts checks (skill evals, context health) and reads results" },
  { id: "custom", label: "custom", scopes: [], node: false, for: ["coding", "production", "both"],
    words: "pick what it may do" },
];

// What a key may do, said as a role. The owner changes it in place: the same
// secret on the same machine, a different authority.
const KEY_ROLES: { id: string; label: string; scopes: string[] }[] = [
  { id: "agent", label: "agent — reports", scopes: ["ingest"] },
  { id: "agent+read", label: "agent + reads the plane", scopes: ["read", "ingest"] },
  { id: "operator", label: "operator — steers agents", scopes: ["read", "ingest", "operate"] },
  { id: "admin", label: "admin — everything", scopes: ["read", "ingest", "operate", "admin"] },
];

function KeyRole({ keyId, scopes }: { keyId: string; scopes: string[] }) {
  const qc = useQueryClient();
  const set = useMutation({
    mutationFn: (to: string[]) => api.setKeyScopes(keyId, to),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["api-keys"] });
      void qc.invalidateQueries({ queryKey: ["api-keys-audit"] });
    },
  });
  const have = [...scopes].sort().join(",");
  const role = KEY_ROLES.find((r) => [...r.scopes].sort().join(",") === have);
  return (
    <select value={role?.id ?? "custom"} aria-label={`role of ${keyId}`} disabled={set.isPending}
      onChange={(e) => { const r = KEY_ROLES.find((x) => x.id === e.target.value); if (r) set.mutate(r.scopes); }}
      style={{ ...INPUT_STYLE, width: 170, padding: "1px 4px", fontSize: 12 }}>
      {!role && <option value="custom" disabled>{scopes.join(",")}</option>}
      {KEY_ROLES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
    </select>
  );
}

/** Settings → Runners: a runner is the team's, so the owner's or an admin's to
 *  manage — and an open plane (no sign-in) has no team to own one */
function RunnersTab() {
  const apiToken = useApp((s) => s.apiToken);
  const authStatus = useQuery({ queryKey: ["auth-status", apiToken], queryFn: api.authStatus });
  const canAdmin = useCanAdmin();
  // a recipe on one of them: New session, the runner picked — anyone who may use one
  const machines = useQuery({ queryKey: ["machines"], queryFn: api.machines, retry: false });
  const usable = (machines.data?.machines ?? []).find((m) => m.team && m.usable && workerState(m, "tree_run") === "ready");
  const note = (t: string) => <div data-testid="runners-not-here" style={{ fontFamily: SANS, fontSize: 14, color: C.mut }}>{t}</div>;
  return (
    <>
      {usable && (
        <div className="flex justify-end" style={{ margin: "0 0 14px" }}>
          <button data-testid="runners-run" onClick={() => navigate("sessions/new", { runner: usable.machine_id })}
            style={btnPrimary({ fontSize: 14, padding: "6px 14px", whiteSpace: "nowrap" })}>Run on a runner</button>
        </div>
      )}
      {!authStatus.data ? null
        : !authStatus.data.auth_enabled ? note("A runner is the team's: this plane has no sign-in, so no team to own one.")
        : !canAdmin ? note("The workspace's owner or an admin adds and removes runners.")
        : <Section title="TEAM RUNNERS · machines that belong to the team"><Runners /></Section>}
    </>
  );
}

/** The team's runners: a server or a spare computer the team shares. An
 *  admin adds one — one install command, its key in it — and removes it
 *  (its key revoked, its machine gone). Who may queue work on them is the
 *  workspace's "who may". */
function Runners() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["runners"], queryFn: api.runners, refetchInterval: 10_000, retry: false });
  const [secret, setSecret] = useState<string | null>(null);
  const [knows, setKnows] = useState(0);
  const os = useSetupOs();
  const add = useMutation({
    // the person's devices go in the command: the runner pairs them as it connects
    mutationFn: async () => {
      const invite = await inviteDevices().catch(() => null);
      const r = await api.addRunner(invite?.box);
      return { ...r, secret: invite ? `${r.secret}+${invite.code}` : r.secret, devices: invite?.devices ?? 0 };
    },
    onSuccess: (r) => { setSecret(r.secret); setKnows(r.devices); void qc.invalidateQueries({ queryKey: ["runners"] }); },
  });
  const addOnce = useOneAtATime(add);
  // removing deletes only the plane's sealed copy of its GitHub token: said after, too
  const [removed, setRemoved] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: api.removeRunner,
    onSuccess: (r) => {
      setSecret(null);
      setRemoved(r.github_token ?? null);
      void qc.invalidateQueries({ queryKey: ["runners"] });
      void qc.invalidateQueries({ queryKey: ["machines"] });
    },
  });
  const runners = q.data?.runners ?? [];
  // the free plan has one runner: a second is the Coding plan (the plane refuses it too)
  const ent = useQuery({ queryKey: ["entitlements"], queryFn: api.entitlements, retry: false });
  const atFreeLimit = ent.data?.free === true && runners.length >= 1;
  // a runner's accounts, as its heartbeat reported them: which one its jobs use is the admins' to set
  const machines = useQuery({ queryKey: ["machines"], queryFn: api.machines, retry: false });
  const reported = (id: string) => (machines.data?.machines ?? []).find((x) => x.machine_id === id && (x.accounts?.length ?? 0) > 0);
  return (
    <div data-testid="runners" style={{ fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.6 }}>
      <div style={{ marginBottom: 10 }}>
        A runner works for the team, not for one person: whoever may queue work on the team&apos;s runners
        (workspace → who may) picks it when they start a tree. It does one job at a time.
        Whoever adds it can also chat with an agent on it, as on a laptop.
      </div>
      {runners.length === 0 && !q.isLoading && (
        <div data-testid="runners-none" style={{ color: C.dim, marginBottom: 8 }}>no runner yet</div>
      )}
      {runners.map((r) => {
        const m = r.machines[0];
        return (
          <div key={r.key_id} data-testid="runner" className="flex gap-2 items-center flex-wrap"
            style={{ padding: "5px 0", borderTop: `1px solid ${C.line}` }}>
            <span aria-label={m?.online ? "on" : "off"} style={{ color: m?.online ? C.green : C.dim }}>
              {m?.online ? "●" : "○"}
            </span>
            <span data-testid="runner-name" style={{ color: m ? C.text : C.dim, overflowWrap: "anywhere" }}>
              {m ? m.host || m.machine_id : "waiting for it to connect"}
            </span>
            {m && <span style={{ color: C.dim }}>{m.online ? "on" : `last seen ${localDate(m.last_seen)}`}</span>}
            <span style={{ color: C.dim }}>added {localDate(r.created_ts)}</span>
            {m && <OnCall machineId={m.machine_id} responders={m.responders ?? []} admins={q.data?.admins ?? []} />}
            {m && <RunnerKey machineId={m.machine_id} fingerprint={m.seal_key_fingerprint ?? null} pending={m.pending_seal_key ?? null} />}
            {m && <RunnerToken machineId={m.machine_id} sealKey={m.seal_key ?? null} secret={m.secrets?.GH_TOKEN ?? null} />}
            {m && <RunnerRepos machineId={m.machine_id} repos={m.repos ?? []} hooks={m.github ?? []} />}
            {m && reported(m.machine_id) && (
              <div data-testid="runner-accounts" style={{ flexBasis: "100%", minWidth: 0, maxWidth: "100%", marginTop: 4 }}>
                <MachineCard machine={reported(m.machine_id)!} />
              </div>
            )}
            <button data-testid="runner-remove" disabled={remove.isPending}
              onClick={async () => {
                const token = m?.secrets?.GH_TOKEN
                  ? " This deletes only the plane's sealed copy of its GitHub token: revoke the token itself at GitHub too."
                  : "";
                if (await askConfirm(`Remove ${m?.host || "this runner"}? Its key stops working, its queued jobs are cancelled and a running one is stopped.${token}`)) {
                  remove.mutate(r.key_id);
                }
              }}
              style={{ marginLeft: "auto", background: "none", border: "none", padding: 0, cursor: "pointer",
                fontFamily: SANS, fontSize: 13, color: C.steel }}>remove</button>
          </div>
        );
      })}
      {secret ? (
        <div data-testid="runner-install" style={{ marginTop: 10 }}>
          <div style={{ marginBottom: 4 }}>on the runner, in a terminal:</div>
          <WhereToPaste testId="runner-where" />
          <MachineCommand testId="runner-cmd" cmd={setupCommand(secret, true, os)} connectHint={false}
            shown={shortened(setupCommand(secret, true, os))} />
          <div style={{ color: C.amber, fontSize: 12, margin: "4px 0 8px" }}>
            shown once — its key is in it; the runner shows up above once it connects
          </div>
          {knows > 0 && (
            <div data-testid="runner-knows" style={{ marginBottom: 8 }}>
              {knows === 1 ? "It will know this device" : `It will know this device and ${knows - 1} more of yours`}
              {" "}— no code to scan: chat with it from New session.
            </div>
          )}
          <SetupSteps testId="runner-steps" cmd={setupSteps(secret, true)} />
        </div>
      ) : (
        <div className="flex gap-3 items-center flex-wrap" style={{ marginTop: 8 }}>
          <button data-testid="runner-add" onClick={() => addOnce()} disabled={add.isPending || atFreeLimit}
            style={btn({ color: atFreeLimit ? C.dim : C.steel, borderColor: atFreeLimit ? C.line : C.steel,
              fontSize: 13, padding: "4px 12px" })}>
            {add.isPending ? "…" : "Add a runner"}
          </button>
          {atFreeLimit && (
            <button type="button" data-testid="runner-add-plan" onClick={() => navigate("pricing?for=coding")}
              style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.amber,
                fontFamily: SANS, fontSize: 12 }}>
              the free plan has 1 runner — more are on the Coding plan →
            </button>
          )}
        </div>
      )}
      {removed && (
        <div data-testid="runner-removed-token" style={{ color: C.amber, marginTop: 8 }}>
          {removed}{" "}
          <a href="https://github.com/settings/personal-access-tokens" target="_blank" rel="noopener noreferrer"
            style={{ color: C.steel }}>your tokens on GitHub</a>
        </div>
      )}
      {(add.isError || remove.isError) && (
        <div style={{ color: C.red }}>{errorWords(((add.error ?? remove.error) as Error).message)}</div>
      )}
    </div>
  );
}

/** The key a runner's secrets are sealed to, by its fingerprint — what
 *  `axor-wrap` prints on the runner, for an admin to compare. A different key
 *  the runner reports later is not used until an admin accepts it here: until
 *  then its token stays sealed to the key it had. */
function RunnerKey({ machineId, fingerprint, pending }: {
  machineId: string; fingerprint: string | null;
  pending: { key: string; fingerprint: string; ts: string | null } | null;
}) {
  const qc = useQueryClient();
  const decide = useMutation({
    mutationFn: (d: "accept" | "reject") => api.decideRunnerSealKey(machineId, d, pending!.key),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["runners"] }),
  });
  if (!fingerprint && !pending) return null;
  const link = { background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS, fontSize: 13, color: C.steel };
  return (
    <div data-testid="runner-key" className="flex gap-2 items-center flex-wrap" style={{ flexBasis: "100%", fontSize: 13 }}>
      <span style={{ color: C.dim }}>its key:</span>
      <span data-testid="runner-key-fingerprint" style={{ color: C.text }}>{fingerprint ?? "none yet"}</span>
      {pending && (
        <span data-testid="runner-key-pending" className="flex gap-2 items-center flex-wrap" style={{ color: C.amber }}>
          this runner reports a new key <b>{pending.fingerprint}</b>{pending.ts ? ` (${localDate(pending.ts)})` : ""} —
          compare it with what the runner prints
          <button data-testid="runner-key-accept" style={link} disabled={decide.isPending}
            onClick={async () => {
              if (await askConfirm(`Accept the key ${pending.fingerprint}? Its GitHub token stays sealed to the old key: set it again after.`)) decide.mutate("accept");
            }}>accept</button>
          <button data-testid="runner-key-reject" style={link} disabled={decide.isPending}
            onClick={() => decide.mutate("reject")}>reject</button>
        </span>
      )}
      {decide.isError && <span style={{ color: C.red }}>{errorWords((decide.error as Error).message)}</span>}
    </div>
  );
}

// what a runner's GitHub token needs: fine-grained, the team's repositories only
const TOKEN_PAGE = "https://github.com/settings/personal-access-tokens/new";

/** A runner's own GitHub token: set, replaced, removed — never shown. Typed
 *  here (the one place on the page that takes typing), sealed in this browser
 *  to the runner's key, and sent only sealed: the plane cannot open it. The
 *  runner opens it for a job and its agents get it as GH_TOKEN. */
function RunnerToken({ machineId, sealKey, secret }: {
  machineId: string; sealKey: string | null; secret: { ts: string | null; stale: boolean } | null;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  // what is typed stays in the field alone — never in state, never in the
  // page's markup — and is cleared once sealed, whatever the answer
  const field = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState(false);
  const clear = () => { if (field.current) field.current.value = ""; setTyped(false); };
  const save = useMutation({
    mutationFn: async () => {
      const value = field.current?.value.trim() ?? "";
      clear();
      const sealed = await sealForRunner(sealKey!, machineId, "GH_TOKEN", value);
      return api.setRunnerSecret(machineId, "GH_TOKEN", sealed, sealKey!);
    },
    onSuccess: () => { setOpen(false); void qc.invalidateQueries({ queryKey: ["runners"] }); },
  });
  const remove = useMutation({
    mutationFn: () => api.removeRunnerSecret(machineId, "GH_TOKEN"),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["runners"] }),
  });
  const link = { background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: MONO, fontSize: 13, color: C.steel };
  return (
    <div data-testid="runner-token" className="flex gap-2 items-center flex-wrap" style={{ flexBasis: "100%", fontSize: 13 }}>
      <span style={{ color: C.dim }}>GitHub token:</span>
      {!sealKey ? (
        <span data-testid="runner-token-state" style={{ color: C.mut }}>update axor-wrap on this runner to give it one</span>
      ) : (
        <>
          <span data-testid="runner-token-state" style={{ color: secret?.stale ? C.amber : secret ? C.text : C.mut }}>
            {!secret ? "not set" : secret.stale ? "sealed to a key this runner no longer has — set it again"
              : `set${secret.ts ? ` · rotated ${localDate(secret.ts)}` : ""}`}
          </span>
          {!open && (
            <button data-testid="runner-token-set" style={link} onClick={() => setOpen(true)}>{secret ? "Replace" : "Set"}</button>
          )}
          {secret && !open && (
            <button data-testid="runner-token-remove" style={link} disabled={remove.isPending}
              onClick={async () => {
                if (await askConfirm("Remove this runner's GitHub token? Its next jobs run without one.")) remove.mutate();
              }}>Remove</button>
          )}
        </>
      )}
      {open && sealKey && (
        <form data-testid="runner-token-form" style={{ flexBasis: "100%", color: C.mut, lineHeight: 1.6 }}
          onSubmit={(e) => { e.preventDefault(); if (typed) save.mutate(); }}>
          <div>
            A fine-grained token for the team&apos;s repositories only, with <b>Contents</b> and{" "}
            <b>Pull requests</b> set to read and write.{" "}
            <a data-testid="runner-token-github" href={TOKEN_PAGE} target="_blank" rel="noopener noreferrer"
              style={{ color: C.steel }}>Make one on GitHub</a>
          </div>
          <div className="flex gap-2 items-center flex-wrap" style={{ marginTop: 4 }}>
            <input data-testid="runner-token-input" type="password" aria-label="GitHub token" autoComplete="off"
              spellCheck={false} ref={field} onChange={(e) => setTyped(!!e.target.value.trim())} placeholder="github_pat_…"
              style={{ ...INPUT_STYLE, width: 260, maxWidth: "100%" }} />
            <button data-testid="runner-token-save" type="submit" disabled={!typed || save.isPending}
              style={btn({ color: C.steel, borderColor: C.steel, fontSize: 13, padding: "2px 10px" })}>
              {save.isPending ? "…" : "Save"}
            </button>
            <button type="button" style={link} onClick={() => { clear(); setOpen(false); }}>cancel</button>
          </div>
          <div style={{ color: C.dim, fontSize: 12 }}>
            sealed in this browser to the runner&apos;s key: the plane keeps only what it cannot read, and it is
            never shown again. Its jobs get it as GH_TOKEN, for the job only.
          </div>
        </form>
      )}
      {(save.isError || remove.isError) && (
        <span style={{ color: C.red }}>{errorWords(((save.error ?? remove.error) as Error).message)}</span>
      )}
    </div>
  );
}

// what GitHub sends a connected repository's hook
const GITHUB_EVENTS = ["Issues", "Issue comments", "Pull request review comments"];

/** The GitHub repositories connected to a runner (runner plan B1): an issue
 *  labeled `axor`, or an `@axor …` comment by the repository's people, queues
 *  a job on it. Connected by picking one of the repositories the runner
 *  reports — never typed; the webhook's secret is made by the plane and shown
 *  here once (on connecting, and on each rotate), with what to set on GitHub. */
function RunnerRepos({ machineId, repos, hooks }: {
  machineId: string; repos: { path: string; repo: string }[]; hooks: GitHubHook[];
}) {
  const qc = useQueryClient();
  // the secret lives here only until "Done": never in the list, never fetched again
  const [shown, setShown] = useState<(GitHubHook & { secret: string }) | null>(null);
  const done = (r: GitHubHook & { secret: string }) => { setShown(r); void qc.invalidateQueries({ queryKey: ["runners"] }); };
  const connect = useMutation({ mutationFn: (path: string) => api.connectRunnerRepo(machineId, path), onSuccess: done });
  const rotate = useMutation({ mutationFn: (hookId: string) => api.rotateRunnerRepo(machineId, hookId), onSuccess: done });
  const remove = useMutation({
    mutationFn: (hookId: string) => api.removeRunnerRepo(machineId, hookId),
    onSuccess: (_r, hookId) => {
      if (shown?.hook_id === hookId) setShown(null);
      void qc.invalidateQueries({ queryKey: ["runners"] });
    },
  });
  const left = repos.filter((r) => !hooks.some((h) => h.path === r.path || h.repo === r.repo));
  const link = { background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: SANS, fontSize: 13, color: C.steel };
  const err = connect.error ?? rotate.error ?? remove.error;
  return (
    <div data-testid="runner-github" className="flex gap-2 items-center flex-wrap" style={{ flexBasis: "100%", fontSize: 13 }}>
      <span style={{ color: C.dim }}>GitHub:</span>
      {hooks.length === 0 && <span data-testid="runner-github-none" style={{ color: C.mut }}>no repository connected</span>}
      {hooks.map((h) => (
        <span key={h.hook_id} data-testid="runner-github-repo" className="flex gap-2 items-center flex-wrap"
          style={{ border: `1px solid ${C.line}`, borderRadius: 20, padding: "0 8px", maxWidth: "100%" }}>
          <span style={{ color: C.text, overflowWrap: "anywhere" }}>{h.repo}</span>
          <span data-testid="runner-github-last" style={{ color: C.dim }}>
            {h.last_ts ? `last delivery ${localDate(h.last_ts)}${h.last_event ? ` (${h.last_event})` : ""}` : "no delivery yet"}
          </span>
          <button data-testid="runner-github-rotate" style={link} disabled={rotate.isPending}
            onClick={async () => {
              if (await askConfirm(`A new secret for ${h.repo}? The old one stops working at once — set the new one on GitHub.`)) {
                rotate.mutate(h.hook_id);
              }
            }}>new secret</button>
          <button data-testid="runner-github-remove" style={link} disabled={remove.isPending}
            onClick={async () => {
              if (await askConfirm(`Disconnect ${h.repo}? Its issues stop reaching this runner; remove the webhook on GitHub too.`)) {
                remove.mutate(h.hook_id);
              }
            }}>remove</button>
        </span>
      ))}
      {left.length > 0 && !shown && (
        <select value="" aria-label="Connect a repository" data-testid="runner-github-connect" disabled={connect.isPending}
          onChange={(e) => e.target.value && connect.mutate(e.target.value)}
          style={{ ...INPUT_STYLE, width: 200, maxWidth: "100%", padding: "1px 4px" }}>
          <option value="">+ Connect a repository…</option>
          {left.map((r) => <option key={r.path} value={r.path}>{r.repo}</option>)}
        </select>
      )}
      {left.length === 0 && hooks.length === 0 && (
        <span data-testid="runner-github-nothing" style={{ color: C.dim }}>
          it reports no repository with a GitHub remote yet
        </span>
      )}
      {shown && <GitHubSteps hook={shown} onDone={() => setShown(null)} />}
      {err && <span style={{ color: C.red }}>{errorWords((err as Error).message)}</span>}
    </div>
  );
}

/** What to set on GitHub for a connected repository, with its secret — shown once. */
function GitHubSteps({ hook, onDone }: { hook: GitHubHook & { secret: string }; onDone: () => void }) {
  const url = hook.url ?? `${window.location.origin}${hook.url_path}`;
  const local = /^https?:\/\/(localhost|127\.|\[::1\])/.test(url);
  return (
    <div data-testid="runner-github-setup" style={{ flexBasis: "100%", color: C.mut, lineHeight: 1.6, marginTop: 4 }}>
      <ol style={{ margin: 0, paddingLeft: 18 }}>
        <li>
          On GitHub, open{" "}
          <a data-testid="runner-github-hooks" href={`https://github.com/${hook.repo}/settings/hooks/new`}
            target="_blank" rel="noopener noreferrer" style={{ color: C.steel, overflowWrap: "anywhere" }}>
            {hook.repo} → Settings → Webhooks → Add webhook
          </a>
        </li>
        <li>
          Payload URL:
          <MachineCommand testId="runner-github-url" cmd={url} connectHint={false} />
          {local && (
            <div style={{ color: C.amber, fontSize: 12 }}>
              GitHub cannot reach this address — use the plane&apos;s public address (AXOR_PUBLIC_URL)
            </div>
          )}
        </li>
        <li>Content type: <b style={{ color: C.text }}>application/json</b></li>
        <li>
          Secret:
          <MachineCommand testId="runner-github-secret" cmd={hook.secret} connectHint={false} />
          <div style={{ color: C.amber, fontSize: 12 }}>shown once — copy it now; a new one can be made later</div>
        </li>
        <li>
          Which events: <b style={{ color: C.text }}>Let me select individual events</b>, then only{" "}
          <span data-testid="runner-github-events" style={{ color: C.text }}>{GITHUB_EVENTS.join(", ")}</span>.
          Keep <b style={{ color: C.text }}>Active</b> on and press <b style={{ color: C.text }}>Add webhook</b>.
        </li>
      </ol>
      <div style={{ marginTop: 4 }}>
        Then label an issue <b style={{ color: C.text }}>axor</b>, or comment <b style={{ color: C.text }}>@axor</b> and what
        to do: this runner works on it. Only the repository&apos;s owner, members and collaborators can start it.
      </div>
      <button data-testid="runner-github-done" onClick={onDone}
        style={btn({ color: C.steel, borderColor: C.steel, fontSize: 13, padding: "2px 10px", marginTop: 6 })}>
        Done
      </button>
    </div>
  );
}

/** Who is on call for a runner: what its jobs ask — a call a rule refused —
 *  and their incidents go to each of them, and the first to answer decides.
 *  Picked from the workspace's people; none named: its admins. */
function OnCall({ machineId, responders, admins }: { machineId: string; responders: string[]; admins: string[] }) {
  const qc = useQueryClient();
  const email = useApp((s) => s.identityEmail);
  const me = useQuery({ queryKey: ["identity-me"], queryFn: api.identityMe, enabled: !!email, retry: false });
  const org = me.data?.active_org ?? "";
  const members = useQuery({ queryKey: ["org-members", org], queryFn: () => api.orgMembers(org),
                             enabled: !!org, retry: false });
  const save = useMutation({
    mutationFn: (people: string[]) => api.setRunnerResponders(machineId, people),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["runners"] }),
  });
  // on the free plan the admins are on call: picking people is the Coding plan
  const ent = useQuery({ queryKey: ["entitlements"], queryFn: api.entitlements, retry: false });
  const free = ent.data?.free === true;
  // a viewer cannot answer: everyone else of the workspace can be on call
  const left = (members.data?.members ?? []).filter((p) => p.role !== "viewer" && !responders.includes(p.email))
    .map((p) => p.email);
  return (
    <div data-testid="runner-oncall" className="flex gap-2 items-center flex-wrap" style={{ flexBasis: "100%", fontSize: 13 }}>
      <span style={{ color: C.dim }}>on call:</span>
      {responders.length === 0 && (
        <span data-testid="runner-oncall-admins" style={{ color: C.mut, overflowWrap: "anywhere" }}>
          the workspace&apos;s admins{admins.length ? ` (${admins.join(", ")})` : ""}
        </span>
      )}
      {responders.map((p) => (
        <span key={p} data-testid="runner-responder" style={{ color: C.steel, border: `1px solid ${C.line}`, borderRadius: 20,
          padding: "0 7px", overflowWrap: "anywhere" }}>
          {p}
          <button aria-label={`take ${p} off call`} disabled={save.isPending}
            onClick={() => save.mutate(responders.filter((x) => x !== p))}
            style={{ background: "none", border: "none", padding: "0 0 0 5px", cursor: "pointer", color: C.dim, fontFamily: SANS }}>
            ×
          </button>
        </span>
      ))}
      {left.length > 0 && (
        <select value="" aria-label="put someone on call" data-testid="runner-oncall-add" disabled={save.isPending || free}
          title={free ? "picking who is on call is on the Coding plan" : undefined}
          onChange={(e) => e.target.value && save.mutate([...responders, e.target.value])}
          style={{ ...INPUT_STYLE, width: 160, maxWidth: "100%", padding: "1px 4px" }}>
          <option value="">+ a person…</option>
          {left.map((e) => <option key={e} value={e}>{e}</option>)}
        </select>
      )}
      {free && (
        <button type="button" data-testid="runner-oncall-plan" onClick={() => navigate("pricing?for=coding")}
          style={{ background: "none", border: "none", padding: 0, cursor: "pointer", color: C.amber,
            fontFamily: SANS, fontSize: 12 }}>
          picking who is on call: Coding plan →
        </button>
      )}
      {save.isError && <span style={{ color: C.red }}>{errorWords((save.error as Error).message)}</span>}
    </div>
  );
}

/** A member's own keys: one per machine, ingest only, theirs to revoke. */
function MyKeys() {
  const qc = useQueryClient();
  const mine = useQuery({ queryKey: ["my-keys"], queryFn: api.myKeys, retry: false });
  const [made, setMade] = useState<{ secret: string; keyId: string } | null>(null);
  const secret = made?.secret ?? null;
  const mint = useMutation({
    mutationFn: api.createMyKey,
    onSuccess: (r) => { setMade({ secret: r.secret, keyId: r.key_id }); void qc.invalidateQueries({ queryKey: ["my-keys"] }); },
  });
  const mintOnce = useOneAtATime(mint);
  const phone = useOnPhone();
  const os = useSetupOs();
  const revoke = useMutation({
    mutationFn: api.revokeMyKey,
    onSuccess: (_r, keyId) => {
      setMade((m) => (m?.keyId === keyId ? null : m));  // QA-066
      void qc.invalidateQueries({ queryKey: ["my-keys"] });
    },
  });
  return (
    <div data-testid="my-keys" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
      <div style={{ marginBottom: 8 }}>A key for your machine, with what your role can do: your agents report, and you see and steer them.</div>
      {/* a key is made where it is put to use: on the computer */}
      {phone ? <div style={{ marginBottom: 8 }}><SetupOnLaptop for="coding" testId="my-key-setup" /></div> : secret ? (
        <>
          <WhereToPaste testId="my-key-where" />
          <pre data-testid="my-key-connect" style={{ background: C.bg, border: `1px solid ${C.line}`, borderRadius: 5,
            padding: "8px 10px", margin: "0 0 4px", color: C.text, whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
            {setupCommand(secret, true, os)}
          </pre>
          <div style={{ color: C.amber, fontSize: 12, marginBottom: 8 }}>
            shown once — run it in a terminal on your laptop now; after that, everything runs from here
          </div>
          <div style={{ marginBottom: 8 }}><SetupSteps testId="my-key-steps" cmd={setupSteps(secret, true)} /></div>
        </>
      ) : (
        <button data-testid="my-key-create" onClick={() => mintOnce()} disabled={mint.isPending}
          style={btn({ color: C.steel, borderColor: C.steel, fontSize: 12, padding: "4px 10px", marginBottom: 8 })}>
          {mint.isPending ? "…" : "create a key for this machine"}
        </button>
      )}
      {mint.isError && <div style={{ color: C.red }}>{(mint.error as Error).message}</div>}
      {(mine.data ?? []).map((k) => (
        <div key={k.key_id} className="flex gap-3 items-center" style={{ fontSize: 13, marginTop: 4 }}>
          <span style={{ color: C.text }}>{k.key_id}</span>
          <span style={{ color: C.dim }}>{localDate(k.created_ts)}</span>
          <button onClick={() => revoke.mutate(k.key_id)} disabled={revoke.isPending} style={{ background: "none", border: "none", padding: 0,
            cursor: "pointer", fontFamily: SANS, fontSize: 13, color: C.steel }}>
            {revoke.isPending && revoke.variables === k.key_id ? "revoking…" : "revoke"}</button>
        </div>
      ))}
    </div>
  );
}

/** API keys, minted for what they are for, with the lines to put them to use. */
function AgentKeys({ journey, menuAll }: { journey: Journey | null; menuAll: boolean }) {
  const qc = useQueryClient();
  const apiToken = useApp((s) => s.apiToken);
  const authStatus = useQuery({ queryKey: ["auth-status", apiToken], queryFn: api.authStatus });
  const admin = (authStatus.data?.scopes ?? []).includes("admin");
  const on = authStatus.data?.auth_enabled === true && authStatus.data?.authenticated === true && admin;
  const presets = PRESETS.filter((p) => !journey || menuAll || p.for.includes(journey));
  const [preset, setPreset] = useState(presets[0]?.id ?? "custom");
  const p = PRESETS.find((x) => x.id === preset) ?? PRESETS[PRESETS.length - 1];
  const [scopes, setScopes] = useState<string[]>(p.scopes);
  const [label, setLabel] = useState("");
  const [node, setNode] = useState("");
  const [minted, setMinted] = useState<{ secret: string; preset: string; keyId: string } | null>(null);
  // the copy icon said nothing when it copied (QA-369)
  const [keyCopied, setKeyCopied] = useState<string | null>(null);
  const keys = useQuery({ queryKey: ["api-keys"], queryFn: api.listKeys, enabled: on, retry: false });
  const keysAudit = useQuery({ queryKey: ["api-keys-audit"], queryFn: () => api.keysAudit(), enabled: on, retry: false });
  const mint = useMutation({
    mutationFn: () => api.createKey(preset === "custom" ? scopes : p.scopes, label || p.label, p.node ? node.trim() : undefined),
    onSuccess: (r) => {
      setMinted({ secret: r.secret, preset, keyId: r.key_id });
      void qc.invalidateQueries({ queryKey: ["api-keys"] });
      void qc.invalidateQueries({ queryKey: ["api-keys-audit"] });
    },
  });
  const mintOnce = useOneAtATime(mint);
  const phone = useOnPhone();
  const os = useSetupOs();
  const revoke = useMutation({
    mutationFn: (keyId: string) => api.revokeKey(keyId),
    onSuccess: (_r, keyId) => {
      // its "shown once" command works no more: not left on screen (QA-066)
      setMinted((m) => (m?.keyId === keyId ? null : m));
      void qc.invalidateQueries({ queryKey: ["api-keys"] });
      void qc.invalidateQueries({ queryKey: ["api-keys-audit"] });
    },
  });
  if (authStatus.data && !authStatus.data.auth_enabled) {
    return (
      <div data-testid="keys-open" style={{ fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.7 }}>
        This plane is open — no key needed.{phone ? <div className="mt-2"><SetupOnLaptop for="coding" testId="keys-setup" /></div> : <>
        {" "}A developer's machine:
        <div style={{ marginTop: 8 }}><WhereToPaste testId="keys-open-where" /></div>
        <pre style={{ background: C.bg, border: `1px solid ${C.line}`, borderRadius: 5, padding: "8px 10px", margin: "8px 0 0", color: C.text,
          whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
          {setupCommand(null, false, os)}
        </pre>
        <SetupSteps testId="keys-open-steps" cmd={setupSteps(null, false)} />
        <div style={{ marginTop: 8 }}>A production agent's process: <span style={{ color: C.text }}>AXOR_PLANE_URL={PLANE_URL}</span></div>
        </>}
      </div>
    );
  }
  if (!on) {
    // a viewer has no key of their own: the plane refuses one (QA-064)
    if (authStatus.data?.authenticated && !(authStatus.data.scopes ?? []).includes("ingest")) {
      return (
        <div data-testid="keys-viewer" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
          As a viewer you watch the team&apos;s agents and connect none — an owner or admin can make you a
          member, who makes a key for their own machine.
        </div>
      );
    }
    return authStatus.data?.authenticated && !authStatus.data.guest ? <MyKeys /> : (
      <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
        Sign in to make a key for your machine.
      </div>
    );
  }
  const env = minted
    ? minted.preset === "node"
      ? `export AXOR_PLANE_URL=${PLANE_URL}\nexport AXOR_NODE_ID=${node.trim()}\nexport AXOR_INGEST_KEY=${minted.secret}`
      : minted.preset === "ci"
        ? `AXOR_PLANE_URL=${PLANE_URL}\nAXOR_INGEST_KEY=${minted.secret}   # as CI secrets`
        : setupCommand(minted.secret, true, os)
    : "";
  return (
    <div data-testid="agent-keys">
      {/* a key is made where it is put to use: on the computer; its list stays */}
      {phone ? <div className="mb-3"><SetupOnLaptop for={journey === "production" ? "production" : "coding"} testId="agent-keys-setup" /></div> : <>
      <div className="flex gap-2 flex-wrap mb-2">
        {presets.map((x) => (
          <button key={x.id} onClick={() => { setPreset(x.id); setScopes(x.scopes); setMinted(null); }}
            data-testid={`key-preset-${x.id}`}
            style={btn({ color: preset === x.id ? C.steel : C.dim, borderColor: preset === x.id ? C.steel : C.line, fontSize: 12, padding: "4px 10px" })}>
            {x.label}
          </button>
        ))}
      </div>
      <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginBottom: 8 }}>{p.words}</div>
      <div className="flex items-center gap-2 flex-wrap mb-2">
        {preset === "custom" && KEY_SCOPES.map((sc) => (
          <button key={sc} onClick={() => setScopes((cur) => cur.includes(sc) ? cur.filter((x) => x !== sc) : [...cur, sc])}
            style={btn({ color: scopes.includes(sc) ? C.steel : C.dim, borderColor: scopes.includes(sc) ? C.steel : C.line, fontSize: 12, padding: "4px 10px" })}>
            {sc}
          </button>
        ))}
        {p.node && (
          <input value={node} onChange={(e) => setNode(e.target.value)} placeholder="the agent's node id" aria-label="node id"
            style={{ ...INPUT_STYLE, width: 200, fontSize: 13, padding: "4px 8px" }} />
        )}
        <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="label" aria-label="key label"
          style={{ ...INPUT_STYLE, width: 140, fontSize: 13, padding: "4px 8px" }} />
        <button onClick={() => mintOnce()} data-testid="key-mint"
          disabled={(preset === "custom" && scopes.length === 0) || (p.node && !node.trim()) || mint.isPending}
          style={btn({ color: C.steel, fontSize: 13 })}>
          {mint.isPending ? <Loader2 size={12} className="animate-spin" /> : null} make a key
        </button>
      </div>
      {minted && (
        <div data-testid="key-minted" className="mb-3 p-2" style={{ background: C.panel2, border: `1px solid ${C.line}`, borderRadius: 5 }}>
          <div className="flex items-center gap-2" style={{ fontFamily: SANS, fontSize: 12, color: C.amber, marginBottom: 4 }}>
            shown once — copy it now
            <button type="button" data-testid="key-copy" aria-label="copy the key"
              onClick={() => { void navigator.clipboard?.writeText(env); setKeyCopied(minted.keyId); }}
              style={{ background: "none", border: "none", padding: 0, cursor: "pointer", display: "inline-flex",
                       alignItems: "center", gap: 4, fontFamily: SANS, fontSize: 12, color: C.mut }}>
              {keyCopied === minted.keyId ? <><Check size={12} style={{ color: C.green }} /> copied</> : <Copy size={12} style={{ color: C.mut }} />}
            </button>
          </div>
          {minted.preset !== "node" && minted.preset !== "ci" && <WhereToPaste testId="key-minted-where" />}
          <pre style={{ margin: 0, fontFamily: MONO, fontSize: 12, color: C.green, whiteSpace: "pre-wrap", wordBreak: "break-all" }}>{env}</pre>
          {minted.preset !== "node" && minted.preset !== "ci" &&
            <SetupSteps testId="key-minted-steps" cmd={setupSteps(minted.secret, true)} />}
        </div>
      )}
      </>}
      {(keys.data ?? []).map((k) => (
        <div key={k.key_id} className="flex items-center gap-2 py-1">
          <span style={{ fontFamily: MONO, fontSize: 13, color: C.text }}>{k.key_id}</span>
          <KeyRole keyId={k.key_id} scopes={k.scopes} />
          {/* a long label wraps, not widens the page (QA-063) */}
          <span style={{ fontFamily: SANS, fontSize: 12, color: C.dim, flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
            {k.label}{k.node_id ? ` · only for ${k.node_id}` : ""}
          </span>
          <button aria-label={`revoke ${k.key_id}`} disabled={revoke.isPending}
            onClick={async () => {
              if (await askConfirm(`Revoke ${k.key_id}? Anything using it loses access.`)) revoke.mutate(k.key_id);
            }}
            style={{ background: "none", border: "none", padding: 0, cursor: "pointer" }}>
            <Trash2 size={12} style={{ color: C.dim }} />
          </button>
        </div>
      ))}
      {(mint.isError || revoke.isError) && (
        <div className="mb-2" style={{ fontFamily: SANS, fontSize: 13, color: C.red }}>
          {mint.isError ? `could not make the key: ${(mint.error as Error).message}`
            : `could not revoke it: ${(revoke.error as Error).message}`}
        </div>
      )}
      {(keysAudit.data ?? []).length > 0 && (
        <details className="mt-3" data-testid="key-lifecycle-audit">
          <summary style={{ cursor: "pointer", fontFamily: SANS, fontSize: 12, color: C.dim, letterSpacing: "0.08em" }}>
            MADE &amp; REVOKED · newest first
          </summary>
          {(keysAudit.data ?? []).map((a) => (
            <div key={a.audit_id} className="flex items-center gap-2 py-0.5">
              <span style={{ fontFamily: SANS, fontSize: 12, width: 46, color: a.action === "revoke" ? C.red : C.green }}>{a.action}</span>
              <span style={{ fontFamily: MONO, fontSize: 12, color: C.text }}>{a.key_id}</span>
              <span style={{ fontFamily: SANS, fontSize: 12, color: C.mut }}>
                {(a.scopes ?? []).join(",")}{a.node_id ? ` @${a.node_id}` : ""}
              </span>
              <span style={{ fontFamily: SANS, fontSize: 12, color: C.dim, flex: 1, textAlign: "right" }}>
                by {a.by.email ?? a.by.id ?? a.by.kind} · {localTime(a.ts, true)}
              </span>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}

const ago = (ts?: string | null) => {
  if (!ts) return "never";
  const s = Math.max(0, (Date.now() - new Date(ts).getTime()) / 1000);
  return s < 90 ? "just now" : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 172800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`;
};

/** What reports to this plane: production agents one by one — when last
 * heard from, at what level, whether they hold a key of their own — and the
 * coding agents per developer. The example's are left out. */
function Connections({ coding, prod }: { coding: boolean; prod: boolean }) {
  const nodes = useQuery({ queryKey: ["nodes"], queryFn: api.nodes, refetchInterval: 15000 });
  const apiToken = useApp((s) => s.apiToken);
  const authStatus = useQuery({ queryKey: ["auth-status", apiToken], queryFn: api.authStatus });
  const admin = authStatus.data?.auth_enabled === true && (authStatus.data?.scopes ?? []).includes("admin");
  const keys = useQuery({ queryKey: ["api-keys"], queryFn: api.listKeys, enabled: admin, retry: false });
  const bound = new Set((keys.data ?? []).map((k) => k.node_id).filter(Boolean));
  // what is reporting is the workspace's own: the product's example nodes
  // (the tree-* fleet among them) never were, and are hidden once it has its own
  // the plane's own word for an example, not its id (QA-370)
  const all = (nodes.data ?? []).filter((n) => !n.example_hidden && !n.example
    && !n.profile?.developer?.startsWith("dev-example-"));
  const agents = all.filter((n) => !n.profile || n.profile.kind === "agent");
  // coding agents per developer this month, from the seat meter (activity, not
  // heartbeats — a session that never heartbeat is still a developer's)
  const billing = useQuery({ queryKey: ["billing"], queryFn: api.billing, retry: false });
  const month = billing.data?.current?.developers ?? billing.data?.if_paid?.[0]?.developers ?? [];
  const last = new Map<string, string>();
  for (const n of all.filter((x) => x.profile?.kind === "coding")) {
    const t = n.reported?.updated_ts ?? "";
    if (t > (last.get(n.profile!.developer) ?? "")) last.set(n.profile!.developer, t);
  }
  const devs = new Map(month.map((d) => [d.developer, {
    sessions: d.sessions, agents: new Set(d.agents), last: last.get(d.developer) ?? "" }]));
  const sessionCount = month.reduce((n, d) => n + d.sessions, 0);
  const row: React.CSSProperties = { fontFamily: SANS, fontSize: 13, padding: "3px 0", borderTop: `1px solid ${C.line}` };
  return (
    <div data-testid="connections">
      {prod && (
        <div className="mb-3">
          <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginBottom: 4 }}>
            PRODUCTION AGENTS · {agents.length}
          </div>
          {agents.length === 0 && <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim }}>none has reported yet</div>}
          {agents.slice(0, 50).map((n) => {
            const stale = !n.reported || Date.now() - new Date(n.reported.updated_ts).getTime() > 120_000;
            return (
              <div key={n.node_id} data-testid={`conn-${n.node_id}`} className="flex gap-3" style={row}>
                <span style={{ color: C.text, flex: 1, overflow: "hidden", textOverflow: "ellipsis" }}>{n.node_id}</span>
                <span style={{ color: n.reported?.level && n.reported.level !== "NORMAL" ? C.amber : C.mut }}>{n.reported?.level?.toLowerCase() ?? "—"}</span>
                <span style={{ color: stale ? C.amber : C.green, width: 90, textAlign: "right" }}>{ago(n.reported?.updated_ts)}</span>
                {admin && <span style={{ color: bound.has(n.node_id) ? C.green : C.dim, width: 110, textAlign: "right" }}>
                  {bound.has(n.node_id) ? "its own key" : "a shared key"}</span>}
              </div>
            );
          })}
          {admin && agents.some((n) => !bound.has(n.node_id)) && (
            <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginTop: 4 }}>
              an agent on a shared key can speak for its neighbours — give each one its own (above, "for one production agent")
            </div>
          )}
        </div>
      )}
      {coding && (
        <div>
          <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginBottom: 4 }}>
            CODING AGENTS THIS MONTH · {devs.size} developer{devs.size === 1 ? "" : "s"}, {sessionCount} session{sessionCount === 1 ? "" : "s"}
          </div>
          {devs.size === 0 && <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim }}>no developer's agents have reported yet</div>}
          {[...devs.entries()].map(([dev, d]) => (
            <div key={dev} className="flex gap-3" style={row}>
              <span style={{ color: C.text, flex: 1 }}>{dev.slice(0, 16)}…</span>
              <span style={{ color: C.mut }}>{[...d.agents].join(", ")}</span>
              <span style={{ color: C.mut, width: 90, textAlign: "right" }}>{d.sessions} session{d.sessions === 1 ? "" : "s"}</span>
              <span style={{ color: C.dim, width: 90, textAlign: "right" }}>{d.last ? ago(d.last) : ""}</span>
            </div>
          ))}
          <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, marginTop: 4 }}>
            a developer shows as an id — the plane is never told an address
          </div>
        </div>
      )}
    </div>
  );
}

/** Each wall of this plane, up or down, with how to raise the ones that are down. */
function SecurityPosture() {
  // the owner's to read, and with the vault's token where it has one (QA-214)
  const ownKnown = useHasScopeKnown()("admin");
  const credsReadable = useVaultReadable("creds");
  const credsToken = useApp((s) => s.vaultCredsToken);
  const posture = useQuery({ queryKey: ["security-posture"], queryFn: api.securityPosture, retry: false });
  const sealing = useQuery({ queryKey: ["vault-sealing", credsToken], queryFn: api.vaultSealingKey, retry: false,
                             enabled: ownKnown && credsReadable });
  const items = [
    ...(posture.data?.items ?? []),
    // a hosted plane reports sealed custody itself (sealed_credentials)
    ...(sealing.data && !posture.data?.items.some((i) => i.id === "sealed_credentials")
      ? [{ id: "vault_custody", ok: sealing.data.envelope_mode,
      what: "tool credentials are stored sealed — the plane holds only what it cannot open",
      fix: "make a sealing key with axor-proxy vault keygen and register its public half below" }] : []),
  ];
  return (
    <>
      <PostureItems items={items} />
      {/* only the owner holds `admin`, which the vault tokens need (QA-121) —
          and not asked before the plane has said who this is: a viewer's
          every load sent it for a 403 (QA-403) */}
      {ownKnown && <VaultTokens />}
    </>
  );
}

const VAULT_WORDS: Record<"creds" | "signing", string> = {
  creds: "dispensing tool credentials",
  signing: "requesting a signature",
};

/** The workspace's own token per vault subsystem: with one, that subsystem
 *  asks for it (X-Vault-…-Token), not just an admin. Shown once; a new one
 *  cuts off whoever holds the old one. */
function VaultTokens() {
  const qc = useQueryClient();
  const tokens = useQuery({ queryKey: ["vault-tokens"], queryFn: api.vaultTokens, retry: false });
  const [shown, setShown] = useState<{ which: string; token: string; header: string } | null>(null);
  const done = () => {
    void qc.invalidateQueries({ queryKey: ["vault-tokens"] });
    void qc.invalidateQueries({ queryKey: ["security-posture"] });
  };
  const make = useMutation({ mutationFn: api.makeVaultToken,
    onSuccess: (r) => { setShown({ which: r.subsystem, token: r.token, header: r.header }); done(); } });
  const makeOnce = useOneAtATime(make);
  // dropping one token hides only its own just-shown value (QA-065)
  const drop = useMutation({ mutationFn: api.dropVaultToken,
    onSuccess: (_r, w) => { setShown((s) => (s?.which === w ? null : s)); done(); } });
  if (!tokens.data) return null;
  return (
    <div data-testid="vault-tokens" className="mt-3" style={{ fontFamily: SANS, fontSize: 13, lineHeight: 1.7 }}>
      <div style={{ color: C.mut, marginBottom: 4 }}>THIS WORKSPACE'S VAULT TOKENS</div>
      {(["creds", "signing"] as const).map((w) => {
        const t = tokens.data[w];
        return (
          <div key={w} data-testid={`vault-token-${w}`} className="flex items-center gap-2 flex-wrap">
            <span style={{ color: C.text, minWidth: 220 }}>{VAULT_WORDS[w]}</span>
            {t.deployment ? (
              <span style={{ color: C.dim }}>set by this plane's operator</span>
            ) : t.set ? (
              <>
                <span style={{ color: C.green }}>token since {t.since ? localTime(t.since) : "—"}{t.by ? ` · ${t.by}` : ""}</span>
                {/* each cuts off whoever holds the token now: asked first (QA-065) */}
                <button data-testid={`vault-token-${w}-replace`}
                  onClick={async () => { if (await askConfirm(`Replace the token for ${VAULT_WORDS[w]}? Whatever uses the current one is cut off until it gets the new one.`)) makeOnce(w); }}
                  disabled={make.isPending || drop.isPending}
                  style={btn({ color: C.text, borderColor: C.steel, fontSize: 12, padding: "2px 8px" })}>
                  <Busy on={make.isPending && make.variables === w} /> replace</button>
                <button data-testid={`vault-token-${w}-drop`}
                  onClick={async () => { if (await askConfirm(`Drop the token for ${VAULT_WORDS[w]}? From then on an admin alone may do it.`)) drop.mutate(w); }}
                  disabled={make.isPending || drop.isPending}
                  style={btn({ color: C.mut, borderColor: C.line, fontSize: 12, padding: "2px 8px" })}>
                  <Busy on={drop.isPending && drop.variables === w} /> drop</button>
              </>
            ) : (
              <button onClick={() => makeOnce(w)} data-testid={`vault-token-${w}-make`}
                disabled={make.isPending}
                style={btn({ color: C.text, borderColor: C.steel, fontSize: 12, padding: "2px 8px" })}>
                <Busy on={make.isPending && make.variables === w} /> make a token</button>
            )}
          </div>
        );
      })}
      {shown && (
        <div data-testid="vault-token-shown" className="mt-2 p-2" style={{ border: `1px solid ${C.amber}`, borderRadius: 10, overflowWrap: "anywhere" }}>
          <div style={{ color: C.amber }}>shown once — give it to whatever calls the vault, as {shown.header}:</div>
          <div style={{ color: C.text }}>{shown.token}</div>
          <div style={{ color: C.dim }}>for axor-proxy: AXOR_VAULT_{shown.which.toUpperCase()}_TOKEN=…</div>
        </div>
      )}
      {(make.isError || drop.isError) && (
        <div style={{ color: C.red }}>{((make.error ?? drop.error) as Error).message}</div>
      )}
    </div>
  );
}

/** The posture's items, up or down. */
function PostureItems({ items }: { items: { id: string; ok: boolean; what: string; fix: string }[] }) {
  if (!items.length) return <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim }}>…</div>;
  const down = items.filter((i) => !i.ok).length;
  return (
    <div data-testid="security-posture">
      <div style={{ fontFamily: SANS, fontSize: 13, color: down ? C.amber : C.green, marginBottom: 8 }}>
        {down ? `${down} of ${items.length} down — fine on your own machine, not for a deployment` : "every wall is up"}
      </div>
      {items.map((i) => (
        <div key={i.id} data-testid={`posture-${i.id}`} className="flex gap-2" style={{ fontFamily: SANS, fontSize: 13, lineHeight: 1.6, padding: "2px 0" }}>
          <span style={{ color: i.ok ? C.green : C.amber, width: 14 }}>{i.ok ? "✓" : "○"}</span>
          <span style={{ color: i.ok ? C.mut : C.text, flex: 1 }}>
            {i.what}
            {!i.ok && <span style={{ color: C.dim }}> — {i.fix}</span>}
          </span>
        </div>
      ))}
    </div>
  );
}

// Federation vault (spec v2 Ch.5): TWO panes, visibly separate — "manage our
// API keys" must never be conflated with "manage who can command the
// federation". The separation is backend-enforced (separate credentials);
// the UI mirrors it structurally.
function FederationVault() {
  // The vault's setup — enrolling credentials, keys under custody, the sign
  // audit — is the owner's (`admin`); members and admins sign with what is
  // there (`operate`). They were shown every form and refused by each (QA-121).
  const canOwn = useHasScope()("admin");
  const ownKnown = useHasScopeKnown()("admin");
  // Both reads are gated by the signing-token, so it is part of the key:
  // typing the token refetches instead of leaving a stale 403 on screen.
  const vaultSigningToken = useApp((s) => s.vaultSigningToken);
  // ...and not asked without it, where the workspace made one (QA-214)
  const signingReadable = useVaultReadable("signing");
  const keys = useQuery({
    queryKey: ["vault-keys", vaultSigningToken], queryFn: api.vaultSigningKeys, enabled: signingReadable,
  });
  const audit = useQuery({
    queryKey: ["vault-audit", vaultSigningToken], queryFn: () => api.vaultSigningAudit(),
    enabled: ownKnown && signingReadable,
  });
  const qc = useQueryClient();

  // Signed command posture (protocol §6). The token authorizes sign requests;
  // the key_id selects which custody key signs. Both persist in the store so the
  // command path (api.command / api.appendFact) can sign without prompting.
  const signingKeyId = useApp((s) => s.signingKeyId);
  const setSigningKeyId = useApp((s) => s.setSigningKeyId);
  const setVaultSigningToken = useApp((s) => s.setVaultSigningToken);
  const [newKeyId, setNewKeyId] = useState("");
  const [newKeyOps, setNewKeyOps] = useState("op_ui");

  const createKey = useMutation({
    mutationFn: () =>
      api.createSigningKey(
        newKeyId.trim(),
        newKeyOps.split(",").map((s) => s.trim()).filter(Boolean),
      ),
    onSuccess: (r) => {
      setSigningKeyId(r.key_id);
      setNewKeyId("");
      void qc.invalidateQueries({ queryKey: ["vault-keys"] });
    },
  });
  const createKeyOnce = useOneAtATime(createKey);

  const signedPosture = Boolean(signingKeyId);
  return (
    <div className="flex gap-4 mb-4 stack-narrow" data-testid="federation-vault" style={{ alignItems: "stretch" }}>
      {canOwn ? <ToolCredentials /> : (
        <div data-testid="vault-owner-only" className="p-4" style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, flex: 1, minWidth: 0, fontFamily: SANS, fontSize: 13, color: C.mut, lineHeight: 1.6 }}>
          <div style={{ fontSize: 12, color: C.dim, letterSpacing: "0.1em", marginBottom: 8 }}>TOOL CREDENTIALS</div>
          The workspace owner enrols, rotates and registers the keys for tool credentials. You sign
          your own commands with a key already under custody, beside this.
        </div>
      )}
      {/* without flex 1 + minWidth 0 the card was as wide as its widest
          line, past the column (QA-041) */}
      <div className="p-4 flex-1" style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12, flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 12, fontFamily: SANS, color: C.dim, letterSpacing: "0.1em", marginBottom: 8 }}>
          SIGNING COMMANDS TO AGENTS
        </div>
        <div style={{ fontFamily: MONO, fontSize: 12, color: C.mut, marginBottom: 10, lineHeight: 1.6 }}>
          Pause, stop and cap reach an agent signed, so a forged command is refused. The
          private key stays in this plane's vault and is never handed out; every signature
          is logged with who asked. Agents check against the public key in their own config —
          they never fetch one from here.
        </div>
        {keys.isError ? (
          <div style={{ fontFamily: MONO, fontSize: 13, color: C.red }}>
            cannot list signing keys: {(keys.error as Error).message}
            {!vaultSigningToken && " — set the vault signing-token below"}
          </div>
        ) : (keys.data ?? []).length === 0 ? (
          <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim }}>no keys under custody</div>
        ) : (
          (keys.data ?? []).map((k) => (
            <div key={k.key_id} className="py-1" style={{ fontFamily: MONO, fontSize: 13 }}>
              <span style={{ color: C.text }}>{k.key_id}</span>
              <span style={{ color: C.dim, fontSize: 12 }}> · {k.public_key_hex.slice(0, 16)}… · signers: {k.operators.join(", ")}</span>
            </div>
          ))
        )}
        {(audit.data ?? []).length > 0 && (
          <div className="mt-2 pt-2" data-testid="sign-request-audit"
            style={{ borderTop: `1px solid ${C.line}` }}>
            <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, letterSpacing: "0.08em", marginBottom: 4 }}>SIGN-REQUEST AUDIT</div>
            {/* The rows arrive NEWEST FIRST. This was `slice(-5).reverse()`,
                which was right while the route returned oldest-first and became
                "the five OLDEST of the page, upside down" when it stopped —
                a log panel showing stale rows as the latest. */}
            {(audit.data ?? []).map((a, i) => (
              <div key={i} className="flex items-center gap-2 py-0.5" style={{ fontFamily: SANS, fontSize: 12 }}>
                <span style={{ color: a.granted ? C.green : C.red }}>{a.granted ? "signed" : "refused"}</span>
                <span style={{ color: C.text }}>{a.operator}</span>
                <span style={{ color: C.dim }}>{a.key_id} · {a.payload_sha256.slice(0, 12)}…</span>
              </div>
            ))}
          </div>
        )}

        {/* Operator command posture: arm signing without the key ever touching
            the browser — the vault signs, the browser holds only the token. */}
        <div className="mt-3 pt-3" style={{ borderTop: `1px solid ${C.line}` }}>
          <div style={{ fontFamily: SANS, fontSize: 12, color: C.dim, letterSpacing: "0.08em", marginBottom: 6 }}>
            SIGN THIS BROWSER'S COMMANDS
          </div>
          <div className="flex flex-col gap-2" data-testid="signing-controls">
            <input
              type="password"
              value={vaultSigningToken}
              onChange={(e) => setVaultSigningToken(e.target.value)}
              placeholder="vault signing-token"
              aria-label="vault signing-token"
              style={{ background: C.bg, border: `1px solid ${C.line}`, borderRadius: 4, color: C.text, fontFamily: SANS, fontSize: 13, padding: "5px 8px", outline: "none" }}
            />
            <div className="flex items-center gap-2">
              <select
                value={signingKeyId}
                onChange={(e) => setSigningKeyId(e.target.value)}
                aria-label="signing key id"
                style={{ background: C.bg, border: `1px solid ${C.line}`, borderRadius: 4, color: C.text, fontFamily: SANS, fontSize: 13, padding: "5px 8px", outline: "none", flex: 1 }}
              >
                <option value="">— unsigned —</option>
                {(keys.data ?? []).map((k) => (
                  <option key={k.key_id} value={k.key_id}>{k.key_id}</option>
                ))}
              </select>
            </div>
            {canOwn && <div className="flex items-center gap-2 flex-wrap">
              <input
                value={newKeyId}
                onChange={(e) => setNewKeyId(e.target.value)}
                placeholder="new key_id"
                aria-label="new signing key id"
                style={{ background: C.bg, border: `1px solid ${C.line}`, borderRadius: 4, color: C.text, fontFamily: MONO, fontSize: 13, padding: "5px 8px", width: 130, outline: "none" }}
              />
              <input
                value={newKeyOps}
                onChange={(e) => setNewKeyOps(e.target.value)}
                placeholder="operators, comma-separated"
                aria-label="signing key operators"
                style={{ background: C.bg, border: `1px solid ${C.line}`, borderRadius: 4, color: C.text, fontFamily: SANS, fontSize: 13, padding: "5px 8px", flex: "1 1 200px", outline: "none" }}
              />
              <button
                onClick={() => createKeyOnce()}
                disabled={!newKeyId.trim() || createKey.isPending}
                style={btn({ color: C.steel, fontSize: 12, padding: "4px 10px" })}
              >
                {createKey.isPending ? <Loader2 size={11} className="animate-spin" /> : null} create signing key
              </button>
            </div>}
            {createKey.isError && (
              <div style={{ fontFamily: SANS, fontSize: 12, color: C.red }}>
                {(createKey.error as Error).message}
              </div>
            )}
            <div style={{ fontFamily: MONO, fontSize: 12, color: signedPosture ? C.green : C.amber, lineHeight: 1.6 }}>
              {signedPosture
                ? `● signed — commands from this browser are signed by the vault with ${signingKeyId}; the key itself never comes to the browser.`
                : "○ unsigned — commands from this browser go out without a signature, and only a plane that allows that (AXOR_ALLOW_UNSIGNED=1) takes them. Pick or create a key to sign them."}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Light, dark, or as the device is set: this browser's, kept with the app. */
function ThemeChoice() {
  const theme = useApp((s) => s.theme);
  const setTheme = useApp((s) => s.setTheme);
  return (
    <div role="group" aria-label="theme" data-testid="theme-choice" className="flex items-center gap-2 mb-3"
      style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
      theme
      {(["light", "dark", "system"] satisfies ThemeMode[]).map((t) => (
        <button key={t} aria-pressed={theme === t} onClick={() => setTheme(t)} style={{
          border: `1px solid ${theme === t ? "var(--axor-selection-strong)" : C.line}`, borderRadius: 999,
          background: theme === t ? "var(--axor-selection)" : "none", color: theme === t ? C.text : C.mut,
          fontFamily: SANS, fontSize: 13, padding: "4px 12px", minHeight: 32, cursor: "pointer" }}>
          {t === "light" ? "Light" : t === "dark" ? "Dark" : "As the device"}
        </button>
      ))}
    </div>
  );
}

/** Coding, production or both: the workspace's choice until one is picked
 *  here; the menu and the bottom bar follow it. */
function JourneyChoice() {
  const journey = useApp((s) => s.journey) ?? "both";
  const setJourney = useApp((s) => s.setJourney);
  const setAll = useApp((s) => s.setMenuAll);
  return (
    <select data-testid="journey-choice" aria-label="agents this app shows" value={journey}
      onChange={(e) => { setJourney(e.target.value as typeof journey); setAll(false); }}
      style={{ ...INPUT_STYLE, width: 220 }}>
      <option value="coding">Coding agents</option>
      <option value="production">Production agents</option>
      <option value="both">Both</option>
    </select>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="p-4 mb-4" style={{ background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12 }}>
      <div style={{ fontSize: 12, fontFamily: SANS, color: C.dim, letterSpacing: "0.1em", marginBottom: 12 }}>
        {title}
      </div>
      {children}
    </div>
  );
}

// The sign-up funnel (axor_backend/funnel.py) — shown only to the operator:
// the report answers 401/403 to anyone else, and then this renders nothing.
function FunnelPanel() {
  const [days, setDays] = useState(30);
  const report = useQuery({
    queryKey: ["funnel", days], queryFn: () => api.funnelReport(days), retry: false,
  });
  if (!report.data) return null;
  const r = report.data;
  // Steps are counted per tab, and a later step can happen in another tab
  // (sign-up opened from a link), so a ratio can pass 100%: shown as such.
  const pct = (v: number | null) =>
    v == null ? "—" : v > 1 ? "100%+" : `${Math.round(v * 100)}%`;
  return (
    <Section title="SIGN-UP FUNNEL · operator">
      <div className="flex items-center gap-2 mb-2" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
        last
        {[7, 30, 90].map((d) => (
          <button key={d} onClick={() => setDays(d)}
            style={btn({ fontSize: 12, padding: "2px 8px", color: d === days ? C.text : C.dim,
                         borderColor: d === days ? C.steel : C.line })}>{d}d</button>
        ))}
        <span style={{ color: C.dim }}>· anonymous tabs, first-party, Do Not Track honoured</span>
      </div>
      <table data-testid="funnel-table" style={{ fontFamily: SANS, fontSize: 13, borderCollapse: "collapse", width: "100%" }}>
        <thead>
          <tr style={{ color: C.dim, textAlign: "left" }}>
            <th style={{ padding: "4px 6px" }}>step</th>
            <th style={{ padding: "4px 6px", textAlign: "right" }}>tabs</th>
            <th style={{ padding: "4px 6px", textAlign: "right" }}>of previous</th>
            <th style={{ padding: "4px 6px", textAlign: "right" }}>of visits</th>
          </tr>
        </thead>
        <tbody>
          {r.steps.map((s) => (
            <tr key={s.step} style={{ borderTop: `1px solid ${C.line}` }}>
              <td style={{ padding: "4px 6px", color: C.text }}>{s.step}</td>
              <td style={{ padding: "4px 6px", textAlign: "right", color: C.text }}>{s.count}</td>
              <td style={{ padding: "4px 6px", textAlign: "right", color: C.mut }}>{pct(s.from_previous)}</td>
              <td style={{ padding: "4px 6px", textAlign: "right", color: C.mut }}>{pct(s.from_visit)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut, marginTop: 8, lineHeight: 1.6 }}>
        real agents connected: <span style={{ color: C.text }}>{r.agents_connected}</span>
        {Object.keys(r.signup_prompts).length > 0 && (
          <> · sign-up asked by: {Object.entries(r.signup_prompts)
            .sort((a, b) => b[1] - a[1]).map(([f, n]) => `${f} ${n}`).join(", ")}</>
        )}
      </div>
    </Section>
  );
}


// Every receipt link handed out: each opens a case without an account. A link
// was revocable only from the page that made it — after a reload, not at all.
function SharedLinks() {
  const qc = useQueryClient();
  // the list is an operator's: a viewer's read was a 403 on every load (QA-214)
  const mayList = useHasScope()("operate");
  const listKnown = useHasScopeKnown()("operate");
  const links = useQuery({ queryKey: ["share-links", "all"], queryFn: () => api.shareLinks(), retry: false,
                           enabled: listKnown });
  const revoke = useMutation({
    mutationFn: (token: string) => api.revokeShare(token),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["share-links"] }),
  });
  const open = (links.data?.links ?? []).filter((l) => !l.revoked);
  if (links.isError || !mayList) {
    return <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim }}>only an operator sees the shared links</div>;
  }
  return (
    <div data-testid="shared-links" style={{ fontFamily: SANS, fontSize: 13, color: C.mut }}>
      {open.length === 0 ? <span style={{ color: C.dim }}>none open — no receipt can be opened from outside</span>
        : open.map((l) => (
          <div key={l.token} className="flex items-center gap-2 py-1">
            <span style={{ color: C.text, cursor: "pointer" }}
              onClick={() => navigate(`catch/${encodeURIComponent(l.run_id)}`)}>{l.run_id}</span>
            <span style={{ color: C.dim }}>case {l.case_index} · shared {localTime(l.created_ts)}</span>
            <button onClick={() => revoke.mutate(l.token)} disabled={revoke.isPending}
              style={btn({ color: C.mut, fontSize: 12, padding: "2px 8px" })}>revoke</button>
          </div>
        ))}
    </div>
  );
}
