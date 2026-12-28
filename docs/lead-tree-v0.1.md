# A swarm and who leads it: root, parents, leaves (v0.1)

How the factory's way `swarm` works, and a swarm started without the factory.
One agent leads the whole task while it is worked on: it starts agents, sends
them what they need to know, stops them and takes in what they made. A part that
is itself too large goes to a parent, an agent that leads agents of its own.

The lead decides **what** is done: the pieces, their files, their order, and
the lane each goes to. Code decides **who and where**: the model, the computer
and the tokens come from the lanes the operator signed (§4). Nothing the lead
reads, an issue, a file or an agent's words, can change them.

For large swarms the rule of `spec-v2-multiagent.md` §4f stands: controllers,
not lead agents.

Code: axor-core, `kernel/composition.py` (the lanes, and the one function that
admits an agent). axor-wrap, `agents/share.py` (what each may, and the signer), `agents/lead_run.py` (the
keeper), `agents/lead_files.py` (its files), `agents/context_mcp.py` (the lead's tools), `agents/factory.py` (the
mode). Console: `components/Lanes.tsx`, `components/LeadTree.tsx`, and
`lanes.ts` of `@axor/client`.

## 1. Why somebody leads

| | Who cuts the work | When it is cut again | Fits |
|---|---|---|---|
| `tree` | nobody: one agent | never | most issues |
| `swarm` | an agent that stays | whenever something comes back | much work, or work whose shape shows only on the way |

Work that is only cut in advance has nobody who sees that one piece came out
differently and tells the other, or starts a piece that nobody thought of. The
price of a lead that stays is one more session, open for the whole task.

## 2. Who is who

```
operator's key ── signs ──► the root's share
                               │
          keeper (ordinary code, one process in the program's one slot)
          ├── root lead          an agent, reads only
          │     ├── leaf           an agent, writes in its own files
          │     ├── parent lead    an agent, reads only
          │     │     ├── leaf
          │     │     └── leaf
          │     └── neighbour      a part done by another computer's swarm
          ├── admission          the lanes against who runs: yes, on which computer, or no
          ├── signer             asks the same again of what was signed, signs a share or refuses
          └── gates              one per lead: what passes goes into its branch
```

**The keeper is code.** It holds the keys, starts and ends processes, counts
tokens, starts again what fell over, runs the gates and writes the plan down.
**A lead is an agent.** It proposes. It has no key, no write access to the
code, no command that merges, and no way to start an agent but to ask the
keeper.

The whole tree runs inside one slot of one ordinary signed program with one
workstream. So everything above it stays what it was: the
program's signature, the slot's lease, Stop, the program's gate, the last
checks, the pull request, a red CI that comes back as another round.

## 3. What a lead can do

Tools of the lead's `axor_context` server. `collect` and `finish` wait, the others answer at once.

| Tool | What it asks |
|---|---|
| `start_agent(name, task, lane, paths)` | An agent for a piece, in one of the lanes this lead may use. There is no field for a model, a computer, a budget or a number: a call with one is refused before anything reads it. The name of a piece that ended goes on from what that one left. |
| `send_context(name, text)` | Something a running agent should know. It hears it with its next tool call. It also answers the agent's question. |
| `stop_agent(name, why)` | The agent ends, with all it started. What it did is kept. |
| `collect()` | Waits until something came: a result, a question, a word from above. Up to nine minutes, then "nothing came yet". |
| `finish(summary, outputs)` | The part is done. The keeper checks it (§6) and says what is missing, or ends the session. With `question` instead: it cannot go on without an answer from above, the root's from the person. |

Each answer carries the state of the tree and, lane by lane, how many work in
it, how many may, and what is left of its tokens.
What agents, and the tree, say to a lead is marked as outside text.

A leaf has none of these, and its CLI's own tools for starting agents are off.
It has `ask_lead` and `need_help` (§6.1 of the fleet document); here they reach
the live lead, which answers with `send_context`.

