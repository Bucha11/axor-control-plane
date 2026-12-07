// nodeNames.ts, the one place a node id becomes words: pure, no page.
import { expect, test } from "@playwright/test";
import { describeNode, detailWords, machineWords, nodeName, parseCodingNode, sessionOfNode, sessionState }
  from "../src/nodeNames";
import type { RemoteHost, RemoteSession } from "../src/api";

const NOW = Date.parse("2026-12-07T14:30:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

const session = (over: Partial<RemoteSession> = {}): RemoteSession => ({
  id: "claude-code:2240c31f-aaaa", agent: "claude-code", session_id: "2240c31f-aaaa-bbbb-cccc-dddddddddddd",
  cwd: "/home/ada/shop-api", title: "shop-api", profile: null, profile_color: null, status: "working",
  last_tool: "", terminal: "tmux", controllable: true, topic: "fix the login redirect", updated: ago(5_000),
  ...over });
const host = (sessions: RemoteSession[], name = "KOMPUTER (WSL)", id = "m-wsl"): RemoteHost => ({
  machine_id: id, host: name, online: true, last_seen: ago(1000), sessions });

test.describe("node ids read", () => {
  test("a session's id: agent, machine, the session's first 8", () => {
    expect(parseCodingNode("claude-code-KOMPUTER-WSL-2240c31f")).toEqual(
      { agent: "claude-code", machine: "KOMPUTER-WSL", tail: "2240c31f", parent: null, sub: null });
    expect(parseCodingNode("qwen-code-mac.local-0a1b2c3d")?.machine).toBe("mac.local");
  });

  test("a subagent's id names its session", () => {
    const p = parseCodingNode("claude-code-KOMPUTER-b01f22e5.Explore-50ab12cd")!;
    expect(p.parent).toBe("claude-code-KOMPUTER-b01f22e5");
    expect(p.sub).toBe("Explore");
  });

  test("anything else is no coding session", () => {
    expect(parseCodingNode("refund-copilot")).toBeNull();
    expect(parseCodingNode("proxy")).toBeNull();
  });

  test("the machine as it named itself; a WSL one as axor-wrap names it", () => {
    expect(machineWords("KOMPUTER-WSL", ["KOMPUTER (WSL)"])).toBe("KOMPUTER (WSL)");
    expect(machineWords("KOMPUTER-WSL")).toBe("KOMPUTER (WSL)");
    expect(machineWords("ada-laptop", ["ada laptop"])).toBe("ada laptop");
  });
});

test.describe("a node in words", () => {
  test("the session's topic as this device has it; agent · machine · folder under it", () => {
    const l = describeNode("claude-code-KOMPUTER-WSL-2240c31f", null, [host([session()])]);
    expect(l.name).toBe("fix the login redirect");
    expect(detailWords(l)).toBe("Claude Code · KOMPUTER (WSL) · shop-api");
    expect(l.session?.machineId).toBe("m-wsl");
  });

  test("another provider is said beside the agent", () => {
    const l = describeNode("claude-code-KOMPUTER-WSL-2240c31f", null,
      [host([session({ provider: "DeepSeek", model: "deepseek-flash" })])]);
    expect(l.agent).toBe("Claude Code · DeepSeek · deepseek-flash");
  });

  test("without the laptop's session: the plane's title, then the folder; never the id", () => {
    const id = "codex-KOMPUTER-041c3686";
    const titled = describeNode(id, { profile: { kind: "coding", agent: "codex", developer: "d", title: "add tests",
                                                 repo_label: "acme/api" } }, []);
    expect(titled.name).toBe("add tests");
    expect(detailWords(titled)).toBe("Codex · KOMPUTER · acme/api");
    const folder = describeNode(id, { profile: { kind: "coding", agent: "codex", developer: "d", repo_label: "acme/api" } }, []);
    expect(folder.name).toBe("acme/api");
    expect(detailWords(folder)).toBe("Codex · KOMPUTER");
    const bare = describeNode(id, null, null);
    expect(bare.name).toBe("Codex session");
    expect(nodeName(id, null, null)).toBe("Codex session · KOMPUTER");
    for (const s of [titled.name, folder.name, bare.name, detailWords(bare)]) expect(s).not.toContain("041c3686");
  });

  test("a subagent: what it was asked, or its kind; its session is its parent", () => {
    const id = "claude-code-KOMPUTER-b01f22e5.Explore-50ab12cd";
    expect(describeNode(id, null, null).name).toBe("Explore subagent");
    expect(describeNode(id, null, null).parent).toBe("claude-code-KOMPUTER-b01f22e5");
    expect(describeNode(id, { profile: { kind: "coding", agent: "claude-code", developer: "d",
      title: "Explore: find the redirect" } }, null).name).toBe("Explore: find the redirect");
    // a subagent is never joined to its parent's laptop session
    expect(sessionOfNode(id, [host([session({ session_id: "b01f22e5-0000" })])])).toBeNull();
  });

  test("a production agent: its profile's title, else its own name", () => {
    expect(nodeName("refund-copilot", null, null)).toBe("refund-copilot");
    expect(nodeName("refund-copilot", { profile: { kind: "agent", agent: "x", developer: "", title: "Refunds" } }, null))
      .toBe("Refunds");
    expect(nodeName("proxy", null, null)).toBe("test runs (proxy)");
  });

  test("two machines with one session prefix: the one the id names", () => {
    const a = host([session()], "KOMPUTER", "m-win");
    const b = host([session()], "KOMPUTER (WSL)", "m-wsl");
    expect(sessionOfNode("claude-code-KOMPUTER-WSL-2240c31f", [a, b])?.host.machine_id).toBe("m-wsl");
    expect(sessionOfNode("claude-code-KOMPUTER-2240c31f", [a, b])?.host.machine_id).toBe("m-win");
  });
});

test.describe("what a coding session is doing", () => {
  test("as Sessions says it, when this device has the session", () => {
    expect(sessionState({ session: session({ status: "permission" }), now: NOW })).toMatchObject(
      { word: "asks for permission", tone: "asks", rank: 0, older: false });
    expect(sessionState({ session: session({ status: "asks" }), now: NOW }).word).toBe("waits for you");
    expect(sessionState({ session: session({ status: "working" }), now: NOW }).word).toBe("working");
    expect(sessionState({ session: session({ status: "done" }), now: NOW }).word).toBe("done");
    const ended = sessionState({ session: session({ status: "ended", updated: ago(20 * 60_000) }), now: NOW });
    expect(ended.word).toMatch(/^ended \d\d:\d\d$/);
    expect(ended.older).toBe(true);
    expect(sessionState({ session: session({ status: "ended", updated: ago(60_000) }), now: NOW }).older).toBe(false);
  });

  test("from the plane: a call now is working; a heartbeat is open, with its last step", () => {
    expect(sessionState({ activeRun: true, heartbeat: ago(2000), now: NOW }).word).toBe("working");
    expect(sessionState({ heartbeat: ago(3000), now: NOW }).word).toBe("open");
    expect(sessionState({ heartbeat: ago(3000), lastStep: ago(5 * 60_000), now: NOW }).word)
      .toMatch(/^open · last step \d\d:\d\d$/);
  });

  test("silence: last active, and older past ten minutes; a subagent has finished", () => {
    const quiet = sessionState({ heartbeat: ago(28 * 60_000), now: NOW });
    expect(quiet.word).toMatch(/^last active \d\d:\d\d$/);
    expect(quiet).toMatchObject({ tone: "ended", older: true });
    expect(sessionState({ heartbeat: ago(60_000), now: NOW }).older).toBe(false);
    expect(sessionState({ heartbeat: ago(60_000), subagent: true, now: NOW }).word).toMatch(/^finished /);
  });
});
