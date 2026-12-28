# Swarm fleet: what it does, and what is only planned (v0.1)

Many agents of the same kind need a shape that one task with a few does not:
agents are interchangeable, control acts on groups, and no model decides how
many there are.

This document was first a plan. §1 to §8 now say what the code does. What the
plan promised and nobody built is in §9, and nothing else in this repository
may rely on it.

Runtime: `spec-v2-multiagent.md` Ch.4 §4a to §4f. Trust: Ch.7.
Code: axor-core `kernel/swarm.py`, `kernel/controller.py`; axor-wrap
`agents/swarm_signer.py`, `swarm_run.py`, `swarm_pump.py`, `solo.py`,
`program_run.py`, `program_gate.py`; the plane's `swarms.py`, `programs.py`;
`frontend/src/tabs/SwarmLive.tsx`, `SwarmBuild.tsx`, `ProgramLive.tsx`.

A repository's issues are led by the factory (`factory-v0.2.md`), which starts
swarms of its own. An agent that leads others is another thing
(`lead-tree-v0.1.md`).

## 1. Objects

| Object | What it is |
|---|---|
| **Swarm spec** | One signed document: lanes with replicas for each variant, focus and open pull requests; variants; the agent template; pools; budgets in tokens (`tokens_total`, `tokens_per_hour`); an agent's lifetime (turns, hours, tokens); peers; the hosts its sandbox may reach. A field nothing enforces is refused when it is signed. |
| **Lane** | A focus, and how many agents of which variant. |
| **Variant** | `{runtime, provider, model, account_class}`. A runtime with a provider it cannot drive is refused. |
| **Slot** | A place for one agent. It outlives its agents: a dead, silent or expired one is fenced, and the slot's next attempt starts. |
| **Pool** | Names of machines that may host. A gate's machine never hosts agents. |
| **Controller** | Ordinary code on the plane. Each report of a host it compares the spec with what runs and writes orders. It holds no key. |
| **Signer** | A process on the operator's machine. It signs a spawn, a lease or a merge only when it fits the signed spec and the commands since. |
| **Host** | A machine that starts one agent for each signed spawn, for as long as its lease lasts. |
| **axor Keys** | Where a person signs: `axor-wrap keys sign`, or a yes on the paired phone. |
| **Program** | Work given to a swarm: workstreams with their files, a route of gates, members. |
| **Program gate** | Merges one head at a time into `program/<id>`: the check runs on the merged tree. Main is reached only by the program's pull request. |

## 2. How many agents

- **The spec decides.** `replicas` for each variant of a lane. Agents of a
  swarm cannot start agents; their CLI's own subagents are off.
- **More is a new spec version**, signed. Commands only narrow.
- **The signer counts for itself.** A fenced agent counts until its lease is
  over, for the plane's word does not prove that it stopped.
- **An org ceiling**, signed by the org's admin, caps every swarm and is
  applied last.
- **Tokens.** Each host reports what its agents took; the plane adds it up. At
  a limit nothing new is placed and what runs is finished.
- **Open pull requests** of a lane or an agent: over the limit a push is
  refused on the agent's machine.

## 3. Accounts

Agents run on the sign-in of the machine they are on, through the official CLI
(Claude Code and Codex). The token is never read or passed on. When a plan has
no room left, its work waits. A variant on an API key is accepted in a spec
and not started by any host yet.

## 4. The console

- **New swarm** (`#/govern/swarm/build`): a swarm that an agent leads, with its
  work, its lanes and its computers (`lead-tree-v0.1.md` §4 and §10). Start signs
  the swarm and its program in one go. The spec of any other swarm is changed as
  JSON, and the plane reads it with core's parser.
- **Swarm settings** (`#/govern/swarm/settings`): what New swarm starts with, for
  every repository or for one (`lead-tree-v0.1.md` §10).
- **Live swarm**: lanes, declared against live; each slot's attempt and what
  holds it; hosts and free places; the signer's refusals; gate results; tokens
  against their limits.
- **Command bar**: chips choose lanes and variants, the bar says how many
  running agents that reaches, the command goes to axor Keys. Pause, drain,
  stop, quarantine, recycle, scale down, halt merges. Throttle is a signed
  command without a button.
- **Program**: its workstreams, how often each came back and why, its gates,
  its board, Stop.

## 5. Commands

| Command | What it does |
|---|---|
| pause, stop | The selected agents end; nothing new starts there. |
| drain | What runs is finished; nothing new starts. |
| quarantine | It opens no pull request, takes no work of a program, and what it did does not merge. |
| recycle | A fresh attempt in the same slot. |
| scale down, throttle | Lower `replicas`, open pull requests or tokens an hour. |
| halt merges | No head goes in. |

A command is bound to the spec version it was signed for. Lifting one is a new
signed version of the spec, by an operator or above. A service on the
operator's machine may hold a certificate that signs narrowing commands only
(`service: ops_delegate`).

## 6. Programs over several laptops

- Work moves only when its lease is over. A closed lid within the lease keeps
  its work.
- A head is reviewed by another member's agent, where the program says so.
- The gate runs where the program's gateway runs. While that computer is off,
  work goes on and nothing merges.
- The owner can hold a member's program work, and each member can stop their own.

Agents of a program have no board of their own. When a piece goes in, code
compares what the others' files use of it and tells each what changed under
it, between two of its tool calls. `ask_lead` answers from what is declared,
then, in the factory, from the lead. `need_help` gives a piece that is too
large back. The board is for people.

## 7. Who may do what

| Action | Kind | Signature |
|---|---|---|
| start, more replicas, another variant, a higher limit, lift a command | a spec version | `operator`, in axor Keys |
| any command of §5 | narrowing | any certificate that covers what it selects |
| the org ceiling | above every spec | `org_admin` |
| Stop of a program | narrowing | none: a click |
| sign in an account | on the machine | none here: the CLI's own login |

## 8. Scale

A host reports for all its agents at once. On the plane an agent, an order, a
gate result and a trace event are a row each, so a report costs what it speaks
of. The trace is bounded. An agent's own session stays on its machine.

## 9. Planned, not built

Do not promise these. Each would need its own decision.

| What the plan said | What there is instead |
|---|---|
| **Growth waves** with health conditions, a gap between starts | A new signed version for more replicas. |
| **Breakers** in the spec (refusal rate, false claims, broken main, spend rate, review pairs, dying slots), tripped by the signer, one inbox entry each | An agent's own limits; a workstream stops after its attempts; the signer locks itself when its ceiling no longer holds. A person pauses the rest. The console can show a member's breaker, and nothing sets one. |
| Dollar budgets, prices, a meter proxy for API keys | Tokens. |
| A rate for new modules, `probe_rate`, `route_mode` | Refused when signed. |
| Another lane or model family as the review rule of a lane | The review rule of a program. |
| Builder: pools by dragging, clearance of providers by path, breaker rules, train width, a judge with a style file, a check before launch | The builder of §4. |
| A grid of lanes by variants with pass rates and spend by provider; choosing by member or provider | Lists by lane and slot; choosing by lane and variant. |
| Machines with signed role toggles, a fingerprint shown on the machine, health of adapters | Machines as `axor-wrap connect` and Settings have them. |
| A second gate laptop that takes over; members shown as asleep | One gate, with the gateway. |
| A signed revert of a merge | A person's revert on GitHub. |
| Browser pictures of over 1,000 slots | Not tried. |
