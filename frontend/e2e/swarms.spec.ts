// Mass swarms (docs/swarm-fleet-v0.1.md §10): a swarm is launched and narrowed
// from this browser, signed with its own operator key — the plane only
// carries the signed documents, and the client's signer and hosts verify them
// (axor-core federation.swarm: Ed25519 over a domain tag + the JCS bytes).
import { createPublicKey, verify } from "node:crypto";
import { expect, test } from "@playwright/test";
import { canonicalize } from "../../packages/axor-client-ts/src/jcs";
import { answerAsk, BACKEND, goHash, setConnection, uniqueNode } from "./helpers";

function verifies(tag: string, signed: { doc: unknown; pubkey: string; sig: string }): boolean {
  const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(signed.pubkey, "hex")]);
  const key = createPublicKey({ key: spki, format: "der", type: "spki" });
  return verify(null, Buffer.from(tag + canonicalize(signed.doc)), key, Buffer.from(signed.sig, "hex"));
}

test("a swarm is launched and paused from the browser, signed with its key", async ({ page, request }) => {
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
    usd_total: 1000, usd_per_hour: 100, gate_key: "ab".repeat(32),
  };
  const editor = page.getByLabel("swarm spec");
  // a spec that lets agents spawn is not signed
  await editor.fill(JSON.stringify({ ...spec, template: { name: "c", version: "1", allow_spawn: true } }));
  await expect(page.getByText(/agents in a swarm cannot spawn/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign and launch" })).toBeDisabled();

  await editor.fill(JSON.stringify(spec));
  await request.get(`${BACKEND}/v1/swarms/${swarm}/mail/host.h1`);    // h1 is polling
  await page.getByRole("button", { name: "Check machines" }).click();
  await expect(page.getByText(/2 agents asked; the pools hold 4, 4 on machines online now/)).toBeVisible();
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
});
