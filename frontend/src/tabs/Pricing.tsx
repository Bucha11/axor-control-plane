// Pricing: three plans and one price. Free is a small team; Team is everything,
// $30 a month for each developer whose agents ran and for each production
// agent; Enterprise is a contract. What gets blocked never depends on the plan.
// Only what ships is listed. The numbers are src/quote.ts's.
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Coach from "../components/Coach";
import { useHasScopeKnown } from "../team";
import { api } from "../api";
import { C, SANS } from "../theme";
import { navigate, useRoute } from "../router";
import { FREE, fitsFree, teamQuote, TIER_NAME, UNIT_PRICE } from "../quote";
import { openCheckout, PADDLE_PRICE } from "../paddle";
import { isGuestToken, useApp } from "../store";
import { goSignIn } from "../components/SignIn";
import { EmailStatus, useUnconfirmed } from "./Settings";

type Rung = "community" | "team" | "enterprise";

interface Plan {
  rung: Rung;
  price: string;
  priceNote: string;
  who: string;
  plus?: string; // "everything in X, plus:"
  features: string[];
  color: string;
}

const PLANS: Plan[] = [
  {
    rung: "community",
    price: "$0",
    priceNote: "open source · hosted by us or on your own servers",
    who: "for a small team, and to try all of it",
    features: [
      `up to ${FREE.developers} developers with one coding agent: Claude Code, Codex or Qwen Code`,
      `${FREE.agents} production agent you can pause, stop and steer — any others you connect stay protected`,
      "every tool call checked before it runs, the dangerous ones refused; text from outside stays marked",
      "agent trees, swarms and factories, on one team runner",
      "every session on one screen: watch, pause, stop, cap, approve from your phone",
      "your own policy, and tests that break a tool to see what the agent does",
      "any number of repositories and sessions",
      "hosted: runs kept 7 days",
    ],
    color: C.green,
  },
  {
    rung: "team",
    price: `$${UNIT_PRICE} / month`,
    priceNote: "per developer whose agents ran that month · the same per production agent",
    who: "for a team that runs agents every day",
    plus: "everything in Free, plus:",
    features: [
      "any number of developers and production agents",
      "Claude Code, Codex and Qwen Code together: one writes, another reviews — in a tree, a swarm or a factory",
      "any number of team runners, and who is on call for each",
      "one policy for the whole team, and who may do what, per person",
      "team memory: what one developer's agent learned about a repo, every agent gets",
      "production agents: scheduled regression tests with their history, alerts sent to the right channel",
      "single sign-on (OpenID Connect, SAML) and SCIM",
      "the full audit trail: export, how long it is kept, a monthly report",
      "people from outside the team in a session, up to 3 at a time",
      "hosted: runs kept 90 days",
    ],
    color: C.steel,
  },
  {
    rung: "enterprise",
    price: "from $30k / year",
    priceNote: "by contract",
    who: "for a company that has to prove it",
    plus: "everything in Team, plus:",
    features: [
      "the compliance pack: any period as one signed document — who oversaw which agent and why",
      "signed with a key you keep, so an auditor can check the copy they hold",
      "legal hold: while it is on, nothing on the trail is deleted",
      "runs kept as long as you choose",
      "installed on your servers with no internet access: one offline bundle",
      "price, support and response times agreed in the contract",
    ],
    color: C.amber,
  },
];

const CHECKOUT_URL: string | undefined =
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_CHECKOUT_URL;

/** Where a paid plan's button goes when it cannot be paid for by card here. */
function mailto(rung: Rung): string {
  if (CHECKOUT_URL && rung === "team") return CHECKOUT_URL;
  const subject = encodeURIComponent(`Axor ${TIER_NAME[rung]} — get started`);
  const body = encodeURIComponent(
    "Company:\nDevelopers who run coding agents:\nProduction agents:\nHosted or on your servers:\nAnything else:");
  return `mailto:sales@useaxor.net?subject=${subject}&body=${body}`;
}

