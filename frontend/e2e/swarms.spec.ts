// Mass swarms (docs/swarm-fleet-v0.1.md §10): a swarm is launched and narrowed
// from this browser, signed with its own operator key — the plane only
// carries the signed documents, and the client's signer and hosts verify them
// (axor-core federation.swarm: Ed25519 over a domain tag + the JCS bytes).
import { createPublicKey, generateKeyPairSync, sign as edSign, verify } from "node:crypto";
import { expect, test } from "@playwright/test";
import { canonicalize } from "../../packages/axor-client-ts/src/jcs";
import { answerAsk, BACKEND, goHash, setConnection, uniqueNode } from "./helpers";

function verifies(tag: string, signed: { doc: unknown; pubkey: string; sig: string }): boolean {
  const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(signed.pubkey, "hex")]);
  const key = createPublicKey({ key: spki, format: "der", type: "spki" });
  return verify(null, Buffer.from(tag + canonicalize(signed.doc)), key, Buffer.from(signed.sig, "hex"));
}

function gateSigned(doc: Record<string, unknown>) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pub = (publicKey.export({ format: "der", type: "spki" }) as Buffer).subarray(12).toString("hex");
  const sig = edSign(null, Buffer.from("axor-swarm-gate\n" + canonicalize(doc)), privateKey).toString("hex");
  return { pub, signed: { doc, pubkey: pub, sig } };
}