## 4. Lanes

A swarm's signed spec says whom its lead may start. In the console the lanes
come of a few ticks and can be changed one by one.

```yaml
agents: 20                # at once, the lead counted; 2 to 64
spawns_total: auto        # max(12, 6 × agents)
run_tokens: 3000000       # required: there is no "unlimited"
lead: claude-lead@1       # what the lead itself runs
review: reviewer          # the lane whose agents only read; one of them reviews the whole
templates:                # name@version → what runs
  claude-lead@1:  {runtime: claude-code, provider: anthropic}
  claude-coder@3: {runtime: claude-code, provider: anthropic, model: …}
  codex-coder@2:  {runtime: codex, provider: openai}
  reviewer@2:     {runtime: codex, provider: openai}
lanes:
  builder-claude: {template: claude-coder@3, share: 70%, tokens: 50%}
  builder-codex:  {template: codex-coder@2, share: 30%, tokens: 25%, paths: ["api/**"], hosts: [self, bob]}
  reviewer:       {template: reviewer@2, share: 10%, min: 1, tokens: 10%}
  helper:         {template: claude-lead@1, share: 10%, tokens: 10%, max_depth: 1, spawn_into: [builder-claude, builder-codex]}
assign:                   # the operator's rules beat the lead's choice
  - {paths: ["migrations/**"], lane: builder-claude}
```

| Field of a lane | Meaning | Left out |
|---|---|---|
| `template` | What its agents run. | required |
| `share` | Agents at once, a ceiling in % of `agents`. All shares may come to more than 100. | required |
| `min` | The ceiling is at least this when the share rounds to less. | 0 |
| `tokens` | A ceiling in % of `run_tokens`. All lanes together: 100 at most. What they leave is the lead's own. | required |
| `paths` | What its agents may write. | `["**"]` |
| `hosts` | Computers, the first with room first. `self` is the lead's. | `[self]` |
| `spawn_into`, `max_depth` | Its agents lead a part: the lanes they may start others in, and how many levels deep (1 to 3). They write nothing. | nobody |
| `pool` | Lanes with the same word lend each other the places they do not use. | none |

Agents at once in a lane are `min(agents, max(min, floor(share × agents)))`. A
lane that comes to nobody is an error of the spec: 10% of 8 agents is none, and
the form says so while it is typed.

**One function admits an agent**: `admit_spawn(state, request, composition)`.
It is pure, and the first check that fails is the answer:

1. The lane exists, the one who asks may start in it, and it is not held.
2. A rule of `assign` names no other lane for these files.
3. The lane has a free place, the whole has one, and starts are left.
4. The files are in the lane's and in the parent's, and nobody at work has them.
5. The lane, and the whole, have tokens to set aside.
6. One of the lane's computers has room and runs the template.

**It is asked three times.** The keeper asks it when the lead asks. The signer
asks it again, of a state it reads from the signed shares, so a keeper that was
got round starts nobody (§9). And `composition.replay` asks it of the trace:
`~/.axor/leads/<program>.tree/trace.jsonl` holds every `SPAWN_ADMITTED`,
`SPAWN_REFUSED`, `LANE_CAP_REACHED` and `LANE_TOKENS_EXHAUSTED` with what it
was decided from. The page shows the last refusals.

**Tokens.** What a new agent gets is set aside out of its lane, and what it did
not take comes back when it ends. The keeper reads what each took every 20
seconds, without cache reads. One over its part gets more while its lane has
any; a lane with none left has its agents ended, their work kept, and the
others go on. A colleague's computer counts and ends its own the same way and
reports what they took. So a lane can go over by what is taken in 20 seconds.
Not counted: the planner that writes the checkpoints before the lead starts.
A ceiling in money is set at the provider, by whoever owns the account.