export default function Pricing() {
  const route = useRoute();
  // A hosted guest has no workspace a license could be issued to, and the
  // plane refuses them /v1/license (guests.ACCOUNT_ONLY). That 403 left the
  // card button a mailto that did nothing, with no word why: say it instead,
  // and stop asking once the guest session is known.
  const email = useApp((s) => s.identityEmail);
  const token = useApp((s) => s.apiToken);
  const guest = !email && isGuestToken(token);
  // who a license bought here would be issued to — what the checkout names
  const status = useQuery({ queryKey: ["license-status"], queryFn: api.licenseStatus,
                            retry: false, enabled: !guest });
  const org = status.data?.licensed_to;
  const hosted = status.data?.hosted === true;
  // The plan is the owner's to buy or change (`admin`): a viewer opened the
  // workspace's checkout and could have bought it a plan (QA-132).
  const owner = useHasScopeKnown()("admin");
  const ownerKnown = useQuery({ queryKey: ["auth-status", token], queryFn: api.authStatus }).data !== undefined;
  const signedIn = !!email;
  // a card payment is made in the owner's name: the plane asks for a
  // confirmed address first, so the card waits for it too
  const unconfirmed = useUnconfirmed(signedIn);
  // the plan in force is not offered again (QA-157)
  const current = status.data?.active ? status.data.workspace_tier : undefined;
  // After a payment the plan arrives from the payment
  // provider within seconds to a minute: watch for it and say so, instead of
  // a page that still offers it (QA-133).
  const qc = useQueryClient();
  const [waiting, setWaiting] = useState<{ from?: string; until: number } | null>(null);
  const [payNote, setPayNote] = useState<{ text: string; ok: boolean } | null>(null);
  useEffect(() => {
    if (!waiting) return;
    const t = window.setInterval(() => {
      if (Date.now() > waiting.until) {
        setWaiting(null);
        // self-hosted: the plane keeps fetching on its own sweep — say so
        // rather than going quiet (SH-4)
        if (!hosted) setPayNote({ ok: false, text: "The license has not arrived yet. This install asks for it again within the hour and whenever this page opens; Settings → workspace → license fetches it now." });
        return;
      }
      // self-hosted: the license is fetched from here, not pushed (SH-3)
      if (!hosted) void api.licenseClaim().catch(() => undefined);
      void qc.invalidateQueries({ queryKey: ["license-status"] });
    }, 4000);
    return () => window.clearInterval(t);
  }, [waiting, qc, hosted]);
  // self-hosted, back after paying with the page closed:
  // fetch what the subscription is paid for now, on sight (SH-10, SH-15)
  const claimOpen = status.data?.card_plan === true && owner;
  useEffect(() => {
    if (!claimOpen) return;
    void api.licenseClaim().then((r) => {
      if (r.installed) void qc.invalidateQueries({ queryKey: ["license-status"] });
    }).catch(() => undefined);
  }, [claimOpen, qc]);
  useEffect(() => {
    if (waiting && current && current !== waiting.from) {
      setWaiting(null);
      setPayNote({ text: `${TIER_NAME[current] ?? current} is on for this workspace.`, ok: true });
      void qc.invalidateQueries({ queryKey: ["entitlements"] });
      void qc.invalidateQueries({ queryKey: ["billing"] });
    }
  }, [current, waiting, qc]);
  // only a plane that SAID it is self-hosted gets the operator's sentence: a
  // status that could not be read (a visitor whose guest session was refused
  // gets 401) is a hosted plane not known yet — never an env var's name (QA-232)
  const selfHosted = status.data?.hosted === false;
  const price = PADDLE_PRICE;
  // Team is in force, or a contract that includes it
  const held = current === "team" || current === "enterprise";
  // a signed-in member, admin or viewer: the owner chooses the plan
  const notOwners = !!price && signedIn && status.data !== undefined && !owner;
  // self-hosted: what the install still needs before it can buy by card (SH-5)
  const blocker = selfHosted ? status.data?.card_checkout_blocker ?? null : null;
  const confirmFirst = !!price && !!org && !blocker && !held && !notOwners && unconfirmed;
  const card = price && org && !blocker && !held && !notOwners && !confirmFirst ? { price, org } : undefined;
  // nobody signed in (or a guest) on a plane that is not self-hosted: the plan
  // needs a workspace, so the card signs up or in first and comes back to buy it
  const account = !!price && !org && !signedIn && !selfHosted;
  // self-hosted with nobody to issue the license to: the note says what is missing
  const noWay = !!price && !org && selfHosted;
  const checkout = (card: { price: string; org: string }) => {
    setPayNote(null);
    // what the checkout carries comes from the plane: self-hosted,
    // the claim the license comes back with (SH-3)
    void api.licenseCheckout().then((c) =>
      openCheckout(card.price, c.org || card.org, c.hosted, email || undefined,
        // paid, not merely opened (QA-302)
        () => setWaiting({ from: current, until: Date.now() + 5 * 60_000 }), c.claim)
        // the payment page did not load: say so, with the other way (QA-136)
        .catch(() => setPayNote({ ok: false, text: "the payment page could not load — an ad or script blocker can stop it; allow cdn.paddle.com and try again, or write to sales@useaxor.net" })),
    (e: Error) => setPayNote({ ok: false, text: e.message }));
  };
  // back from signing up or in to buy a plan (#/pricing?buy=team): its
  // checkout opens once the page knows who this is — once, and the address
  // drops `buy`, so a reload does not open it again
  const buy = route.query.buy;
  const bought = useRef(false);
  // a read from before the sign-in does not count: the one after it
  const known = (status.data !== undefined || status.isError) && !status.isFetching;
  useEffect(() => {
    if (!buy || bought.current || !known || (signedIn && !ownerKnown)) return;
    bought.current = true;
    window.history.replaceState(null, "", "#/pricing");
    if (buy === "team" && card) checkout(card);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buy, known, signedIn, ownerKnown]);
  const line = { fontFamily: SANS, fontSize: 13, lineHeight: 1.5, marginTop: 8 } as const;
  const button = (p: Plan) => {
    if (p.rung === "community") {
      // it starts here, not with an install from GitHub (QA-300): whoever reads
      // this page is on a running plane already
      return { label: "Start here — connect your agents", href: "#/connect", go: () => navigate("connect") };
    }
    if (p.rung === "enterprise") return current === "enterprise" ? null : { label: "Talk to us", href: mailto(p.rung) };
    if (held || notOwners || noWay || confirmFirst) return null;
    if (account) {
      return { label: `${guest ? "Sign up" : "Sign in"} to get Team`, href: `#/signin?next=${encodeURIComponent("pricing?buy=team")}`,
               go: () => goSignIn("pricing?buy=team", guest) };
    }
    return card ? { label: "Get Team", href: "#/pricing", go: () => checkout(card) }
      : { label: "Get Team", href: mailto(p.rung) };
  };
  return (
    <div style={{ maxWidth: 1040, margin: "0 auto" }}>
      <Coach id="pricing" title="Pricing — one price">
        Count the developers whose agents run and your production agents; that is the bill. The rest —
        sessions, trees, swarms, factories, people who only watch or approve — is not counted. What gets
        blocked never depends on the plan.
      </Coach>
      <h1 style={{ fontSize: 26, fontWeight: 700, lineHeight: 1.25, margin: "0 0 8px" }}>
        Pricing
      </h1>
      <div style={{ fontFamily: SANS, fontSize: 15, color: C.mut, marginBottom: 24, lineHeight: 1.6 }}>
        One price: ${UNIT_PRICE} a month for each developer whose agents ran, and for each production agent.
        <br />
        Protection is free on every plan — a license never decides what gets blocked.
      </div>
      <Calculator />
      {(waiting || payNote) && (
        <div data-testid="plan-note" className="mb-3" style={{ fontFamily: SANS, fontSize: 13,
          color: waiting ? C.steel : payNote?.ok ? C.green : C.amber, lineHeight: 1.6 }}>
          {waiting
            ? (hosted
              ? "Waiting for the payment provider — the plan turns on here within a minute; this page updates by itself."
              : "Paid — fetching this install's license from Axor; the plan turns on here within a minute, and this page updates by itself.")
            : payNote?.text}
        </div>
      )}
      <div className="flex gap-4" style={{ flexWrap: "wrap" }}>
        {PLANS.map((p) => {
          const b = button(p);
          return (
            <div key={p.rung} className="flex flex-col" data-testid={`tier-${p.rung}`}
              style={{ flex: "1 1 260px", padding: 20, background: C.panel, borderRadius: 12,
                       border: `1px solid ${p.rung === "team" ? C.steel : C.line}` }}>
              <div style={{ fontFamily: SANS, fontSize: 15, fontWeight: 700, color: C.text }}>{TIER_NAME[p.rung]}</div>
              <div style={{ fontFamily: SANS, fontSize: 24, fontWeight: 700, color: C.text, marginTop: 6 }}>{p.price}</div>
              <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim, marginTop: 2, lineHeight: 1.4 }}>{p.priceNote}</div>
              <div style={{ fontFamily: SANS, fontSize: 14, color: C.mut, margin: "12px 0" }}>{p.who}</div>
              <div style={{ borderTop: `1px solid ${C.line}`, paddingTop: 12, marginBottom: "auto",
                            fontFamily: SANS, fontSize: 14, color: C.mut, lineHeight: 1.45 }}>
                {p.plus && <div style={{ color: C.dim, marginBottom: 8 }}>{p.plus}</div>}
                {p.features.map((f) => (
                  <div key={f} className="flex gap-2 mb-2 items-baseline">
                    <span style={{ color: C.dim }}>·</span><span>{f}</span>
                  </div>
                ))}
              </div>
              {p.rung === "team" && (<>
                {price && org && blocker && !held && !notOwners && (
                  <div data-testid="card-needs-setup" style={{ ...line, color: C.amber }}>
                    to pay by card on this install: {blocker}
                  </div>
                )}
                {price && !org && !held && (
                  <div data-testid="card-needs-org" style={{ ...line, color: C.dim }}>
                    {guest
                      ? "sign up or sign in to pay by card — a guest session has no workspace to license"
                      : selfHosted
                        ? "to pay by card, set AXOR_ORG on this deployment — the license names it"
                        : "sign in to a workspace to pay by card"}
                  </div>
                )}
                {/* the checkout shows "$0.00 due today": say why before the reader sees it (QA-014) */}
                {card && (
                  <div data-testid="card-billed-later" style={{ ...line, color: C.dim }}>
                    nothing is due today: the card is kept on file, and each month is billed when it ends, from what ran
                  </div>
                )}
                {!held && notOwners && (
                  <div data-testid="card-owner-only" style={{ ...line, color: C.dim }}>the workspace owner chooses the plan</div>
                )}
                {confirmFirst && (
                  <div style={{ marginTop: 8 }}>
                    <EmailStatus text="confirm your e-mail to pay by card" testId="card-confirm-first" />
                  </div>
                )}
              </>)}
              {p.rung === current && (
                <div data-testid="card-in-force" style={{ ...line, color: C.green }}>your plan</div>
              )}
              {b && (
                <a href={b.href} data-testid={`cta-${p.rung}`} rel="noreferrer"
                  onClick={b.go && ((e) => { e.preventDefault(); b.go!(); })}
                  style={{ marginTop: 12, textAlign: "center", textDecoration: "none", borderRadius: 10, padding: "10px 12px",
                           fontFamily: SANS, fontSize: 14, fontWeight: 600, color: p.color,
                           border: `1px solid ${p.rung === "team" ? C.steel : C.line}` }}>
                  {b.label}
                </a>
              )}
            </div>
          );
        })}
      </div>
      <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim, marginTop: 20, lineHeight: 1.7 }}>
        People who only watch or approve are free. An agent inside a tree, a swarm or a factory is not counted on
        its own: the developer who started it is. Models are paid for with your own subscriptions and keys — we never
        resell tokens. Team runs on your own servers too, at the same price.
      </div>
    </div>
  );
}

