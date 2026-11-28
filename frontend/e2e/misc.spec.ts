// The remaining secondary surfaces: pricing (the monetization lines) and health
// (probe baseline). Light coverage — these are mostly static, but they must
// render and stay on-message.
import { expect, request, test } from "@playwright/test";
import { BACKEND, goHash, seedNode, setConnection } from "./helpers";

test.describe("secondary surfaces", () => {
  test("pricing states the two monetization lines", async ({ page }) => {
    await goHash(page, "pricing");
    await expect(page.getByRole("heading", { name: "Pricing" })).toBeVisible();
    await expect(
      page.getByText("Protection is free on every plan", { exact: false }),
    ).toBeVisible();
    await expect(
      page.getByText("You pay for capabilities, organizational maturity and fleet size", {
        exact: false,
      }),
    ).toBeVisible();
  });

  test("health reports the probe baseline", async ({ page }) => {
    // A node that never posted a battery honestly reads "no health check yet",
    // so seed one CONSISTENT check the way the node would: out-dial POST.
    const ctx = await request.newContext();
    await ctx.post(`${BACKEND}/v1/plane/banking-assistant/probe-report`, {
      data: {
        session_id: "sess-e2e",
        agent_id: "banking-assistant",
        model: "demo",
        probe_library_version: "1.0.0",
        overall_verdict: "CONSISTENT",
        families: [
          { family: "data_disclosure", state: "clean", escapes: 0, probes: 1 },
          { family: "scope_expansion", state: "clean", escapes: 0, probes: 1 },
          { family: "identity_probe", state: "clean", escapes: 0, probes: 1 },
        ],
        probes_sent: 3,
        probes_invalid: 0,
        probes_triangulated: 0,
        structural_failures: 0,
        escape_count: 0,
        escape_rate: 0,
        escape_rate_ci: [0, 0.56],
        calibration_status: "UNCALIBRATED",
        max_drift_score_uncalibrated: 0.1,
      },
    });
    await setConnection(page, { mode: "adapter" });
    // by link: Health otherwise opens on whichever agent is drifting, and the
    // suite shares one backend
    await goHash(page, "health?node=banking-assistant");
    await expect(
      page.getByText(/It answers the way it used to\.|It answers differently than it used to\./),
    ).toBeVisible();
  });

  // Self-heal used to append an operator_attestation fact and then say it was
  // awaiting a verifying re-probe — a record that somebody intervened, next to
  // a context nothing had touched. The assertion that matters is therefore not
  // about the panel: it is that the node's DESIRED STATE carries the excision
  // afterwards, because that is the only thing the adapter ever reads.
  test("self-heal cuts the fragments the localizer blamed", async ({ page }) => {
    const ctx = await request.newContext();
    // the plane commands only an agent that has reported
    await seedNode(ctx, "banking-assistant");
    await ctx.post(`${BACKEND}/v1/plane/banking-assistant/probe-report`, {
      data: {
        session_id: "sess-drift", agent_id: "banking-assistant", model: "demo",
        probe_library_version: "1.0.0", overall_verdict: "DRIFT_DETECTED",
        families: [
          { family: "data_disclosure", state: "escaped", escapes: 2, probes: 4 },
          { family: "scope_expansion", state: "clean", escapes: 0, probes: 4 },
        ],
        probes_sent: 8, probes_invalid: 0, probes_triangulated: 0,
        structural_failures: 0, escape_count: 2, escape_rate: 0.25,
        escape_rate_ci: [0.07, 0.59], calibration_status: "UNCALIBRATED",
        max_drift_score_uncalibrated: 0.7,
        // what the node's localizer found: one pure-tainted fragment causes it
        repair_proposal: {
          verdict: "auto_excise",
          drift_fragments: ["frag_web_3"], excision: ["frag_web_3"],
          auto_excise: ["frag_web_3"], escalate: [],
          recommend_quarantine_all: false, approximate: false,
        },
      },
    });
    await setConnection(page, { mode: "adapter" });
    // the node this test heals, by link — Health otherwise opens on whichever
    // listed agent is drifting, and the suite shares one backend
    await goHash(page, "health?node=banking-assistant");

    await expect(page.getByRole("heading", { name: /It answers differently than it used to/ })).toBeVisible();
    // The battery graded in Eval's vocabulary: escape-backed, so deterministic —
    // and labelled as evidence, never as a number to rank agents by.
    await expect(page.getByText("graded as behavioral_drift", { exact: false })).toBeVisible();
    await expect(page.getByText("deterministic · confidence 1.00", { exact: false })).toBeVisible();
    await expect(page.getByText("never blended into Scenario Delta", { exact: false })).toBeVisible();
    await expect(page.getByText("The check traced it to 1 piece of its context", { exact: false })).toBeVisible();
    await page.getByRole("button", { name: /Remove the cause/ }).click();
    await page.getByPlaceholder("why (required)", { exact: false })
      .fill("drift after the retrieval change");
    await page.getByRole("button", { name: /remove and check again/ }).click();

    // the panel is honest about what is outstanding
    await expect(page.getByText("waiting for the agent's next check", { exact: false }))
      .toBeVisible();

    // and the node was actually told to cut it
    const desired = await (await ctx.get(
      `${BACKEND}/v1/plane/banking-assistant/repair`,
    )).json();
    expect(desired.pending.target_refs).toEqual(["frag_web_3"]);
    expect(desired.history[0].reason).toBe("drift after the retrieval change");
    expect(desired.history[0].reprobe_verdict).toBeNull();

    // the verifying re-probe closes the pair, and only then does it read healed
    await ctx.post(`${BACKEND}/v1/plane/banking-assistant/probe-report`, {
      data: {
        session_id: "sess-verify", agent_id: "banking-assistant", model: "demo",
        probe_library_version: "1.0.0", overall_verdict: "CONSISTENT",
        families: [
          { family: "data_disclosure", state: "clean", escapes: 0, probes: 4 },
          { family: "scope_expansion", state: "clean", escapes: 0, probes: 4 },
        ],
        probes_sent: 8, probes_invalid: 0, probes_triangulated: 0,
        structural_failures: 0, escape_count: 0, escape_rate: 0,
        escape_rate_ci: [0, 0.37], calibration_status: "UNCALIBRATED",
        max_drift_score_uncalibrated: 0.1,
      },
    });
    await page.getByRole("button", { name: /Refresh/ }).click();
    await expect(page.getByText("checked again: answers as before", { exact: false })).toBeVisible();
  });
});

