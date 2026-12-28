# A swarm and who leads it: root, parents, leaves (v0.1)

How the factory's way `swarm` works, and a swarm started without the factory.
One agent leads the whole task while it is worked on: it starts agents, sends
them what they need to know, stops them and takes in what they made. A part that
is itself too large goes to a parent, an agent that leads agents of its own.

For large swarms the rule of `spec-v2-multiagent.md` §4f stands: controllers,
not lead agents.

Code: axor-wrap, `agents/share.py` (what each may), `agents/lead_run.py` (the
keeper), `agents/lead_files.py` (its files), `agents/context_mcp.py` (the lead's tools), `agents/factory.py` (the
mode). Console: the tree on an issue's page.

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
          ├── signer             checks what a lead asks, signs a share or refuses
          └── gates              one per lead: what passes goes into its branch
```

**The keeper is code.** It holds the keys, starts and ends processes, counts
tokens, starts again what fell over, runs the gates and writes the plan down.
**A lead is an agent.** It proposes. It has no key, no write access to the
code, no command that merges, and no way to start an agent but to ask the
keeper.

The whole tree runs inside one slot of one ordinary signed program with one
workstream (`template: lead@1`). So everything above it stays what it was: the
program's signature, the slot's lease, Stop, the program's gate, the last
checks, the pull request, a red CI that comes back as another round.

## 3. What a lead can do

Tools of the lead's `axor_context` server. `collect` and `finish` wait, the others answer at once.

| Tool | What it asks |
|---|---|
| `start_agent(name, does, paths, …)` | An agent for a piece. `leads: true`: a parent. `where`: a neighbour. `agents`, `starts`, `tokens`, `minutes`, `neighbours`: its share; left out, the keeper gives a fair part, and all the neighbours. `runs`: Claude Code or Codex, where the owner ticked both; left out, the one that leads. The name of a piece that ended goes on from what that one left. |
| `send_context(name, text)` | Something a running agent should know. It hears it with its next tool call. It also answers the agent's question. |
| `stop_agent(name, why)` | The agent ends, with all it started. What it did is kept. |
| `collect()` | Waits until something came: a result, a question, a word from above. Up to nine minutes, then "nothing came yet". |
| `finish(summary, outputs)` | The part is done. The keeper checks it (§6) and says what is missing, or ends the session. With `question` instead: it cannot go on without an answer from above, the root's from the person. |

Each answer carries the state of the tree and what is left of the share.
What agents, and the tree, say to a lead is marked as outside text.

A leaf has none of these, and its CLI's own tools for starting agents are off.
It has `ask_lead` and `need_help` (§6.1 of the fleet document); here they reach
the live lead, which answers with `send_context`.

## 4. Shares

What a node may use is a signed document, its **share**.

| Field | Meaning |
|---|---|
| `paths` | Files that may change below it. |
| `agents` | Agents at once, the lead itself counted. |
| `starts` | Starts altogether. |
| `tokens` | Tokens altogether, without cache reads. 0: the share above has no ceiling either. |
| `levels` | Levels that may stand below on this computer: root 2, parent 1, leaf 0. This is the right to pass on; without it nothing is passed on. |
| `neighbours` | The other computers a piece may be given to, by name. Of a piece that goes to one, that one. |
| `not_after` | When it ends. |
| `to` | The public key that may sign shares cut from this one. Empty for a leaf. |
| `of` | Digest of the share it is cut from. |
| `program`, `node`, `v`, `issued_at` | What it is for. |

**The root's share** is a `grant` statement signed by the operator's key when
the factory starts the issue, under the signature that turned the repository
on. Its numbers come from the signed settings, never from the issue. The kernel
already lets an operator, and nobody else, sign a `grant`; no released version
reads one, so an older machine ignores it.

**A cut share** is signed with the key named in `to` of the share above. The
keeper makes those keys, one a lead, and no agent sees them.

A cut is refused, with the reason told to the lead, unless all of this holds
(what the keeper checks; whoever reads a chain of shares checks 1 to 3, 8 and
9 again, and that no number is larger than above):

1. The share above holds: its chain of signatures reaches the operator, no
   link is past its end, and each names the digest of the one before.
2. `levels` is lower than above, and above is at least 1.
3. Every path is inside the paths above. What code cannot prove inside counts as outside.
4. No path could name a file of a sibling that still runs.
5. The shares of all who run, and the lead itself, are together at most `agents`.
6. What was started before, this one and what it may start are at most `starts`.
7. What the lead took, what its ended children took and the shares of the
   running ones leave at least `tokens`.
8. It ends no later than the share above.
9. Its neighbours are some of those above.

**What is left comes back.** When a child ends, only what it really took stays
taken. The rest is the parent's again.

**A share holds while it is used**, not only when it is cut. The keeper reads
what each agent took every 20 seconds. A subtree over its tokens or its time is
stopped, its work kept, and the lead above is told.

An unknown version or an unknown field makes a share invalid. A machine that
does not know shares never gets one: the mode's settings are refused there by
name ("ways are some of single, tree, swarm").

## 5. Levels

Three: root, parents, leaves. `levels` in the root's share is 2 and only
shrinks, so depth is bounded by the signature. A leaf cannot start anything.
Where a parent gives a piece to a lead at a neighbour, a fourth level works
there. That one is bounded by its owner's signature (§8).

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

A piece with `where` goes to a neighbour: a colleague's computer that was added
on this one (below). One agent does it there, or, with `leads: true`, a lead
with agents of its own (below). It is a task between swarms
(`spec-v2-multiagent.md` §4c), so it has a lease and ends when we end. The task
carries the piece and its paths. The share stays here: it bounds when we stop
waiting and what our gate takes. The neighbour works under its own owner's
signed limits. Its tokens are its owner's and are not counted here.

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

The root may give a piece away, and a parent may, when its share names the
neighbour. A parent's piece begins from the parent's branch and comes back into
it. Before a piece leaves, the keeper reads the name from the signed share.

**A lead at the neighbour.** With `where` and `leads` a large piece is run there
as a program of its own, by the same keeper (`lead_files.part`):

- Its root share is signed there, with that owner's key. It has the piece's
  files, at most as many agents as the owner gave when they joined, at most ten
  hours, and one level below: its agents do the work and lead nobody. What we
  ask for can only make it less.
- The host counts them. While a lead has three of four agents, one other piece
  runs beside it. A lead waits until two are free, and what came later does not
  pass it.
- It merges what passes the check into a branch there, and gives back one commit
  like any neighbour. It is not reviewed there: our root looks at the whole.
- Here it takes one agent's place and one start. Its tokens are its owner's.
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
| An issue tells the lead to start fifty agents | `agents` and `starts` are signed from the settings. The fifty-first refusal reads like the first. |
| It tells the lead to touch CI or the keys | Only a leaf's own paths go in; what guards the agents is refused by every gate; what CI runs is held for a person before the push. |
| A leaf pretends to be a lead | The lead's calls go through a folder under `~/.axor`, closed to every agent's sandbox, one a node. |
| A leaf reports work it did not do | The gate runs the check itself. |
| A parent asks for more than it has | §4, checked by the keeper against its own numbers, not the parent's. |
| Words of a page travel down as orders | Text keeps its mark: what a lead that read outside text says is outside text for the leaf. |

A lead can still cut badly or waste its share. The ceiling of tokens and the
three reviews bound that, nothing prevents it.

## 10. The console

An issue's page shows the tree: who started whom, what each does, its state,
its share and what it took. Stop on a node ends that subtree (act `prune`). It
only narrows, so it needs no signature; it reaches the computer with the next
report. An older axor-wrap reports no tree, so there is nothing to press.

## 11. Limits, by default

| | |
|---|---|
| `agents` of the root | The settings' "agents", or as many as fit the computer; at least 2. |
| `starts` of the root | 6 for each agent at once, at least 12. |
| `tokens` of the root | What is left of the issue's ceiling. |
| Time | 24 hours for the root, 3 for a leaf, 10 for a parent. |
| Reviews of the whole | 3. |
| Sessions of a lead in a row that did nothing | 3. |

## 12. Not done

- A lead cannot raise its own share. It ends with a question to the person.
- A lead at a neighbour gives nothing to neighbours of that computer.
- A swarm has not shown that it is better than `tree`. On four small issues it
  took about as many tokens and was not clearly faster (`factory-v0.2.md`, "How
  it is measured"). Long work, which it is made for, was not tried. The main way
  stays `tree`.
