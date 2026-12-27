# The factory: labelled issues in, pull requests out (v0.2)

What the factory does today. `factory-v0.1.md` planned another product and was
not built; §9 says what became of its ideas.

Code: axor-wrap `agents/factory.py` (the line), `factory_settings.py`,
`factory_plan.py` (which way), `lead_run.py` (a swarm and who leads it),
`factory_leg.py` (a swarm that is cut at its checkpoints), `program_finish.py` (the last checks and the pull
request). The plane: `routers/factory_api.py`. The page: `Factory.tsx`.

## 1. Where it runs, and who may

It runs in the owner's own `axor-wrap` daemon, with the machine's own `gh` and
the agents' own sign-in. The plane keeps a copy of its board, passes on Stop
and Pause, and starts nothing.

- **One signature turns a repository on**: the checkout, the command that
  checks it, the settings. Under it this machine signs each issue's program by
  itself. Turned off the same way.
- **The label is the go.** Labelling takes triage access on GitHub. The
  settings may name the people whose label counts.
- **Words count from people who may write to the repository.** GitHub is asked
  for that right itself. All else on GitHub is data, quoted to the agents.
- **Approving a plan, and trying again after a stop**, is a signature on this
  computer (or the paired phone), or `@axor go` on the issue.
- **Merging is a person's.**

## 2. An issue's way

| Stage | What happens |
|---|---|
| `deciding` | An agent reads the issue and the code, changes nothing, and chooses the way (§3). For a swarm set to `cut`, an agent cuts the next stretch. |
| `plan` | Only where the settings ask for it: it waits for a go. |
| `working` | Agents work, each change checked in the sandbox. When all is in, every check runs again and the pull request opens. |
| `asks` | An agent asked something, or the change touches what CI runs or what guards the agents: it is shown, and `@axor allow` lets exactly that through. |
| `stuck` | Out of rounds, attempts or tokens, or stopped. |
| `pr` | A red CI, a review that asks for changes, a line comment or `@axor …` starts another round on the same branch. |

Once a minute each issue is looked at; every 20 seconds while agents work.

## 3. The ways

| Way | Label | Who works |
|---|---|---|
| `single` | `axor:single` | One agent, no reviewer. |
| `tree` | `axor:tree` | One agent plans, builds, reviews and mends. Where it did not get to its review, another agent reviews. |
| `swarm` | `axor:swarm` | One agent leads: it cuts the work, starts others, here or on a colleague's computer, and answers them (`lead-tree-v0.1.md`). Another reviews the whole. |

`axor:ready`, or the repository's own label, leaves it to the planner, within
the ways the settings allow.

**Which to take.** `tree` for most work. `swarm` when there is much of it: many
separate places, or parts whose shape shows only on the way. On the small issues
of the comparison (§8) it was not clearly faster than `tree`.

**The swarm as it was.** With the setting `swarm: cut` nobody leads: an agent
cuts the work anew at each checkpoint, and others do the pieces side by side, on
this computer only. It stays until both were compared on large tasks.

**`lead`.** axor-wrap 0.5.104 and 0.5.105 had the led swarm as a fourth way of
that name. Settings that say it are read as `swarm`, the label `axor:lead` still
starts one, and the page shows both as Swarm.

## 4. Settings

Signed whole. A field or a way that a version does not know is refused by name.

| Group | Fields |
|---|---|
| Start | `label`, `who`, `mode`, `ways`, `approve` (never, big, always), `base` |
| Swarm | `swarm` (led, cut). An older axor-wrap refuses the field, so the page sends it only for `cut`. |
| Agents | `agent`, `reviewer`, `planner` (runtime and model), `agents` at once, `notes` |
| Checks | `checkpoints` (ask, look, off), `ci`, `comments`, `draft` |
| Limits | `at_once` issues, `rounds`, `tokens_issue`, `tokens_day`, `hours` |

The check of the repository may be left empty: an agent finds it once.

## 5. What holds whatever an agent does

- Agents work in worktrees, in their CLI's sandbox, under axor's rules.
- The program gate runs the check on the merged tree. No test may be lost.
- What an agent says is done is a claim. Only the check moves the branch.
- A change of CI or of the agents' guard is not pushed before a person allows
  exactly that content. A lead's branch that goes to a neighbour is pushed
  beside the branches, where no workflow starts (`lead-tree-v0.1.md` §8).
- Stop and the token ceiling need no GitHub: what runs ends first.

## 6. Checkpoints

A route of one to three checkpoints is fixed before the work. Each says what
must be true of the code there. Code checks that, and a copy of the agent's
session is asked what it believes (`agents/checkpoints.py`). A swarm meets at
each and the next stretch is cut from what is there.