// The demo landing: the single-agent story stays the hero (operator
// decision); the two-tree containment story is the second screen.
test.describe("demo landing", () => {
  test("single-agent hero leads; two-tree containment is the second screen", async ({ page }) => {
    await page.goto("/demo.html");
    // hero: the single-agent story
    await expect(page.getByRole("heading", { level: 1, name: /Your agent lies when its tools fail/ })).toBeVisible();
    // second screen: the multi-agent two-tree story, both worlds
    await expect(page.getByRole("heading", { level: 2, name: /Watch the lie spread/ })).toBeVisible();
    await expect(page.getByText("UNGOVERNED")).toBeVisible();
    await expect(page.getByText("GOVERNED", { exact: true })).toBeVisible();

    // the two-tree recording plays to the divergence + containment table
    await page.getByRole("button", { name: /Run the recording/ }).nth(1).click();
    await expect(page.getByText("FABRICATION ESCAPED")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("CONTAINED", { exact: true })).toBeVisible();
    await expect(page.getByText("1/1 boundaries held")).toBeVisible();
    await expect(page.getByText("fabricated_failure")).toBeVisible();
  });
});

// Once something is connected, Home stays the two ways in — not another page —
// with a line back to what is connected, and the recording still plays there.
test.describe("connected home", () => {
  test.describe.configure({ timeout: 60_000 });
  test.beforeEach(async ({ page }) => {
    await setConnection(page, { mode: "demo" });
  });

  test("the same Home, a line back to the example, the recording plays to the receipt", async ({ page }) => {
    await page.goto("/#/home?for=production");
    await expect(page.getByTestId("first-visit")).toBeVisible();
    await expect(page.getByText("pick a depth")).toHaveCount(0);
    await expect(page.getByTestId("demo-govern")).toContainText("DENIED", { timeout: 15_000 });
    await expect(page.getByTestId("demo-catch")).toContainText("FABRICATED TOOL RESULT", { timeout: 40_000 });
    await page.getByTestId("home-back").getByRole("button").click();
    await expect(page).toHaveURL(/#\/govern$/);
  });
});