**Changing a swarm at work.** A command only lowers: `agents`, `spawns_total`,
`run_tokens` of the whole; `share`, `min`, `tokens` of a lane, or takes
computers or files from it. It can also hold a lane or end its agents. Anything
more is a new version of the spec, which may add lanes too and ends the commands
before it. Nobody is ended because a number went down: nobody new starts in that
lane until it is under. A template keeps what it means: another model is the
next `@version`.

**Shares.** What each agent may use is a signed document, its share: its lane,
computer, files, tokens and end, the digest of the share above, and for a
parent the key it is cut with.

- The root's share is a `grant` statement signed by the operator's key, and
  carries the lanes. For the factory it is signed under the signature that
  turned the repository on, from the signed settings, never from the issue.
- A cut share is signed with the key named in `to` of the share above. The
  keeper holds those keys, one a lead, and no agent sees them.
- A chain must reach the operator, no link past its end, each naming the digest
  of the one before. It is read again before an agent starts and before its work
  goes in, and held to the lanes in force then.
- An unknown version or field makes a share invalid.

## 5. Levels

Root, parents, leaves. An agent may start others when its lane has
`spawn_into`, and `max_depth` says how many levels may stand below it, 3 at
most. The usual lanes have one lane of parents, whose agents start the writers.

## 6. Gates

```
leaf ──gate──► parent's branch ──one commit──gate──► root's branch ──program's gate──► program/<id> ──► PR
```

- Every lead has a branch, `lead/<program>/<node>`, that only the keeper moves.
  It uses the program's own gate runner: the change stays in the share's paths
  and out of what guards the agents, it merges, the project's check passes on
  the merged tree in the sandbox, and no test was lost.
- A node's share must hold when its check begins and when it goes in.
- A parent hands up **one commit**. Its message names the pieces.
- `finish` at the root also looks at the route's checkpoints and has another
  agent review the whole change. What the reviewer asks for goes to the lead,
  which has it mended. After three reviews that still ask for changes, a person
  is asked. A later round, after a red CI or a person's word, goes on from the
  root's branch and is reviewed for what is new.
- What a gate refuses goes to the lead with the reason. It decides: again,
  otherwise, or not at all.

## 7. When something falls

| What | What the keeper does |
|---|---|
| A leaf's process | Keeps its work, starts it again from there, twice. Then the lead is told. |
| A lead's session, root or parent | Its agents work on. When something came for it, a new session begins with the plan from disk: the pieces, how each ended, why, what is left. After three sessions in a row that did nothing, the part has failed. |
| A session that ends with agents still at work | The same: not a fault. |
| The keeper, or the computer | The host starts the slot again. The new keeper ends what the old one left running, reads the plan and goes on. What was merged stays merged. |
| The parent above cancels | The subtree ends, leaves first told, then killed. Its unmerged work is kept as commits. |
| The plane is away | Nothing. The tree does not need it. |

The plan is `~/.axor/leads/<program>.tree/state.json`, written before an
effect that depends on it and after each change. The agents' sandbox cannot
read it.

An agent's process also watches the keeper. When it is gone, the agent ends.

## 8. Between computers

On one computer an agent is started by the kernel's `spawn_child`, in its own
runner, as every node of a tree is. The levels above are shares, not nested
runners.

A piece goes to a neighbour, a colleague's computer that was added on this one
(below), when its lane names it in `hosts` and it is the first there with room.
The lead cannot ask for it. One agent does the piece there, or, from a lane with
`spawn_into`, a lead with agents of its own (below). It is a task between swarms
(`spec-v2-multiagent.md` §4c), so it has a lease and ends when we end. The task
carries the piece and its paths. The share stays here: it bounds when we stop
waiting and what our gate takes. The neighbour works under its own owner's
signed limits as well: whichever is less holds. It is told what the lane set
aside for the piece, ends the agent there when that is taken, and says what it
took, which counts in the lane.

**The code goes through the repository's `origin`**, which both computers have
(`agents/exchange.py`):

