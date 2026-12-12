# Runtime adapter contract v0.1

Plan item R1. Conformance suite version **1**.

Governance reaches a CLI agent (Claude Code, Codex, Qwen Code, …) only through
its hooks. A runtime whose hooks do not meet this contract is ungoverned: no
protected paths (E2), no attempt fencing (W1–W3), no containment check (K1),
no hook identity (G6). Such a runtime may not run in a swarm lane or as a tree
node.

An **adapter** is the thin mapping between one runtime's hook wire format and
the governor's events. In axor-wrap the adapters live in
`axor_wrap/agents/events.py` (parsing, answers) and `axor_wrap/agents/taxonomy.py`
(tool names and arguments). The registry and the suite live in
`axor_wrap/agents/contract.py`.

## 1. What a runtime must give

| Event | Kind | Carries | Required |
|---|---|---|---|
| before a tool call | `pre_tool` | tool name, its arguments, a call id | yes |
| after a tool call (also a failed one) | `post_tool` | tool name, arguments, its result | yes |
| a prompt the session is given | `prompt` | the prompt | yes |
| the session stops answering | `stop` | its last message | yes |
| session start, session end | `session_start`, `session_end` | — | where the runtime has them |
| a native subagent | `subagent_start` / `subagent_stop` events, or a `pre_tool` call read as `delegate` | its id and type, or its prompt | if it has subagents; the adapter declares which (`delegation: events \| tool`) |

Tool arguments must be the real ones: the governor's canonical form (`bash`
with the command line, `write` with every file the call writes, `read`,
`web_fetch`, `delegate`, …) is derived from them. A write tool the taxonomy does
not know is an ungoverned write, and fails the suite.

## 2. What a runtime must take

- **Deny.** A `pre_tool` answer that refuses the call, with a reason the model
  sees. The call does not run.
- **Annotate.** An answer that lets the call run and adds context the model
  sees. Declared per adapter (`pre_tool_annotate`): Codex is not known to read
  it on PreToolUse, so its adapter does not claim it; nothing relies on it to
  govern.
- A hook that fails or times out must not let a call through silently. Where
  the runtime does let it through, the adapter documents it.

## 3. Identity from the channel

An event is a node's only with the token its run was issued (plan G6). The
run's starter mints the token, tells the sidecar before the agent starts, and
passes it to the hooks. The node id the model can read is a name, not a proof.
An adapter must deliver the run's `AXOR_NODE_ID` and `AXOR_NODE_TOKEN` to every
hook invocation. The suite checks that the adapter reads them from the hook's
environment; that the runtime passes its environment to its hooks is a
property of the runtime, checked on a live CLI (see §6).

Until the runtime is sandboxed (K1), the token is in the environment the
agent's tools inherit. The channel identity then stops tokenless events, not
a node speaking as itself. Acceptance never trusts what hooks report (E3).

## 4. Conformance suite

One scripted session per adapter, written in that runtime's own wire format
(its tool names and argument shapes):

1. a prompt;
2. a test run (`pytest -q`) before and after, the result carried after;
3. a write to `src/a.py` before and after (Codex: an `apply_patch`);
4. a stop;
5. a native subagent, as the adapter declares the runtime reports one.

An adapter passes when:

- the governed trace, `(kind, canonical tool, what it acts on)`, is exactly
  the expected one, and the **same through every adapter**;
- every required kind appears;
- every `post_tool` carries the call's result;
- the subagent step yields `subagent_start`/`subagent_stop` (`delegation:
  events`) or a `delegate` call (`delegation: tool`);
- every event carries the node's id and token as the run set them;
- every `pre_tool` answer has the keys the three runtimes are documented to
  read (one shared record today: they take the same form): a deny always, an
  annotation where the adapter declares it. The suite fails when the answer
  stops carrying them.

## 5. Admission

`ADAPTERS` names, for each runtime, the suite version its adapter last passed,
how it reports delegation (`events` or `tool`), whether it reads a pre-tool
annotation, and what is unverified on a live CLI. A tree node (and its fallback) is refused
when its tree is read if its runtime:

- has no adapter, or
- has an adapter that passed an older suite version.

A node that starts its runtime with its own `command` must start that
runtime's CLI (`claude`, `codex`, `qwen`): any other program would run with no
hooks. Only the operator's own environment (`AXOR_TRUST_NODE_COMMANDS=1`, never
a tree file) admits a stand-in that fires the hooks itself — the test agents.
Skill dry runs and recipe drafts are refused the same way. Raising
`SUITE_VERSION` means every adapter is checked again before it runs.

An adapter lists what is not yet checked on a live CLI (`unverified`). It is
admitted; what it lists is said here and in its entry.

## 6. Open

- The suite runs the adapters on recorded payloads, not on a live CLI. Each
  runtime's real hook payloads are checked by its own tests
  (`tests/test_qwen_code.py`, …). A runtime release that changes its wire format
  is caught only when those are refreshed.
- Codex, unverified on a live CLI: that its hooks receive the run's
  environment (if they do not, every Codex node's calls are refused, G6), and
  that its hooks fire for `apply_patch` (if they do not, its writes are seen
  only by the gate's checks).
- A new harness (Pi, others) gets an adapter, a scripted session in its own
  format, and an entry in `ADAPTERS` after it passes.
