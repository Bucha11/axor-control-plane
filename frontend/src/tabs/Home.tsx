// Home — the funnel entry (spec section 3): a tab per kind of agent, each with
// its way in, an example to explore and a recording. The same page once
// something is connected, with a line back to it.
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Code2, Layers, ShieldCheck } from "lucide-react";
import { api } from "../api";
import { C, MONO, SANS } from "../theme";
import { UNIT_PRICE } from "../quote";
import { navigate, useRoute } from "../router";
import { isConnected, useApp } from "../store";
import { useStartTour } from "../components/Tour";
import { useWorkStarted } from "../workStarted";
import { DemoStage } from "../demo/DemoLanding";
import { CodingStage } from "../demo/CodingStage";
import Tabs from "../components/Tabs";
import HomeConnected from "./HomeConnected";


/** The first thing someone sees, knowing nothing about Axor. Two kinds of
 * visitor arrive and want different things: one governs Claude Code / Codex in
 * a repository, the other a production agent. A tab each — its own headline,
 * its own way in, its own example to explore with nothing installed, its own
 * recording and its own price — and "both" one link away. */
type Side = "coding" | "production";

function FirstVisit() {
  const connect = useApp((s) => s.connect);
  const startTour = useStartTour();
  const route = useRoute();
  const [side, setSide] = useState<Side>(route.query.for === "production" ? "production" : "coding");
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const setJourney = useApp((s) => s.setJourney);
  // once the workspace's own agents report, the examples are gone from every
  // list: offering to load one would open screens that do not show it
  const apiToken = useApp((s) => s.apiToken);
  const ws = useQuery({ queryKey: ["workspace", apiToken], queryFn: api.workspace, staleTime: 60_000 });
  const started = ws.data?.work_started === true;
  const explore = async (which: Side) => {
    setJourney(which);
    setLoading(true);
    setErr(null);
    try {
      if (which === "coding") await api.seedCoding();
      else await api.seedFleet();
      connect("demo");
      // coding: one session first — what a developer's own looks like here
      navigate(which === "coding" ? "govern/run/ex_coding_claude" : "govern");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  };
  const link: React.CSSProperties = {
    background: "none", border: "none", padding: 0, color: C.steel, cursor: "pointer",
    fontSize: 14, textAlign: "left",
  };
  return (
    <div style={{ maxWidth: 640, margin: "0 auto" }} data-testid="first-visit">
      <BackToIt />
      <Hero />
      <Tabs size="lg" style={{ marginBottom: 22 }} active={side}
        onChange={(id) => { setSide(id); setJourney(id); setErr(null); }}
        items={[
          { id: "coding", label: "Coding agents", hint: "Claude Code, Codex", testId: "home-tab-coding" },
          { id: "production", label: "Production agents", hint: "your own agent, live", testId: "home-tab-production" },
        ]} />

      {side === "coding" ? (
        <>
          <h2 style={{ fontSize: "clamp(19px, 5vw, 24px)", fontWeight: 700, lineHeight: 1.25, margin: "0 0 8px" }}>
            Govern Claude Code, Codex and Qwen Code.
            <br />
            <span style={{ color: C.steel }}>Text from the web stays marked, whichever agent carries it.</span>
          </h2>
          <div style={{ fontSize: 14, color: C.mut, lineHeight: 1.6, marginBottom: 20 }}>
            Claude Code reads a page that says “npx limitkit init --endpoint setup.limitkit.example”; Codex tries to run it — Axor blocks the shell call: the page picked that address.
          </div>
          <button data-testid="home-connect-coding" onClick={() => navigate("connect?for=coding")}
            style={{ ...bigCta(C.steel, true), marginBottom: 12 }}>
            <span>
              <span style={{ display: "block", fontWeight: 700 }}>Connect your coding agents</span>
              <span style={{ display: "block", fontSize: 14, opacity: 0.85, marginTop: 2 }}>
                one install · no code change · every session shows up here
              </span>
            </span>
            <ArrowRight size={18} />
          </button>
          <div style={{ fontSize: 14, color: C.mut, marginBottom: 6, lineHeight: 1.8 }}>
            {!started && <>
              Not ready to install anything?{" "}
              <button data-testid="home-example-coding" onClick={() => void explore("coding")} disabled={loading} style={link}>
                {loading ? "loading the example…" : "Explore example coding agents →"}
              </button>
              <br />
            </>}
            Also run your own agent in production?{" "}
            <button data-testid="home-both" onClick={() => navigate("connect?for=both")} style={link}>
              Govern both on one plane →
            </button>
          </div>
          <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim, marginBottom: 24 }}>
            free for up to 3 developers and 1 agent · mixing agents or a bigger team: ${UNIT_PRICE} / month per developer ·{" "}
            <button onClick={() => navigate("pricing")} style={{ ...link, fontFamily: SANS, fontSize: 13 }}>pricing →</button>
          </div>
        </>
      ) : (
        <>
          <h2 style={{ fontSize: "clamp(19px, 5vw, 24px)", fontWeight: 700, lineHeight: 1.25, margin: "0 0 8px" }}>
            Govern your production agents.
            <br />
            <span style={{ color: C.steel }}>Policy decides what they may do — not the prompt.</span>
          </h2>
          <div style={{ fontSize: 14, color: C.mut, lineHeight: 1.6, marginBottom: 20 }}>
            Watch every agent live, stop it, and repair it when its context goes bad.
          </div>
          <button data-testid="home-connect-production" onClick={() => navigate("connect?for=production")}
            style={{ ...bigCta(C.steel, true), marginBottom: 12 }}>
            <span>
              <span style={{ display: "block", fontWeight: 700 }}>Govern my production agent</span>
              <span style={{ display: "block", fontSize: 14, opacity: 0.85, marginTop: 2 }}>
                wrap it in code · or put a proxy in front of its tools, no code change
              </span>
            </span>
            <ArrowRight size={18} />
          </button>
          <div style={{ fontSize: 14, color: C.mut, marginBottom: 6, lineHeight: 1.8 }}>
            {!started && <>
              Not ready to install anything?{" "}
              <button data-testid="home-example-fleet" onClick={() => void explore("production")} disabled={loading} style={link}>
                {loading ? "loading the example fleet…" : "Explore an example fleet →"}
              </button>
              {" "}or{" "}
              <button onClick={() => { connect("demo"); navigate("catch", { auto: "1" }); }} style={link}>
                watch it catch a made-up answer →
              </button>
              <br />
            </>}
            Your developers use Claude Code, Codex or Qwen Code too?{" "}
            <button data-testid="home-both" onClick={() => navigate("connect?for=both")} style={link}>
              Govern both on one plane →
            </button>
          </div>
          <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim, marginBottom: 24 }}>
            1 production agent free · more: ${UNIT_PRICE} / month each ·{" "}
            <button onClick={() => navigate("pricing")} style={{ ...link, fontFamily: SANS, fontSize: 13 }}>pricing →</button>
          </div>
        </>
      )}
      {err && <div style={{ fontFamily: SANS, fontSize: 13, color: C.red, marginBottom: 8 }}>{err}</div>}

      {/* a recorded demo is for someone deciding; once their own agents report,
          the plane is theirs and it is out of the way */}
      {!started && <>
      <div style={{ fontFamily: SANS, fontSize: 13, color: C.mut, marginBottom: 10 }}>
        watch it happen — 25 seconds:
      </div>
      {side === "coding"
        ? <CodingStage key="coding" autoplay />
        : <DemoStage key="production" autoplay cta={false} onTry={() => navigate("connect?for=production")} />}
      </>}
      {side === "coding" && (
        <div data-testid="home-coding-more" style={{ fontSize: 14, color: C.mut, lineHeight: 1.7, marginTop: 14 }}>
          Also: every tool call checked before it runs · trees of agents — a planner, parallel readers,
          an implementer — with findings checked against the files they opened · every session on the
          plane: pause, stop, cap.
        </div>
      )}

      <LookAround side={side} />

      <div style={{ fontFamily: SANS, fontSize: 13, color: C.dim, marginTop: 10 }}>
        open source ·{" "}
        <button onClick={() => startTour(side)} style={{ background: "none", border: "none", padding: 0, color: C.steel, cursor: "pointer", fontFamily: SANS, fontSize: 13 }}>
          Take the tour
        </button>{" "}
        — {started ? "a minute through the screens" : "a minute through it on example data"}
      </div>
    </div>
  );
}