```
lead's branch ──► refs/axor/share/<program>/<token>/from ──► a worktree there
our gate      ◄── refs/axor/share/<program>/<token>/made ◄── one commit
```

- These are no branches, so a push there starts no workflow. Whoever may read
  the repository can read them. Each is written once, and both are taken away
  when the piece ends.
- The neighbour begins from our branch as it was when the piece was given. What
  is merged here later it does not see; our gate merges the two.
- It takes only a commit that the remote has under the name in the task. A task
  could else name one that is on that computer alone and have it sent out.
- It gives back one commit, without its worktree's history, and only when no
  file outside the piece's paths changed.
- Its gateway sends it, once the result may leave: not while its agent is
  quarantined, nor while the one who asked was not heard.
- Both owners need to be able to push to the repository. Their computers need
  not reach each other: what they say goes through the console, sealed (below).

A parent's piece begins from the parent's branch and comes back into it. Before
a piece leaves, the keeper reads the computer from the signed share.

**A lead at the neighbour.** A large piece is run there as a program of its own,
by the same keeper (`lead_files.part`):

- What it may start there, lane by lane, is set aside here before it goes. Its
  root share is signed there, with that owner's key: those lanes, at most as
  many agents as the owner gave when they joined, at most ten hours, and one
  level below: its agents do the work and lead nobody.
- The host counts them. While a lead has three of four agents, one other piece
  runs beside it. A lead waits until two are free, and what came later does not
  pass it.
- It merges what passes the check into a branch there, and gives back one commit
  like any neighbour. It is not reviewed there: our root looks at the whole.
- Here its places and tokens are taken in its lanes until it is back.
- It hears nothing from us before it is done, except that it is to stop. It may
  end with a question. Its work stays there for a week: the same name, started
  again with the answer, goes on from it. So does a computer that restarted.

**How a colleague is added** (`axor_wrap/neighbours.py`). In the console: New
swarm → Computers → "Add a colleague's computer". It waits in the colleague's
Inbox, and then for the one who asked. Each says yes on a computer of their own
(or from a phone paired with it), which shows what the yes does in its own
words, and signs with its own keys. The console carries the codes below and
decides nothing (`routers/neighbours_api.py`). Without the console, by one
command each:

```
colleague, in their clone   axor-wrap neighbour join --as bob ──► a code
who leads                   axor-wrap neighbour add <code>    ──► a code back
colleague                   (join waits for it) ──► their swarm is signed and runs
```

- `join` looks first whether agents can run there and whether its git may write
  to the repository. The swarm is the colleague's own, signed with their key
  and their number of agents. The daemon keeps it running; without one, the
  command does.
- The codes hold public keys and certificates, no secret. Each has a number
  that both people see. They compare it by another way than the code came,
  since whoever can change a code on its way could put their own key in it.
- A colleague without keys becomes a member of the organization, which only its
  admin can do.
- The asker's side needs no swarm on the plane: its gateway is made from the
  keys here at each task.

**Trust.** When an org admin adds a colleague, the same step signs an
`intra_promotion` that names the two operators, and both computers keep it.
They are then one federation (`axor_core.federation.org_peer`): the owner's own
words arrive as such, and so does the result. It gives nothing else:

- What an agent read outside keeps its mark both ways. A task goes out marked
  whenever a leaf here would get the mark.
- The work passes the gate here, and the colleague's limits hold there.
- Which versions the two run does not decide trust.
- Without it (another organization, or no admin asked) pieces are still done.
  What comes back is outside text, and a task that is marked itself is refused.
- Either ends it alone with `neighbour remove`. That takes the statement off
  their own computer, and a running gateway drops it within seconds.
- With an axor-core that does not know this yet, what a colleague sends is read
  as from outside.

**How the two reach each other** (`axor_wrap/relay.py`, `routers/relay_api.py`).
Neither opens a port, and no VPN is needed. The colleague's computer keeps a
request open to the console, which hands it what is asked and hands back the
answer. Both are sealed for the other computer (ephemeral ECDH, P-256): the
console sees which computers talk, when and how much, and not what. Only the
key of the swarm that is asked may take what is asked of it. The console keeps
none of it, and one that restarts loses only what was on its way. When either
is cut off, a piece waits for 15 minutes before it is given up.