// the highest count the calculator takes
const CALC_MAX = 10_000;
// from here on Team costs what the Enterprise contract starts at
const CONTRACT_FROM = 2_500;

/** How many developers and production agents — what Team costs a month. List
 *  prices; the bill is drawn from what ran (Settings → Billing). */
function Calculator() {
  const [devs, setDevs] = useState(5);
  const [agents, setAgents] = useState(1);
  // a number past the cap is held at it, and said so rather than silently (QA-013)
  const [capped, setCapped] = useState(false);
  const num = (v: string) => {
    const n = Math.max(0, Math.floor(Number(v) || 0));
    setCapped(n > CALC_MAX);
    return Math.min(CALC_MAX, n);
  };
  const team = teamQuote(devs, agents);
  const free = fitsFree(devs, agents);
  const usd = (n: number) => `$${n.toLocaleString("en-US")}`;
  const field = { background: C.bg, border: `1px solid ${C.line}`, borderRadius: 8, color: C.text,
                  fontFamily: SANS, fontSize: 16, padding: "6px 10px", width: 100 };
  return (
    <div data-testid="pricing-calculator" style={{ padding: 20, background: C.panel, border: `1px solid ${C.line}`,
      borderRadius: 12, marginBottom: 24, fontFamily: SANS, fontSize: 14, color: C.mut, lineHeight: 1.7 }}>
      <div className="flex gap-6 flex-wrap items-end">
        <label className="flex flex-col gap-1">
          <span style={{ fontSize: 13 }}>developers who run agents</span>
          <input type="number" min={0} value={devs} aria-label="developers" data-testid="calc-devs"
            onChange={(e) => setDevs(num(e.target.value))} style={field} />
        </label>
        <label className="flex flex-col gap-1">
          <span style={{ fontSize: 13 }}>production agents</span>
          <input type="number" min={0} value={agents} aria-label="production agents" data-testid="calc-agents"
            onChange={(e) => setAgents(num(e.target.value))} style={field} />
        </label>
        <div data-testid="calc-total" style={{ color: C.text, fontSize: 20, fontWeight: 700 }}>
          {free ? "Free — $0" : `Team — ${usd(team.total)} / month`}
        </div>
      </div>
      <div className="mt-2" data-testid="calc-lines" style={{ fontSize: 13 }}>
        {free
          ? `with one coding agent; Claude Code, Codex and Qwen Code together are Team: ${usd(team.total)} / month`
          : team.lines.map((l) => l.text).join(" + ")}
      </div>
      {capped && (
        <div data-testid="calc-capped" style={{ fontSize: 13, color: C.amber }}>
          the calculator counts up to {CALC_MAX.toLocaleString("en-US")}
        </div>
      )}
      {!free && team.total >= CONTRACT_FROM && (
        <div data-testid="calc-contract" style={{ fontSize: 13 }}>at this size, talk to us: a contract can cost less than the list price</div>
      )}
    </div>
  );
}