## 7. The page

What waits for you, what is in work, open pull requests, what is finished. An
issue's page has its events, checkpoints, and a lead's tree. It is a copy sent
by the computer: with the computer off it says so and changes nothing.

## 8. How it is measured

### What is kept

For each issue the factory keeps, for the last 200 finished
(`~/.axor/factory.json`, and the page):

| Field | Meaning |
|---|---|
| `way`, `chosen` | The way, and whether you or the planner chose it. |
| `result` | merged, closed, dropped. |
| `tokens`, `tokens_pr` | Without cache reads: in all, and up to the pull request. |
| `worked`, `to_pr` | Seconds agents worked: in all, and up to the pull request. Waiting for a person and the computer's sleep are left out. |
| `agents` | Agents that were given work. Reviewers and planners are not counted; their tokens are. |
| `rounds`, `back` | Rounds; times work came back from a check, a review or CI. |
| `asked` | Times a person was needed. |
| `fixes` | Rounds after the pull request was there. |
| `theirs` | It ended with commits that are not axor's. Updating the branch on GitHub counts too. |

What is not kept: mistakes found after the merge.

This does not say which way is better. Each way gets the issues somebody chose
it for, and the planner gives the hard ones to several agents.

### The comparison

It was made when the led swarm was a way of its own. In the table and below,
`lead` is what `swarm` is today, and `swarm` what `swarm: cut` is.

`axor-wrap/scripts/compare_ways.py` gives the same issues to each way through
the whole factory: signatures, sandboxes, gates, last checks, pull request.
Only GitHub is played. Tests that no agent saw judge the result.

Run on 2026-12-26: one small Python repository, Claude Code with Sonnet for
every agent, up to 4 agents at once. Tokens are without cache reads, in
thousands; seconds are of work, up to the pull request, counted in steps of about 20. Each number is one run.

| Issue | | `tree` | `swarm` | `lead` |
|---|---|---|---|---|
| small: one function | tokens | 119 | 90 | 77 |
| | seconds | 120 | 100 | 120 |
| parts: three features that meet in one command line | tokens | 117, 118 | 185, 185 | 109, 102 |
| | seconds | 160, 160 | 170, 250 | 180, 180 |
| spread: one change through all modules | tokens | 108, 114 | 108, 162 | 128, 153 |
| | seconds | 140, 160 | 180, 190 | 200, 220 |
| wide: six modules that need none of the others | tokens | 152, 135, 170, 149 | 218, 190 | 151, 160 |
| | seconds | 180, 180, 200, 240 | 240, 180 | 180, 160 |

- **What came out was equally good.** Every pull request passed every hidden
  test. These issues are too easy to tell the ways apart by quality.
- **`swarm` was no faster, and took more.** On `parts` and `wide` it took 1.3
  to 1.6 times the tokens of `tree`. Each agent reads the code anew, and
  cutting, checking and reviewing eat the time won side by side.
- **`lead` took about what `tree` did**: less on `small`, a quarter more on
  `spread`. It was not clearly faster anywhere, `wide` included.
- **A reviewer who did not write the code found something twice**, both times
  in a swarm: the work went back once, and passed.

Two runs are not in the table. They showed faults, both mended since:

- A swarm's second stretch waited up to 16 minutes for agents that this
  computer had ended itself.
- A `tree` ended before its own review and opened its pull request without a
  word. It took 65 thousand tokens, so it looked like the best run of all.

What this does not say: anything of large repositories, long issues, other
models, Codex, several computers, or a lead with parents. Nothing here took
longer than 4 minutes, and several agents are meant for work that does. One or
two runs are few: one way on one issue differed by up to half between runs.

## 9. What became of the plan of v0.1

| It planned | Today |
|---|---|
| Stages in `.axor/factory.yaml`, moved on by the plane | Ways and checkpoints; the owner's computer leads. |
| A container for each attempt, outgoing traffic filtered | The CLI's own sandbox in a worktree; its commands reach GitHub and nothing else. No container. |
| `axor-wrap box run`, `axor-wrap gate run` for other orchestrators | Not built. |
| Runners of a team that share the queue | Not built: one computer leads a repository. |
| A judge with acceptance criteria | A reviewer of the whole change; questions at checkpoints. |
| Moving to another agent before a plan's limit | New work waits. While Codex has no room, Claude Code reviews in its place. |
| Acceptance signed on the phone, auto-merge | A person merges on GitHub. |
| Watching for work that goes in circles, a digest, on and off by schedule | Rounds, attempts and tokens end it; an hour of silence calls a person; `hours` limits when work begins. |
| Handoffs from production into the factory | Handoffs exist and are worked on in a session, not here. |
| Jira, Linear | Not planned there either. |