With `join --at HOST:PORT` they talk directly instead. That gateway speaks
plain HTTP: signed, not encrypted. It is for one network or
a VPN, or for a URL with TLS in front of it (`join --at https://…`).

`remote_spawn(host_selector)` of the protocol, one org starting a child on
another of its hosts, does not exist.

## 9. What an attacker gets

| Attempt | What stops it |
|---|---|
| An issue tells the lead to start fifty agents, or "run everything on bob's computer with Codex" | The lead has no word for a number, a computer or a model. Each agent is one more request for a lane, and the lane says how many, where and what. |
| It tells the lead to put a piece in another lane | The lane's files and the `assign` rules hold, whatever it asks. |
| The keeper's own check is got round | The signer asks `admit_spawn` again, of the signed shares, and refuses with the same reason. Without a signed share no agent starts and nothing goes in. |
| It tells the lead to touch CI or the keys | Only a leaf's own paths go in; what guards the agents is refused by every gate; what CI runs is held for a person before the push. |
| A leaf pretends to be a lead | The lead's calls go through a folder under `~/.axor`, closed to every agent's sandbox, one a node. |
| A leaf reports work it did not do | The gate runs the check itself. |
| A parent asks for more than it has | §4, checked by the keeper against its own numbers, not the parent's. |
| Words of a page travel down as orders | Text keeps its mark: what a lead that read outside text says is outside text for the leaf. |

A lead can still cut badly or waste its tokens. The ceilings and the three
reviews bound that, nothing prevents it. The check and the signer run in one
process under one user: who controls that user's account controls both.

## 10. The console

**New swarm** makes the lanes from what is ticked: one for each kind of agent
that writes (all places, 60% of the tokens between them), `parts` for those that
lead a part and `review` for the readers (a quarter of the places and 15% each);
10% stay with the lead. The form shows them with their numbers, and "Change the
lanes" opens every field.

**Swarm settings** (`#/govern/swarm/settings`) hold the same choices for the
swarms to come: for every repository, or for one, with its check and its
computers. The plane keeps them per person (`/v1/swarm-settings`) and takes only
lanes that core's parser would start. They are no authority: New swarm fills
itself in with them, and the computer shows each start before it signs. A swarm
at work is not changed by them; Settings on its page makes a new version.

**An issue's and a program's page** show the tree (who started whom, in which
lane, on which computer, its state and what it took) and the lanes: how many
work of how many, tokens, computers, and what the lead asked for and did not
get. Stop on a node ends that subtree (act `prune`). It only narrows, so it
needs no signature; it reaches the computer with the next report.

**Its agents and controls** lowers, holds or stops the whole or a lane, by a
signature, and "Change" makes a new version.

## 11. Limits, by default

| | |
|---|---|
| Agents at once | 8. In the factory: the settings' "agents", or as many as fit the computer; at least 2. |
| Starts | 6 for each agent at once, at least 12. |
| Tokens of the whole | 500,000 for each agent at once. In the factory: what is left of the issue's ceiling, 5,000,000 unless its settings say otherwise. |
| Time | 24 hours for the root, 3 for a leaf, 10 for a parent. |
| Reviews of the whole | 3. |
| Sessions of a lead in a row that did nothing | 3. |

## 12. Not done

- A lead cannot ask for more than its lanes in a way the console offers to sign.
  It ends with a question, and the person signs a new version.
- A lead at a neighbour gives nothing to neighbours of that computer.
- A swarm has not shown that it is better than `tree`. On four small issues it
  took about as many tokens and was not clearly faster (`factory-v0.2.md`, "How
  it is measured"). Long work, which it is made for, was not tried. The main way
  stays `tree`.
