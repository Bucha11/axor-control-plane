# Swarm fleet — product behaviour and UI (v0.1)

A task with a handful of agents is not a swarm. Hundreds of interchangeable agents need
a different shape:
- agents are interchangeable;
- control acts on groups;
- spawning is never a model's decision.

Normative sources:
- runtime: spec v2 Ch.4 §4a–§4f;
- trust: Ch.7;
- items M1–M13, H1–H8 and PG0–PG12 of the swarm implementation plan.

This document fixes the objects, the screens and what each action needs.

## 1. Objects

| Object | What it is |
|---|---|
| **Swarm spec** | one signed document: lanes, variants, replicas, pools, budgets, flow limits, agent lifetime, route mode, breaker rules, growth waves |
| **Lane** | a focus (prompt, channel), a variant mix, a review rule |
| **Variant** | `{runtime, provider, model, prompt_version, account_class (subscription \| api), seat?}`; a model family is never a trust level |
| **Slot** | a place for one agent; outlives its agents (dead, stale or recycled agents are fenced and the slot's next attempt starts) |
| **Pool** | machines that may host a lane's slots; subscription seats only on their owner's machines |
| **Controller** | reconciles spec and heartbeats; holds no key that can sign an effect; may only propose a breaker trip |
| **Signer** (`service: signer`) | a service on the operator's own machine; signs spawn, lease and merge orders that fit the signed spec, and breaker narrowing (under an `ops_delegate` cert the spec bounds). Never a spec |
| **axor Keys** | the person's own signer app (extension + desktop companion, spec v2 Ch.7 §6); every human signature is made here |
| **Gate** | checks every PR, fetched by sha; the only identity that pushes main |

## 2. Spawning and growth

- **The spec decides how many.** `replicas` per variant per lane. Agents cannot spawn
  agents, their CLI's own subagents included. "More hands" is a proposal that lands in the signing inbox with the
  proposer's labels.
- **Waves.** Growth is written in the spec as waves
  `(lane, +replicas, not_before, if: [health predicates])`. The controller runs them
  deterministically. Slots in a wave start `spawn_gap` apart.
- **What agents know of each other.** Agents of a program have no board of their own:
  what one needs of another's work comes from code. A piece that goes in is compared
  with what the others' files use, and each is told, between two of its tool calls, of
  the declarations that changed under it. `ask_lead` answers from what is declared, then
  from the lead (factory work only). `need_help` gives a piece that is too large back to
  the lead. The board (`#program` and a channel per workstream) is for people: the
  owner's signed posts and each member's word on its work.
- **New-module rate.** New-module PRs per hour ≤ `max(floor, merges in the last
  hour)`. Fixes and changes to existing modules are never limited. It is charged on
  every new head, by its diff class. Fixes, reverts and changes to existing modules are
  exempt.

## 3. Accounts: subscription and API

- **API** variants run through the host's meter proxy. The agent holds no key, and
  spend is priced from the catalog (or shown "price unknown"; never estimated).
- **Subscription** variants run on the seat owner's own machine, through the official
  CLI only. The token is never read, extracted or proxied. Concurrency is small. When
  the seat hits its limit, its slots pause or move to a declared, capped API fallback.
  Load is never spread across seats to dodge a limit.
- **The fleet view shows capacity** as seats × windows ("2 sessions, ~40% of the
  5-hour window left") next to API spend.

## 4. Screens

### 4.1 Swarm builder

- **Lanes** as cards: focus, channel, the variant mix as absolute counts, the review
  rule (another family or another lane), lifetime and recycle.
- **Variant chips** come from what machines and accounts actually offer. Runtime ×
  provider pairs the matrix forbids are not offered. Adapters must have passed
  conformance.
- **Machines and pools:** drag machines into pools; live capacity (slots, seats,
  inference).
- **Growth:** a timeline of waves with their conditions and a preview ("by 14:00
  Thursday, 300 agents if gate refusals stay under 20%").
- **Policy:**
  - protected paths from the repo tree;
  - the provider clearance matrix (lanes × providers, deny paths);
  - minimum containment;
  - budgets by provider and variant;
  - breaker rules.
- **Gate:**
  - invariants, tests and deck;
  - the judge (model, family rule, STYLE file);
  - train width;
  - required reviews.
- **Launch** takes four steps:
  1. live validation (the same rules as the runtime's spec parser);
  2. a pre-launch check (machines online, seats signed in, main's invariants green);
  3. the diff;
  4. **sign in axor Keys**.

  A later version uses the same flow, diffed against the running one.

### 4.2 Live fleet

- A grid of **lanes × variants**, with:
  - declared vs live slots;
  - attempts and recycles;
  - gate pass rate and false claims;
  - spend by provider;
  - breakers and exceptions;
  - merge train state;
  - main head.
- **Command bar:** click chips to build a selector (`lane=answers`,
  `provider=openai`, `member=alice`).
  - The bar shows **how many agents** the selector hits before signing.
  - Narrowing commands are one signature (pause, drain, stop, throttle, quarantine,
    recycle, scale down, halt merge train).
  - **Every widening button opens the spec editor** with the change prefilled.
    Widening is never a command.
- **Drill-down:**
  - slot → attempts → PRs, probes and sessions (traces pulled from the operator's side
    on demand);
  - file → reputation and facts;
  - gate → its signed result.

### 4.3 Machines

- Enrol by an install line plus pairing in axor Keys: the SAS and the host-key
  fingerprint are compared with the machine. The machine displays the org root
  fingerprint itself.
- **Roles are toggles:** agent host, gate runner, signer, contributes to a program.
  Each toggle is a signed order. "Contributes to a program" in mode (b) (a member's
  machine serving another operator's program) offers API variants only, never
  subscription seats.
- **Seats:** sign in through the CLI's own login on that machine. The console never
  sees a credential.
- **Health:**
  - freshness of revocation data;
  - containment (runtime sandbox present);
  - adapters and their conformance;
  - free slots, seat windows, last heartbeat.

## 5. Breakers

- Rules live in the signed spec:
  - gate refusal rate, false "beats main" claims, stale-picture rate;
  - broken main, spend rate, duplicate PRs;
  - review-pair concentration, deck divergence;
  - dying slots, no progress.
- A trip is evaluated and signed by the operator's own signer as a narrowing command.
  The controller only proposes. Agent-local rules apply in the agent's own sidecar.
- **One inbox entry per trip,** not one per agent ("lane answers: 70% refusals in the
  last hour — paused", not 250 entries).
- **Lifting is a signed human action.**

## 6. Telemetry at scale

- Agents heartbeat to their host daemon, which batches per machine to the lane
  controller.
- The plane gets lane aggregates every T, and exceptions immediately.
- Full traces stay with the operator and are pulled on demand.
- Above about 1,000 slots the browser renders aggregates by lane and variant, never
  per-slot streams.

## 7. Laptop programs ("Voltron")

Several people, each on a laptop with their own subscription, in one program:
- **A closed lid** pauses that member's agents and shows the member as *asleep*. Their assignment lease (default 8 h)
  keeps their workstream theirs overnight.
- **PRs are gated on another member's laptop.** If no gate laptop is awake,
  integration shows *waiting for a gate machine*, and member work continues.
- **The owner's phone** can pause any member's program work, and each member can stop
  their own, with no laptop awake.
- **Capacity is per person:** seats and windows, not dollars.

## 8. What each action needs

| Action | Kind | Signature |
|---|---|---|
| launch, add replicas, add a variant, widen a pool, raise a budget | spec version (widening) | axor Keys, `operator` |
| pause, drain, stop, throttle, quarantine, recycle, scale down, halt train | narrowing command | any cert covering the selector, incl. phone `ops_delegate` |
| resume after an operator's pause, lift a breaker | widening | the pauser or above, in axor Keys |
| revert a merge | write, executed by the gate | axor Keys, `operator` |
| sign in a seat | machine action | none in the console; done by the CLI on the machine |

## 9. Tests (end to end, by clicks)

1. Build a 2-lane, 3-variant swarm by clicks only. Validation refuses a codex ×
   anthropic variant. Launch signs, and the controller starts the declared counts.
2. A "raise replicas" command does not exist; the button opens the spec editor.
3. `pause lane=answers` from the command bar shows "affects 120 agents" and pauses
   exactly them.
4. A lane at 70% refusals pauses with one inbox entry.
5. A subscription variant is never placed on a machine that does not report its
   seat.
6. In a laptop program, closing one laptop shows the member as asleep and moves
   nothing.