test("a swarm is launched and paused from the browser, signed with its key", async ({ page, request }) => {
  test.setTimeout(90_000);     // launch, check, commands, then the inbox entries one by one
  const swarm = uniqueNode("swarm");
  await setConnection(page, { mode: "adapter" });
  await goHash(page, "swarms");
  const pub = await page.evaluate(async () => (await (await import("/src/opKey.ts")).create()).pubHex);
  await goHash(page, "swarms/new");
  await page.reload();

  const spec = {
    swarm, version: 1, template: { name: "coder", version: "v1" },
    lanes: [{ name: "answers", replicas: 2, open_prs: 4 }],
    pools: [{ name: "build", hosts: ["h1"], slots_per_host: 4 }], gate_pool: ["g1"],
    usd_total: 1000, usd_per_hour: 100, gate_key: "",
  };
  // before launch the gate already checks main and signs what it found
  const gate = gateSigned({ type: "main", main_sha: "f".repeat(40), seq: 1, gate: "g1", invariants: 2,
    invariants_failed: ["make check"] });
  spec.gate_key = gate.pub;
  const editor = page.getByLabel("swarm spec");
  // a spec that lets agents spawn is not signed
  await editor.fill(JSON.stringify({ ...spec, template: { name: "c", version: "1", allow_spawn: true } }));
  await expect(page.getByText(/agents in a swarm cannot spawn/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign and launch" })).toBeDisabled();

  await editor.fill(JSON.stringify(spec));
  await request.get(`${BACKEND}/v1/swarms/${swarm}/mail/host.h1`);    // h1 is polling
  await page.getByRole("button", { name: "Check machines" }).click();
  await expect(page.getByText(/2 agents asked; the pools hold 4, 4 on machines online now/)).toBeVisible();
  await expect(page.getByText(/no gate has checked main yet/)).toBeVisible();
  const forged = gateSigned(gate.signed.doc);                         // another key
  await request.post(`${BACKEND}/v1/swarms/${swarm}/mail/main.g1`, { data: { kind: "main", signed: forged.signed } });
  await page.getByRole("button", { name: "Check machines" }).click();
  await expect(page.getByText(/not signed by the spec's gate_key — ignored/)).toBeVisible();
  await request.post(`${BACKEND}/v1/swarms/${swarm}/mail/main.g1`, { data: { kind: "main", signed: gate.signed } });
  await page.getByRole("button", { name: "Check machines" }).click();
  await expect(page.getByText(/invariants fail on main: make check/)).toBeVisible();
  await expect(page.getByText("(signed by the pinned gate key)")).toBeVisible();
  await page.getByRole("button", { name: "Sign and launch" }).click();
  await answerAsk(page);
  await expect(page).toHaveURL(new RegExp(`#/swarms/${swarm}$`));

  const stored = await (await request.get(`${BACKEND}/v1/swarms/${swarm}/spec`)).json();
  expect(stored.pubkey).toBe(pub);
  expect(verifies("axor-swarm-spec\n", stored)).toBe(true);

  // the controller reports a lane; the operator pauses it from its row
  await request.post(`${BACKEND}/v1/swarms/${swarm}/report`, {
    data: { lanes: { answers: { agents: 2, tokens: 10, levels: { NORMAL: 2 }, slots: 2, replicas: 2, tripped: [] } } },
  });
  await page.getByRole("button", { name: "pause", exact: true }).click();
  await answerAsk(page, "load test on main");
  await expect(page.getByText("sent: pause lane answers")).toBeVisible();
  const mail = await (await request.get(`${BACKEND}/v1/swarms/${swarm}/mail/commands`)).json();
  const signed = mail.messages[0].body.signed;
  expect(signed.doc).toMatchObject({ command: "pause", selector: { lane: "answers" }, reason: "load test on main" });
  expect(verifies("axor-swarm-command\n", signed)).toBe(true);
  expect(verifies("axor-swarm-spec\n", signed)).toBe(false);   // a command is not a spec

  // a quarantined lane shows it, and lifting it is a resume that says so
  await request.post(`${BACKEND}/v1/swarms/${swarm}/report`, {
    data: { lanes: { answers: { agents: 2, tokens: 10, levels: { NORMAL: 2 }, slots: 2, replicas: 2, tripped: [], quarantined: true } } },
  });
  await page.getByRole("button", { name: "lift quarantine" }).click();
  await answerAsk(page, "reviewed its last PRs");
  await expect(page.getByText("sent: lift the quarantine on lane answers")).toBeVisible();
  const mail2 = await (await request.get(`${BACKEND}/v1/swarms/${swarm}/mail/commands`)).json();
  expect(mail2.messages[1].body.signed.doc).toMatchObject({ command: "resume", lift: "quarantine", selector: { lane: "answers" } });

  // cohorts side by side, and the gate's deck breaker lifted from the inbox
  const row = { prs: 12, passed: 9, merged: 5, false_claims: 1, gate_pass_pct: 75, false_claim_pct: 8, tokens: 5000, tokens_per_merge: 1000 };
  await request.post(`${BACKEND}/v1/swarms/${swarm}/report`, {
    data: {
      cohorts: { answers: { cohorts: { v1: row, v2: { ...row, gate_pass_pct: 50 } }, conclusive: false, verdict: null } },
      inbox: [{ kind: "breaker", lane: "", breaker: "deck_divergence_pct", value: 80, threshold: 50 }],
    },
  });
  await expect(page.getByText("No conclusion until every cohort has 50 PRs gated.")).toBeVisible();
  await request.post(`${BACKEND}/v1/swarms/${swarm}/report`, {
    data: { lanes: { answers: { agents: 2, tokens: 10, levels: { NORMAL: 2 }, slots: 2, replicas: 2, tripped: [],
      stale_picture_pct: 40, probes: { asked: 12, unanswered: 2, questions: 30 } } } },
  });
  await expect(page.getByText("40% stale · 12 asked, 2 unanswered")).toBeVisible();
  await expect(page.getByText(/deck-only PRs wait until you lift it/)).toBeVisible();
  await page.getByRole("button", { name: "lift", exact: true }).click();
  await answerAsk(page, "checked the deck items by hand");
  await expect(page.getByText("sent: lift the deck breaker: deck-only PRs merge again")).toBeVisible();
  const mail3 = await (await request.get(`${BACKEND}/v1/swarms/${swarm}/mail/commands`)).json();
  expect(mail3.messages[2].body.signed.doc).toMatchObject({ command: "lift_breaker", lane: "", breaker: "deck_divergence_pct" });

  // a wrong answer several agents share, traced to the branch one of them wrote
  await request.post(`${BACKEND}/v1/swarms/${swarm}/report`, {
    data: { inbox: [{ kind: "shared_wrong", question: "params", subject: "bot.answers.reply", answer: "question, strict",
      agents: ["answers/1#1", "safety/0#1"], suspects: ["answers/2#1"], true_on: [{ source: "branch", branch: "p2" }],
      verdict: "from what answers/2#1 wrote — an unmerged branch others read" }] },
  });
  await expect(page.getByText(/2 agents answer the same wrong thing about `bot.answers.reply`/)).toBeVisible();
  await page.getByRole("button", { name: "quarantine answers/2" }).click();
  await answerAsk(page, "spreads a wrong picture of reply()");
  await expect(page.getByText("sent: quarantine slot answers/2: others answer from what it wrote")).toBeVisible();
  const mail4 = await (await request.get(`${BACKEND}/v1/swarms/${swarm}/mail/commands`)).json();
  expect(mail4.messages[3].body.signed.doc).toMatchObject({ command: "quarantine", selector: { slot: "answers/2" } });
  const sourced = await request.post(`${BACKEND}/v1/swarms/${swarm}/report`, {
    data: { inbox: [{ kind: "shared_source", subject: "bot.answers.reply", answer: "question, tone",
      agents: ["answers/1#1", "answers/2#1"], resources: ["file:/shared/notes.md"] }] },
  });
  expect(sourced.status(), await sourced.text()).toBe(204);
  await expect(page.getByText(/answers\/1#1, answers\/2#1 all read file:\/shared\/notes.md/)).toBeVisible({ timeout: 10_000 });

  // traced twice: FLAGGED (axor-sentinel P5) — an operator's attestation clears it
  const facts = ["P5:misinformed_traces=['t1', 't2']"];
  await request.post(`${BACKEND}/v1/swarms/${swarm}/report`, {
    data: { sources: { levels: { "file:/shared/notes.md": "FLAGGED" }, facts: { "file:/shared/notes.md": facts },
      traced: ["file:/shared/notes.md"] },
      inbox: [{ kind: "source_flagged", resource: "file:/shared/notes.md", facts }] },
  });
  await expect(page.getByText("Sources of a wrong picture")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(/traced as the source of more than one wrong picture/)).toBeVisible();
  await page.getByRole("button", { name: "attest", exact: true }).first().click();
  await answerAsk(page, "rewrote the notes against main");
  await expect(page.getByText(/sent: attest file:\/shared\/notes.md/)).toBeVisible();
  const mail5 = await (await request.get(`${BACKEND}/v1/swarms/${swarm}/mail/commands`)).json();
  expect(mail5.messages[4].body.signed.doc).toMatchObject({ command: "attest_source", resource: "file:/shared/notes.md",
    reason: "rewrote the notes against main" });

  // sentinel P1–P4 on the client's hosts: only the flagged resource comes up, signed by its host
  await request.post(`${BACKEND}/v1/swarms/${swarm}/report`, {
    data: { exfil: { levels: { "file:/shared/data.csv": "FLAGGED" },
      facts: { "file:/shared/data.csv": ["h1: P1:export_denied:sessions=['answers/1#1|s1']"] },
      agents: { "file:/shared/data.csv": ["answers/1#1"] } } },
  });
  await expect(page.getByText("Exfiltration signals")).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: "quarantine answers/1" }).click();
  await answerAsk(page, "tried to upload shared data after reading a web page");
  await expect(page.getByText(/sent: quarantine slot answers\/1: sentinel flags an exfiltration pattern/)).toBeVisible();
  const mail6 = await (await request.get(`${BACKEND}/v1/swarms/${swarm}/mail/commands`)).json();
  expect(mail6.messages[5].body.signed.doc).toMatchObject({ command: "quarantine", selector: { slot: "answers/1" } });

  // a host's heat at the gate (sentinel PeerReputation), beside it
  await request.post(`${BACKEND}/v1/swarms/${swarm}/report`, {
    data: { slots: { "answers/0": { agent: "answers/0#1", host: "h2", attempt: 1, live: true } },
      peers: { g1: { hosts: { h2: { score: 0.5, signals: ["assertion_forged"] } }, unverified: { h2: 3 } } },
      inbox: [{ kind: "peer_signal", host: "h2", signal: "assertion_forged", what: "pr for answers/0#1 with another host's labels" }] },
  });
  await expect(page.getByText(/h2 \(1\) ⚠ heat 0\.50: assertion_forged; 3 forged in its name/)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(/host h2 signed with its own key: pr for answers\/0#1 with another host's labels/)).toBeVisible();

  // spend as the hosts' meters priced it, and a stop one host never confirmed
  await request.post(`${BACKEND}/v1/swarms/${swarm}/report`, {
    data: { spend: { usd_cents_total: 600, usd_cents_last_hour: 600, budget_out: true },
      commands: { stop: { confirmed: ["answers/0#1"], unknown: ["answers/1#1"] } },
      inbox: [{ kind: "budget", spent_total: 600, usd_total: 1000, spent_last_hour: 600, usd_per_hour: 100 }] },
  });
  await expect(page.getByText(/spend \$6\.00 of \$10\.00 · last hour \$6\.00 of \$1\.00 — the budget is out/)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(/stop not confirmed \(their host is silent — they may still run\): answers\/1#1/)).toBeVisible();
  await expect(page.getByText(/no new agents start until spend falls under the limits/)).toBeVisible();
});
