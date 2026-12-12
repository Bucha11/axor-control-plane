# Swarm route — product behaviour and UI (v0.1)

A swarm given only a goal and a final eval finds out it went wrong at the end, and pays
for every wrong branch in full. A route is the middle ground: **gates fixed in
advance**. Each gate says what must be true of the world and of the agents'
understanding at that point, never how to get there. Between gates the swarm is free.

Normative sources:
- runtime: spec v2 Ch.4 (attempts, leases) and Ch.7 (signing);
- items C1–C8, J1 and PG4 of the swarm implementation plan.

This document fixes what a person sees and does.

## 1. Objects

| Object | What it is | Who changes it |
|---|---|---|
| **Route** | ordered gates, pinned by hash in the run's root spawn event | a new signed version (author: an `operator`, or a `program_owner` for a program) |
| **Gate** | `world` predicates, `outputs`, `context` questions (held out), the next leg's `budget` and `max_attempts`, and the workstreams the leg opens | part of the route |
| **Leg** | the work between two gates; may run several candidates | the controller, within the gate's budget |
| **Gate result** | `{head_sha, base_sha, predicted_base, route_or_spec_hash, deck_hash, checks, verdict}`, signed by a `service: gate` cert; valid only while main equals the base it was checked on | only the gate runner |
| **Approval** | `approved_by(person, diff_sha)`: a signed approval of one diff | a person with an `operator` or `program_owner` cert, in axor Keys |

A route is **config, not a command.** Raising a leg's budget or attempts mid-run is a
new signed version. Commands only narrow (spec v2 Ch.7 §5).

## 2. Route builder

- **Gates on a horizontal timeline.** Each gate is a card with three parts.
  - **World:** conditions from a palette:
    - tests pass at a commit, and tests are not weakened versus base;
    - a file exists, a commit is on a branch, a tool result matches;
    - a bound output from an earlier gate (`{gate2.test}`);
    - a judge verdict (J1);
    - `approved_by`.
  - **Context:** questions derived automatically from the world conditions ("does
    `{gate2.test}` pass?", "where is `{output}`?"). They are shown to the route's
    author, marked **hidden from agents**, and never appear in an agent's context or
    workspace. Hand-written questions are optional; answers have a schema (path,
    number, enum, yes/no), never free text.
  - **Next leg:** budget, attempts, candidates in parallel, and the workstreams it
    opens (programs).
- **Preview** marks which conditions are checked deterministically and which need the
  judge, and shows the gate's expected cost (checks, probes, judge calls).
- **Templates:** bug fix (failing test → fix → approval), feature (interface → tests
  → implementation → approval), open-ended (deck + judge, no fixed end).
- **Signing:** the builder hands the canonical route to the person's axor Keys, which
  shows the route and its diff against the version in force and signs. A route the
  lead agent proposes arrives as a signing request carrying the agent's labels.

## 3. The run view

- **The timeline** shows each gate as *pending*, *checking*, *reached*, *refused* or
  *lag*. A gate does not open the next leg while its checks run, and the wait is shown
  as the route's own price.
- **Verdict per gate**, read from the signed gate result:

| World | Context | Shown as | What happens |
|---|---|---|---|
| reached | expected | **reached** | the next leg opens |
| not reached | expected | **belief gap**: the agent thinks it is done and it is not | leg rejected, EvidenceCase, retry narrower |
| reached | not expected | **context lag** | the gate digest is delivered to the lagging agents |
| not reached | not expected | **not yet** | keep going within budget |
| any | off course | **off course** | localize, excision proposal, level up |

- **Across agents:** the same question goes to every agent at a gate. Disagreement is
  shown on the gate. A shared wrong answer names the agent it started from (taint
  graph).
- **Gate digest:** the checked facts, bound outputs and changed files the next leg
  starts from. Model-written text (PR text, summaries) is never part of it.

## 4. PRs and approval

- **Per PR:**
  - the signed gate result: invariants, tests, the "not weakened" check, deck items
    scored on items at actual main only, judge verdicts with the judge's family;
  - reviews, and who was assigned;
  - the refusal reason in words;
  - its position in the merge train.
- **Approval gate:** a diff viewer over the exact sha. **Approve** signs
  `approved_by(you, diff_sha)` in axor Keys. **Return with comment** reopens the leg
  before it, with the comment as operator input; it is not a route change.
- **Revert after a post-merge failure:** a signed action executed by the gate, never a
  narrowing command.
- **Route mode** (in the run's signed spec) decides what happens after the last gate:
  - **task route:** the run ends with one branch from the surviving candidate and one
    PR from it. The swarm never merges to main on its own;
  - **continuous** (swarm fleets): PRs that pass the gate enter the merge train, and
    the gate merges them. A post-merge failure is reverted as above.

## 5. Programs (several operators)

- The program gate runs every route gate on the **integration branch**. A member's
  "gate reached" is a claim until then.
- Context probes are held out only on the program's own hosts. For member swarms
  (org peers) they are advisory, shown as such, and never decide a gate.
- For laptop programs, each gate card shows which gate laptop checks it, and the gate
  shows *waiting for a gate machine* when none is awake.

## 6. What a person can do, and with what

| Action | Kind | Signature |
|---|---|---|
| create or change a route; raise a leg's budget | config (widening) | axor Keys, `operator` / `program_owner` |
| approve a diff; return with comment | approval | axor Keys, `operator` / `program_owner` |
| halt the merge train; pause a leg | narrowing command | any cert covering it, including a phone `ops_delegate` |
| revert a merge | write, executed by the gate | axor Keys, `operator` / `program_owner` |

## 7. What each run shows about its cost

These come from an ordinary run, not from a benchmark:
- spend per leg, and tokens spent on candidates dropped at a gate;
- the probes' own cost (one inference per agent per question per gate);
- what each gate caught (belief gaps, context lags, shared wrong answers);
- the time legs waited on gate checks.

Whether a route saves tokens overall is measured in axor-lab (C8), not in this UI.

## 8. Tests (end to end, by clicks)

1. Build a three-gate bug-fix route from the template; axor Keys shows it; signing
   pins it into the run.
2. An agent reports gate 2 with red tests; the timeline shows **belief gap** and an
   EvidenceCase.
3. Context questions appear in the author's builder and never in any agent's context.
4. "Raise leg budget" from the run view opens a new route version in axor Keys, not
   a command.
5. The run cannot end until `approved_by` is signed over the final diff's sha.