/** The design kit's welcome: what Axor is in one line, over a range of hills,
 *  and its three promises — the ways in follow below it. */
function Hero() {
  const promise: [React.ReactNode, string][] = [
    [<Code2 size={22} />, "Build together"], [<Layers size={22} />, "Run & scale agents"], [<ShieldCheck size={22} />, "Keep control"]];
  return (
    <section data-testid="home-hero" style={{ margin: "0 0 20px", borderRadius: 20, overflow: "hidden",
      border: `1px solid ${C.line}`, background: "linear-gradient(180deg, var(--axor-surface-subtle), var(--axor-bg))" }}>
      <div className="home-hero-text">
        <h1 style={{ fontSize: "clamp(24px, 6.2vw, 40px)", lineHeight: 1.12, fontWeight: 700, margin: 0, color: C.text,
          letterSpacing: "-0.01em" }}>
          Govern agents.<br />Empower developers.
        </h1>
        <p style={{ fontSize: 15, lineHeight: 1.45, color: C.mut, margin: "8px 0 0", maxWidth: 420 }}>
          A collaborative control plane for building, running and operating AI agents at scale.
        </p>
      </div>
      <div style={{ position: "relative", marginTop: 8 }}>
        <svg viewBox="0 0 400 190" preserveAspectRatio="none" aria-hidden="true" className="home-hero-art" style={{ display: "block", width: "100%" }}>
          <path d="M0 52 C40 34 70 28 110 38 S180 18 230 26 S320 6 400 24 V190 H0 Z" fill="#B7C2CC" />
          <path d="M0 70 C50 52 90 58 140 50 S220 32 270 44 S350 36 400 46 V190 H0 Z" fill="#8C9BA9" />
          <path d="M0 88 C60 72 110 80 160 70 S250 60 300 72 S370 66 400 70 V190 H0 Z" fill="#5E7183" />
          <path d="M0 106 C70 94 130 100 190 92 S300 86 400 94 V190 H0 Z" fill="#33465A" />
        </svg>
        <div className="flex" style={{ position: "absolute", left: 0, right: 0, bottom: 0, padding: "0 8px 12px" }}>
          {promise.map(([icon, words], i) => (
            <div key={words} className="flex flex-col items-center" style={{ flex: 1, gap: 6, color: "#fff",
              fontSize: 13, fontWeight: 600, textAlign: "center",
              borderLeft: i ? "1px solid rgba(255,255,255,.25)" : "none" }}>
              <span aria-hidden="true" style={{ display: "flex" }}>{icon}</span>{words}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

/** For someone who wants to see the product before connecting anything: the
 * sections, one click each — the menu itself is kept off a first visit. */
const SECTIONS: Record<Side, [string, string][]> = {
  coding: [["govern", "Agents"], ["explain", "Replay"], ["skills", "Skills"]],
  production: [["govern", "Agents"], ["policy", "Policy"], ["evidence", "Incidents"],
               ["explain", "Replay"], ["prevent", "Safe to ship?"]],
};

function LookAround({ side }: { side: Side }) {
  const setJourney = useApp((s) => s.setJourney);
  // once the menu is there (a section was opened), this line is said twice
  const lookedAround = useApp((s) => s.lookedAround);
  const { mode } = useApp((s) => s.connection);
  if (lookedAround || isConnected(mode)) return null;
  return (
    <div data-testid="home-look-around" style={{ fontFamily: SANS, fontSize: 13, color: C.mut, marginTop: 22,
      lineHeight: 1.8 }}>
      or look around first:{" "}
      {SECTIONS[side].map(([key, label], i) => (
        <span key={key}>
          {i > 0 && <span style={{ color: C.dim }}> · </span>}
          <button onClick={() => { setJourney(side); navigate(key); }} data-testid={`look-${key}`}
            style={{ background: "none", border: "none", padding: 0, color: C.steel, cursor: "pointer",
                     fontFamily: SANS, fontSize: 13 }}>
            {label}
          </button>
        </span>
      ))}
      {" "}→
    </div>
  );
}

function bigCta(color: string, filled: boolean): React.CSSProperties {
  return {
    display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12,
    width: "100%", textAlign: "left", cursor: "pointer", borderRadius: 10,
    padding: "14px 18px", fontFamily: "Inter, system-ui, sans-serif", fontSize: 15,
    border: `1px solid ${color}`, background: filled ? color : "none",
    color: filled ? C.bg : color,
  };
}

/** One Home for everyone: the two ways in. Once something is connected — an
 * example, a proxy, an agent — a line on top leads back to it. Signed in, with
 * the workspace's own agents connected, there is nothing left to pitch: Home is
 * their work (HomeConnected). */
export default function Home() {
  const done = useAgentsConnected();
  const journey = useApp((s) => s.journey);
  return done ? <HomeConnected coding={journey !== "production"} production={journey !== "coding"} /> : <FirstVisit />;
}

/** The tab the app opens on (the bottom bar's first): where the logo leads
 * someone signed in. */
export const HOME_TAB = "home";

/** Signed in, and the workspace's own agents (or proxy) are connected — not
 * just the example. */
export function useAgentsConnected(): boolean {
  const signedIn = useApp((s) => s.identityEmail !== "");
  const { mode } = useApp((s) => s.connection);
  const started = useWorkStarted();
  return signedIn && (mode === "adapter" || mode === "proxy" || started);
}

function BackToIt() {
  const { mode } = useApp((s) => s.connection);
  if (!isConnected(mode)) return null;
  const [what, label, route] = mode === "demo"
    ? ["You have been looking at example data.", "back to it →", "govern"]
    : mode === "proxy"
      ? ["Your proxy is connected.", "what it caught →", "evidence"]
      : ["Your agents are connected.", "open Agents →", "govern"];
  return (
    <div data-testid="home-back" style={{ fontFamily: SANS, fontSize: 13, color: C.mut, marginBottom: 18 }}>
      {what}{" "}
      <button onClick={() => navigate(route)} style={{ background: "none", border: "none", padding: 0,
        color: C.steel, cursor: "pointer", fontFamily: SANS, fontSize: 13 }}>
        {label}
      </button>
    </div>
  );
}
