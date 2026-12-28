# Your own tools with axor: Orca, bb, T3 Code, Paseo, Vibe Kanban, Symphony, Gas Town, Claude Squad, Gnomish, Legion (v0.1)

A person who already works with another orchestrator, swarm or factory keeps it
and adds axor where they want it:

- **Their tool hands work to axor.** From Orca, bb, T3 Code, Paseo, Vibe Kanban,
  Symphony, Gas Town, Claude Squad or a Gnomish stage, a task
  goes to axor's factory on this computer (`single`, `tree` or `swarm`), and a
  checked commit comes back, with questions and Stop on the way.
- **Axor hands work to their tool.** A lead's piece, or a whole issue, is done by
  Gnomish or Legion. Axor's gate takes or refuses what comes back.
- **Axor's guard holds inside their tool**, at the level that tool allows, and
  the console says which level that is.

Status: a specification to build whole. Order in §13 is by dependency only; §14
lists the tests that accept it.

Code, new: axor-wrap `axor_wrap/work/` (the entry), `axor_wrap/tools/` (each
tool: detect, connect, check, engine), `axor_wrap/agents/journal.py` (one
journal of outside text per repository). Changed: `agents/factory.py`,
`agents/factory_settings.py`, `agents/lead_run.py`, `agents/context_mcp.py`,
`agents/sidecar.py`, `agents/install.py`, `remote/registry.py`, `daemon.py`,
`cli.py`. The plane: `routers/tools_api.py`, `routers/machines_api.py`,
`routers/factory_api.py`, `routers/plane.py`. The pages: `tabs/Tools.tsx`,
`Factory.tsx`, `FactorySettings.tsx`, `Sessions.tsx`.

What each tool is, as read in its code (Orca 1.4.214 at `10f03d37`, bb at
`12ebafd`, T3 Code 0.1.17 at `a9964d7d`, Paseo 0.23.0 at `cd5885b9`, Vibe Kanban
0.1.48 at `09576b3e`, Symphony 0.0.3 at `be10a1b`, Gas Town 1.2.1 at `c781c120`,
Claude Squad 1.0.20 at `070eb938`, gnomish-factory 0.2.0, legion 0.0.1 at
`0a195b7`):

| | Starts | Agents' sign-in | Hooks of the person's CLI | Licence |
|---|---|---|---|---|
| Orca | `claude`, `codex`, … from PATH, in its terminals; worktrees in `~/orca/workspaces` | the CLI's own | run: Orca adds its own beside them | MIT |
| bb | Claude Code through the Agent SDK with `settingSources: user, project, local`; `codex app-server`; ACP agents; worktrees in `~/.bb/plugins/environment-git-worktree/host-data/worktrees` | the CLI's own | run | MIT |
| T3 Code | Claude Code through the Agent SDK (`settingSources` left to the SDK: user, project, local); `codex app-server`; ACP agents; all by the bare name on the login shell's PATH; worktrees in `~/.t3/worktrees` | the CLI's own | run | MIT |
| Paseo | Claude Code through the Agent SDK (`settingSources: user, project, local`); `codex app-server` one an agent; ACP agents; worktrees in `~/.paseo/worktrees` | the CLI's own | run | Apache-2.0 |
| Vibe Kanban | `npx` copies of Claude Code (`-p`, stream-json) and `codex app-server`, unless a profile's `base_command_override` names another; worktrees of its own per workspace | the CLI's own | run | Apache-2.0 |
| Symphony | the line `codex.command` of its WORKFLOW.md (`codex app-server`) through `bash -lc`, one agent an issue of a tracker; a workspace folder per issue | Codex's own | run | Apache-2.0 |
| Gas Town | `claude`, `codex` from PATH in tmux; polecats in worktrees of each rig's own clone | the CLI's own, per account | run | MIT |
| Claude Squad | the program of its `config.json` (`claude`, `codex`, …) in tmux; worktrees in `~/.claude-squad/worktrees` | the CLI's own | run | AGPL-3.0 |
| Gnomish | `claude -p` in a container per round, `--setting-sources=user` on an empty config, image with `allowManagedHooksOnly` | `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token`, or a key | off; managed hooks only | Apache-2.0 |
| Legion | `pi`, `codex`, `claude-code` as Harbor trials in containers or on HF Jobs | API keys only; sign-in is blanked on purpose | none | none found |

---

## 1. Decisions

| Question | Decision | Why |
|---|---|---|
| Which way for which tool | Orca, bb, T3 Code, Paseo, Vibe Kanban, Symphony, Gas Town and Claude Squad hand work to axor. Gnomish both ways. Legion only takes work from axor. | Orca, bb and T3 Code start the same CLIs axor starts; as engines under axor they would add a second orchestrator round one agent. Gnomish's `program` executor lets a stage call out; Legion has no such door without a change in its code. The five after T3 Code start the same CLIs too, or (Symphony) take work only from a tracker, or (Gas Town) deliver only through their own merge queue. |
| One entry or one per tool | One: `axor-wrap work`, a CLI, an MCP server and an ACP agent over one local API. Each tool's adapter is a thin caller of it. | Every tool calls a command, an MCP server or an ACP agent. Nothing per tool lives below the entry. |
| Where work from outside goes | Into the factory of that repository, as an item beside its issues. | Limits, ways, checkpoints, the board, Stop, the gates and the token ceilings are there and signed. A second path would need all of them again. |
| Who may start a swarm from outside | The repository's factory settings say which tools may submit and which ways they may ask for. A `swarm` from outside waits for a person's go unless the settings say otherwise. | The caller is an agent that may have read a page telling it to start one. |
| What a submitted text is | Outside text, until a person gives the go on it. | The same: an agent wrote it. |
| Where a tool's work under axor is judged | By axor's gate, exactly as a leaf's. | What the engine says it did is a claim. |
| A tool without per-call hooks | Allowed, at the level `result` (§7). Said on every page that shows its work. | The gate still holds; the person must know nothing more does. |
| Legion's API keys | Legion runs on keys the person gives it, never on keys from axor. The console says the work is paid by API, not by subscription. | axor's agents run on sign-in (memory: agents on sign-in). Legion refuses sign-in by design; axor neither fixes nor hides that. |
| Legion without a licence | axor ships no code of Legion and calls only its CLI. | No licence means no right to copy. |
| Shared sidecar for every worktree | No. One journal of outside text per repository, written by each worktree's own sidecar. | Each worktree's write rights stay apart; only the marks are shared. |
| Versions of the tools | Each adapter names the versions it was tested with. Another version runs after `axor-wrap tools check` passed on it on this computer. | These tools change weekly; a quiet change of theirs must not switch the guard off. |

## 2. Who is who

```
their tool ──► axor-wrap work (CLI · MCP · ACP) ──► work API (daemon, ~/.axor/work.sock)
                                                        │
                                                        ▼
                                   factory of the repository: an item, way, agents, gates
                                                        │
                       leaf ◄── keeper ──► engine leaf (Gnomish, Legion, a command)
                                                        │
                                                        ▼
                                    the result: a branch here, or a pull request
```

- **Work API**: the daemon's, on this computer only. It knows nothing of tools.
- **Adapters** (`axor_wrap/tools/<tool>.py`): detect the tool and its version,
  connect it, check it, and where it is an engine, run a piece through it.
- **Engine leaf**: a leaf whose work is done by another tool's process. The
  keeper gives it a worktree, a share and a lease, as any leaf.

## 3. The work API

### 3.1 Transport

- A Unix socket `~/.axor/work.sock`, mode 0600, in a 0700 folder; on Windows a
  named pipe `\\.\pipe\axor-work-<user>` with the same owner check. Only the
  person's own processes reach it. No TCP port.
- Each request carries the caller's tool (`orca`, `bb`, `gnomish`, `cli`, `mcp`,
  or a name from the settings).
- **Which agent is calling** is found by the daemon, not said by the caller: the
  peer's process id (`SO_PEERCRED` on Linux, `LOCAL_PEERPID` on macOS,
  `GetNamedPipeClientProcessId` on Windows), then its parents. The hook's
  `SessionStart` records the agent CLI's process id with the sidecar (new:
  `register` takes `pid`). A caller with a registered agent among its parents is
  that agent's session: `by_session` on the item, and whether that session read
  outside text, asked of its sidecar. An agent cannot hide this by changing its
  environment.
- JSON lines; one request, one answer. Errors: `{"ok": false, "error": {"code",
  "message"}}`. Codes: `no_repo`, `not_allowed`, `over_limit`, `bad_request`,
  `not_found`, `gone`, `busy`, `off` (the daemon is not running).

### 3.2 Calls

| Call | Body | Answer |
|---|---|---|
| `submit` | `checkout` (a path), `text`, `way` (`auto`, `single`, `tree`, `swarm`, `engine:<name>`), `base` (empty: the settings' base), `paths` (globs, empty: all), `deliver` (`branch` or `pr`), `title`, `from` | `{id, state}` |
| `status` | `id` | the item (§3.3) |
| `wait` | `id`, `until` (`asks`, `done`, `any`), `timeout_s` ≤ 540 | the item, or `{state, waited: true}` |
| `answer` | `id`, `ask`, `text` | the item |
| `go` | `id` | the item; only from a person (§4) |
| `cancel` | `id`, `why` | the item |
| `result` | `id` | `{state, branch, head, base, pr, summary, checks, tokens, level}` |
| `list` | `checkout` (empty: all), `limit` ≤ 200 | items, newest first |

`wait` stops after nine minutes, as the lead's `collect`: a caller that needs
longer calls it again.

### 3.3 The item

```json
{"id": "w-7f3a2c", "repo": "acme/shop", "checkout": "/home/ada/shop",
 "from": "orca", "by_session": "claude-code:2240…", "title": "…",
 "way": "swarm", "state": "asks", "outside": true,
 "asks": [{"id": "a1", "kind": "go|question|allow", "text": "…", "by": "lead"}],
 "branch": "axor/work/w-7f3a2c", "head": "9c1…", "pr": null,
 "tokens": 81234, "started": "…", "updated": "…", "level": "per_call"}
```

States: `waiting` (for a go), `deciding`, `plan`, `working`, `asks`, `stuck`,
`done`, `cancelled`. They are the factory's (factory-v0.2 §2) with `waiting`
added and `pr` replaced by `done` for `deliver: branch`.

### 3.4 Where it lives

- Items in `~/.axor/work/<id>.json`, written before each effect and after each
  change, readable by the person only. The agents' sandboxes cannot read the
  folder (it is under `~/.axor`).
- The factory's own state keeps the item as its issue does
  (`~/.axor/factory.json`), with `source: "work"` and the item's id in place of
  an issue number. Everything the factory keeps per issue (factory-v0.2 §8) it
  keeps per item.
- The last 500 finished items are kept; older ones are removed with their
  branches only when `deliver: branch` and the branch was merged or deleted.

### 3.5 What changes in the factory

- `factory.py` reads its items from two sources behind one interface:
  `GitHubSource` (today's code, moved) and `WorkSource`. The interface: `new()`
  (items to start), `said(item)` (words that came: comments, answers),
  `tell(item, text)` (a comment, or an ask on the item), `deliver(item, head)`
  (a pull request, or a branch), `gone(item)` (closed, unlabelled, cancelled).
- `WorkSource.deliver` with `deliver: branch` makes `axor/work/<id>` in the
  checkout point at the program's head after the last checks passed, and
  changes nothing else in the checkout. With `deliver: pr` it does what an
  issue's delivery does, with the item's title and text quoted as outside text.
- A red CI or a review on that pull request starts another round, as for an
  issue. With `deliver: branch` there is no further round: the caller submits
  again.
- Questions an agent asks at a checkpoint, and `allow` asks (a change to what
  CI runs or what guards the agents), become `asks` on the item. They are also
  sent to the person's phone and Inbox, as an issue's are. An answer from the
  caller and one from the person are both taken; only the person's may be an
  `allow` or a `go`.

## 4. Who may submit, and the go

New group in the factory settings, signed with the rest (`factory_settings.py`):

| Field | Default | Meaning |
|---|---|---|
| `outside.from` | `[]` | Tools whose submissions are taken: `orca`, `bb`, `t3code`, `gnomish`, `cli`, `mcp`, `acp`. Empty: none. |
| `outside.ways` | `["single", "tree"]` | Ways they may ask for. `auto` is taken when every way it may choose is here. |
| `outside.go` | `{"single": "never", "tree": "never", "swarm": "always", "engine": "always"}` | When a person's go is needed before work begins: `never`, `big` (the planner judged it large), `always`. |
| `outside.at_once` | 2 | Items from outside worked on at once; counted inside the factory's `at_once`. |
| `outside.tokens_item` | 0 | A ceiling per item; 0: the factory's `tokens_issue`. |
| `outside.deliver` | `["branch"]` | Which deliveries they may ask for. |

- A repository whose factory is off takes nothing: `submit` answers
  `not_allowed` with the words to turn it on.
- Everything else of the factory holds: `tokens_day`, `hours`, `rounds`,
  `approve`, the reviewer, the gates.
- **The go** is a person's: in the console (Factory → the item), on the paired
  phone, or with `axor-wrap work go <id>` typed in a terminal that is not an
  agent's. `go` through the API is refused when the request comes from a
  session of an agent (§3.1), or from a caller whose parents the daemon cannot
  read. A go makes the item's text the
  person's words.
- Without a go the item waits in `waiting`, holds nothing, and is removed after
  seven days with a word to the caller's next `status`.
- An item from outside never gets a way that is not in `outside.ways`, whatever
  the planner thinks: the planner is told the ways it may choose.

## 5. The entry for each kind of caller

### 5.1 CLI

```
axor-wrap work submit [--checkout .] (--text T | --text-file F) [--way W] [--base B]
                      [--paths GLOB]… [--deliver branch|pr] [--title T] [--json]
axor-wrap work status|wait|result|cancel <id> [--json] [--until asks|done|any] [--timeout S]
axor-wrap work answer <id> <ask> (--text T | --text-file F)
axor-wrap work go <id>
axor-wrap work list [--checkout .] [--json]
axor-wrap work mcp            # the MCP server, stdio
axor-wrap work acp            # the ACP agent, stdio
axor-wrap work gnomish        # the Gnomish program executor (§6.3)
```

Exit codes: 0 ok; 2 a bad request; 3 not allowed; 4 not found; 5 the daemon is
not running; for `wait`, 6 the time ran out; for `result`, 7 the item ended
without a result (stuck or cancelled), its reason on stderr.

### 5.2 MCP

`axor-wrap work mcp` serves tools `axor_submit`, `axor_status`, `axor_wait`,
`axor_answer`, `axor_cancel`, `axor_result`, `axor_list`, each the call of §3.2
with the caller `mcp`. No `go`. Each answer carries `provenance{untrusted,
sources}` as `axor_context` does: what agents wrote in a summary is outside text
for the caller.

`axor-wrap agents install <runtime> --work` adds it to the CLI's MCP servers
(`~/.claude.json` / `.mcp.json`, `.codex/config.toml`, `.qwen/settings.json`)
next to `axor_pair`.

### 5.3 ACP

`axor-wrap work acp` is an ACP agent on stdio (protocol of agentclientprotocol
as bb's `provider-acp` speaks it). It is how a tool that offers ACP agents gets
"axor" as one of its agents.

| ACP | axor |
|---|---|
| `initialize` | Capabilities: text prompts; no images; `loadSession`. Agent name "axor". |
| `session/new` with `cwd` | Remembers the checkout. Modes: `single`, `tree`, `swarm` (the ones the settings allow). |
| `session/prompt` | `submit` with the prompt, then `wait` in a loop. Each change of state is a `session/update` with an agent message; asks are `session/request_permission` (go, allow) or an agent message that ends the turn (a question: the next prompt is the answer). The turn ends with the summary, the branch and the head. |
| `session/cancel` | `cancel`. |
| `session/load` | The item by id, from where it is. |

A permission answer through ACP is the caller's, not the person's: a `go` asked
there is shown, and taken only from the console, the phone or `work go` (§4).
The message says so and says where.

## 6. Adapters: their tool hands work to axor

### 6.1 Orca

`axor-wrap tools connect orca` does, and `axor-wrap tools disconnect orca`
undoes:

1. Installs the plugin `axor` from `axor_wrap/tools/orca/plugin/` with
   `orca plugin install <dir>` (exit 3, `approval_required`: prints the
   fingerprint and the command with `--approve`; the person runs it).
2. The plugin's manifest `orca-plugin.json`, level `trusted-worker`:
   - `mcpServers: [{"name": "axor_work", "command": "axor-wrap", "args": ["work", "mcp"]}]`;
   - palette commands "Give to axor: tree", "Give to axor: swarm": they submit
     the selected task or the current chat's last request with `from: orca`, the
     current worktree's repository as checkout;
   - a sidebar panel: the items of this repository (`work list --json`), their
     state, asks, a button to the console's page of each; refreshed every 10 s
     while shown;
   - hook `agent.launch.before` (`onError: deny`): when the command is `claude`,
     `codex` or `qwen`, it puts `~/.axor/bin/` before it, so the shim runs
     (§8.1). It sets `AXOR_LAUNCHER=orca`.
   - event `workspace.created`: tells the daemon the path and the repository
     (`tools.register_worktree`), so the journal (§9) knows it before the first
     call.
3. Installs the guard: `agents install claude-code --user --shim`, and the same
   for `codex`, as the person confirms each.
4. Runs `tools check orca` (§10).

Orca's coordinator agents get `axor_work`; its skill text tells them nothing
about axor. A person asks for it ("give this to an axor swarm"), or uses the
palette.

### 6.2 bb

`axor-wrap tools connect bb`:

1. Adds the ACP agent:
   `bb plugin config provider-acp set customAgents '[{"id": "axor", "displayName": "axor", "command": "axor-wrap", "args": ["work", "acp"]}]'`,
   merged with the agents already there (read with `... get customAgents`).
   bb lists it as `acp-axor` beside Claude Code and Codex.
2. Installs the plugin `@axor/bb` from `axor_wrap/tools/bb/plugin/`
   (`bb plugin install <dir>`):
   - `bb.agents.registerTool` for `axor_submit`, `axor_status`, `axor_wait`,
     `axor_answer`, `axor_cancel`, `axor_result` (the calls of §3.2 with
     `from: bb`), so any agent in bb can hand work over;
   - `bb.cli.register` `bb axor list|status|result`;
   - events `thread.created` with a managed worktree: tells the daemon the path
     (§9).
3. Installs the guard as for Orca. bb finds `claude` and `codex` on the PATH of
   the person's login shell, where `~/.axor/bin` is first, so the shim runs. If
   `BB_CLAUDE_CODE_EXECUTABLE` or `BB_CODEX_BRIDGE_APP_SERVER_COMMAND` is set in
   bb's environment and points elsewhere, `tools check bb` says so by name.
4. Runs `tools check bb`.

### 6.3 Gnomish: a stage that asks axor

`axor-wrap work gnomish` is a Gnomish `program` executor (its ADR 0020 and
`executor-contract` schemas):

```yaml
# .gnomish/config.yaml of the repository
executors:
  axor:
    type: program
    program: ["axor-wrap", "work", "gnomish"]
    settings: {way: tree}          # or swarm, auto
# .gnomish/stages/implement/stage.yaml
executor: {type: program, name: axor}
```

- `describe`: its roles (`transform`), settings (`way`, `deliver` = `into`), version.
- A `transform` request on stdin: `submit` with `checkout` = the request's
  `workspace`, `text` = the stage's instructions and inputs, `from: gnomish`,
  `deliver: into` (below). It answers `{"status": "pending"}` with
  `GNOMISH_PENDING_KEY` = the item's id.
- `poll`: the item's state. `done` → `{"status": "completed", "answer":
  <summary>, "usage": {"tokens": n}}`. `stuck` → `{"status": "failed",
  "failureClass": "quality", "answer": <why>}`; out of tokens →
  `failureClass: "limit"`; the daemon not reachable or the repository not allowed
  → `failureClass: "infrastructure"`.
- Asks of the item go to the person through axor (phone, Inbox, console). The
  stage stays `pending` while they wait.
- `deliver: into` exists for this executor only: after the last checks, the
  `workspace`'s branch is moved to the program's head when the workspace is
  clean and its head is still the base it was given; otherwise the item is
  `stuck` with "the stage's working copy changed under it".
- The executor needs the daemon on the same computer. Run in Gnomish's
  container, it finds no socket and answers `infrastructure` with "axor needs
  the host binding for this stage" (`factory.bindings`).

Its gates run in Gnomish after the stage, as for any stage. axor's own gates
have run before.

### 6.4 T3 Code

T3 Code has no plugins and no worktree event. What it reads is its settings
file, `<home>/userdata/settings.json` (`~/.t3` unless `T3CODE_HOME`); the
running server reads it again as soon as it changes. `axor-wrap tools connect
t3code` does, and `disconnect` undoes, each step asked:

1. Adds axor as a provider, a local ACP command (in T3 Code: Settings →
   Providers → Add provider → Local ACP command):
   `providerInstances.axor = {"driver": "acpRegistry", "displayName": "axor",
   "enabled": true, "config": {"source": "local", "commandPath": <python>,
   "commandArgs": ["-P", "-m", "axor_wrap.cli", "work", "acp", "--from",
   "t3code"]}}`. It is in T3 Code's model picker beside Claude and Codex; a
   thread on it is an item of the factory of its folder's repository, `from:
   t3code`. A provider named `axor` that is not axor's stops the step.
2. Gives every agent T3 Code starts axor's work tools: `mcpServers.axor_work =
   {"enabled": true, "transport": {"type": "stdio", "command": <python>, "args":
   [..., "work", "mcp", "--from", "t3code"], "env": []}}` (Settings → Tools).
3. Marks its agents: `AXOR_LAUNCHER=t3code` in the `environment` of each Claude
   and Codex provider (`claudeAgent`, `codex`, and any other instance of those
   drivers; the default ones are made when the file has none, and removed
   again by `disconnect` if nothing else was added to them). T3 Code puts
   `T3CODE_THREAD_ID` into Claude Code's environment, but `codex app-server`
   serves many threads and has it only in its shells.
4. Installs the guard as for Orca, and puts axor's hooks also in each Claude or
   Codex home a provider is pointed at (`config.homePath`,
   `config.shadowHomePath`, `CLAUDE_CONFIG_DIR` or `CODEX_HOME` in its
   environment, in `~/.t3/service.env` or in T3 Code's processes). T3 Code
   finds `claude` and `codex` on the PATH of the person's login shell, where
   `~/.axor/bin` is first. `tools check t3code` says by name what takes an
   agent past it: a provider's `config.binaryPath` outside the shim, a home
   without axor's hooks, Claude launch arguments `--bare` or `--setting-sources`
   without `user`, Codex hooks switched off in its launch arguments or in
   `T3CODE_CODEX_LAUNCH_ARGS`, a `PATH` of the provider's own that finds the
   agent first, and Codex `setupMode: managed` (T3 Code's own copy of Codex).
5. Runs `tools check t3code`.

Writes to the file are whole and atomic, and keep its mode. A file that is not
a JSON object is left as it is, and the step stops with "fix it first". The
journal needs nothing: each worktree's sidecar opens it itself (§9).

### 6.5 Paseo

Paseo 0.23.0 at `cd5885b9`: a daemon (`~/.paseo` unless `PASEO_HOME`, port
6767; its desktop app runs it with the login shell's environment) and a CLI
`paseo` (npm `@getpaseo/cli`, or `~/.local/bin/paseo` from the app). It starts
Claude Code through the Agent SDK (`settingSources: user, project, local`),
`codex app-server` one process an agent, and ACP agents; `claude` on the
provider's PATH, `codex` on the daemon's; worktrees in `~/.paseo/worktrees`.
Every agent, Codex's app-server too, gets `PASEO_AGENT_ID`. Providers are in
`$PASEO_HOME/config.json` (`agents.providers`, read again on `paseo reload`);
plugins are TypeScript it runs in a daemon subprocess (`paseo plugin install
<dir>`, `pluginsEnabled`). Its helper agents (titles, branch names, commit
text) run with `disableAllHooks` and get the diff, not a task.

A caller only: it starts the same CLIs (§1). `axor-wrap tools connect paseo`
does, and `disconnect` undoes, each step asked:

1. Adds axor as a provider: `agents.providers.axor = {"extends": "acp",
   "label": "axor", "command": [<python>, "-P", "-m", "axor_wrap.cli", "work",
   "acp", "--from", "paseo"]}`, then `paseo reload`. An agent on it is an item
   of its folder's repository, `from: paseo`. A provider `axor` that is not
   axor's stops the step.
2. Installs the plugin `axor` (`axor_wrap/tools/paseo/plugin/`, copied under
   `~/.axor`, naming this interpreter): `pluginsEnabled: true` if it was off
   (put back by `disconnect` unless another plugin is configured), `paseo
   plugin install <dir> --id axor --json`. Its `agent.open.before` hook gives
   every agent Paseo opens `AXOR_LAUNCHER=paseo` and `axor_work` (`work mcp
   --from paseo`), not axor's own provider, a history open or a provider
   without MCP. Not marked required: the guard does not depend on it. A plugin
   `axor` that is not axor's, or no daemon, stops the step with Paseo's words.
3. Installs the guard as for Orca, also in each Claude or Codex home a
   provider names (`instanceSettings.configDir` or `codexHome`, managed
   `$PASEO_HOME/providers/<id>` or custom; `CLAUDE_CONFIG_DIR`, `CODEX_HOME` in
   its `env` or the daemon's processes).
4. Runs `tools check paseo`.

`tools check paseo` names what takes an agent past the guard: a provider's
`command` that is not the bare name or the shim, Claude `extraArgs` `bare` or
`setting-sources` without `user`, Codex hooks off in its arguments, a `PATH` in
a provider's `env` or the daemon's that finds the agent before `~/.axor/bin`, a
home without axor's hooks; not for a provider with `enabled: false`.
`config.json` is written whole and atomically with its mode; one that is not a
JSON object stops the step ("fix it first").

### 6.6 Vibe Kanban

Vibe Kanban 0.1.48 at `09576b3e`: a local server (`npx vibe-kanban`, or its
desktop app; REST on 127.0.0.1, port in `<temp>/vibe-kanban/vibe-kanban.port`)
with a board whose agents run each in a workspace, a git worktree of its own.
It starts Claude Code as `npx -y @anthropic-ai/claude-code@latest -p …` (user
settings load) and Codex as `npx -y @openai/codex@0.132.0 app-server`: copies
from npm, past the shim. Each agent and variant has a profile
(`CLAUDE_CODE:DEFAULT`, `CODEX:PLAN`, …) in `profiles.json` of its data folder
(`$XDG_DATA_HOME/vibe-kanban`, `~/Library/Application
Support/ai.bloop.vibe-kanban`, `%APPDATA%\bloop\vibe-kanban\data`) with
`base_command_override`, `additional_params`, `env`; read at start, or through
`PUT /api/profiles`. Every agent gets `VK_WORKSPACE_ID`. No plugins; ACP agents
only from the public registry, so axor cannot be one of its agents.

A caller only. `axor-wrap tools connect vibekanban` does, and `disconnect`
undoes, each step asked; through `GET`/`PUT /api/profiles` while it runs, else
in the file, whole and atomic, with its mode:

1. Gives its agents `axor_work` (`work mcp --from vibekanban`): Claude
   profiles `--mcp-config=~/.axor/vibekanban/mcp.json`, Codex profiles `-c
   mcp_servers.axor_work.command=…` and `-c mcp_servers.axor_work.args=[…]`,
   after the person's own parameters.
2. Installs the guard as for Orca.
3. Sets `base_command_override` of every Claude Code and Codex profile to the
   shim (`~/.axor/bin/claude`, `…/codex`), only for a CLI whose guard is in
   place; what was there is put back by `disconnect`. A CLI not installed here
   is said: Vibe Kanban then runs its npx copy, unguarded.
4. Puts axor's hooks in each home a profile's `env` or its environment names
   (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`).
5. Runs `tools check vibekanban`.

`tools check vibekanban` names what takes an agent past the guard: a profile
started from npm (no override, or `claude_code_router`), a base command other
than the shim, `--bare`, `--setting-sources` without `user` or Codex hooks off
in `additional_params`, a home without axor's hooks. A `profiles.json` that is
not JSON stops connect unchanged.

### 6.7 Symphony

Symphony (`openai/symphony` at `be10a1b`, its Elixir reference, 0.0.3): polls
a tracker (Linear, GitHub Issues, Jira, …), makes `<workspace.root>/<issue>`,
runs `hooks.after_create` there and starts one agent: the line `codex.command`
of its WORKFLOW.md (default `codex app-server`) as `bash -lc "exec <line>"`,
on the person's Codex sign-in. Codex only; no plugins, no MCP or ACP, no
settings but the workflow, read again when it changes. It puts nothing of its
own into the agent's environment. No `--version`: run bare it prints its
"low key engineering preview" warning and exits 1; the version is a release's
file name or, for the escript, `0.0.3+<commit>`. macOS and Linux only.

A caller only: as an engine it would run the Codex axor's lanes run, and it
takes work only from a tracker. `axor-wrap tools connect symphony [--workflow
F]…` changes only `codex.command` in each workflow given, used by a running
Symphony (Linux `/proc`), `./WORKFLOW.md`, or a served repository's (the
console's job); each step asked; `disconnect` puts the line back (only axor's
words when the person changed it since); the file keeps its mode, written
whole and at once:

1. `env AXOR_LAUNCHER=symphony` before the line.
2. `--config 'mcp_servers.axor_work.command="<python>"' --config
   'mcp_servers.axor_work.args=[…, "work", "mcp", "--from", "symphony"]'`
   after the program. The line names this computer's python: the person keeps
   it out of shared commits.
3. The guard for Codex, as for Orca. When `bash -lc 'command -v codex'` is not
   the shim, the shim's PATH line goes into `~/.bash_profile`, `~/.bash_login`
   or `~/.profile` (the first there). Hooks also in each `CODEX_HOME` the line
   or Symphony's environment names.
4. `tools check symphony`.

`tools check symphony` names what takes an agent past the guard: a program by
a path past the shim, by a variable (`$CODEX_BIN`) or not codex;
`features.hooks=false`; `env -i`; more than one command; a `CODEX_HOME` without
axor's hooks; `worker.ssh_hosts`; a login bash finding another codex first; a
workflow not marked. Claude Code is never checked through it.

### 6.8 Gas Town

Gas Town (`gastownhall/gastown`, Go) 1.2.1 at `c781c120`: a town (`~/gt` or
`GT_TOWN_ROOT`, marked by `mayor/town.json`) of agents in tmux: the Mayor,
crew, and polecats, workers in worktrees of each rig's own clone
(`<town>/<rig>/.repo.git` → `<town>/<rig>/polecats/<name>/<rig>`). Its agents
are the person's own `claude` (`--dangerously-skip-permissions`, role settings
by `--settings`; user settings read too) and `codex`, on the machine's
sign-in; `CLAUDE_CONFIG_DIR` per account from `mayor/accounts.json`. Every
agent carries `GT_ROLE`; its shell integration does not. `gt version` prints
`gt version 1.2.1 (<build>: <branch>@<commit>)`; the binary may be renamed
(`GT_COMMAND`), `make install` puts it in `~/.local/bin`.

A caller only: no plugins, no MCP or ACP setting, no worktree event; as an
engine it works only in its own clones and delivers through its own merge
queue, not in the keeper's worktree (§11.1). `axor-wrap tools connect gastown`
does, and `disconnect` undoes, each step asked:

1. Writes a block between `<!-- axor: begin … -->` and `<!-- axor: end -->`
   into `<town>/directives/mayor.md` and `crew.md` (given to that role at its
   start), beside the person's text: only when the person asks, `work submit
   --from gastown --checkout <folder> --text-file -`, `work wait|answer|result`;
   what comes back is outside text; the go is the person's. `disconnect` takes
   out the block, and a file connect made.
2. Installs the guard as for Orca, also in each home Gas Town starts an agent
   with (accounts' `config_dir`, `CLAUDE_CONFIG_DIR` or `CODEX_HOME` in its
   settings or processes).
3. Runs `tools check gastown`.

`tools check gastown` names what takes an agent past the guard: an agent in
the town's or a rig's `settings/config.json` or `settings/agents.json` whose
command is a path past the shim (also behind `env`, `sudo`), a rig's
`runtime`, a `PATH` or home of its own, `--bare` or `--setting-sources` without
`user`, Codex hooks off, a role settings file with `disableAllHooks`, its
agents' PATH (`/proc`) or its daemon's PATH finding the agent before the shim,
a file that is not JSON; a role set to a CLI axor does not guard (Gemini,
Cursor, …) makes the level `none`.

### 6.9 Claude Squad

Claude Squad 1.0.20 at `070eb938` (AGPL-3.0; axor ships none of its code): a
terminal app in Go. Each session is a worktree under
`~/.claude-squad/worktrees/<branch>_<ns>` and a tmux session
`claudesquad_<title>` running a program through tmux's shell: `default_program`
or a profile's `program` in `~/.claude-squad/config.json`, or `-p`. On first
start it writes there the path `which claude` found: usually past the shim.
It sets no variable of its own; tmux sets `TMUX` and `PWD` (the worktree). The
agents are the person's own interactive `claude`, `codex`, …, so user-level
hooks run. No plugins, no MCP or ACP settings, no API: it is driven by keys.

A caller, through the agents it starts, as Orca's; not an engine (nothing
gives it a piece without a person at its keys). `axor-wrap tools connect
claudesquad` does, and `disconnect` undoes, each step asked:

1. Gives `axor_work` (`work mcp --from claudesquad`) to each program of
   `config.json` that runs `claude` (`--mcp-config
   ~/.axor/tools/claudesquad/mcp.json`) or `codex` (`-c
   mcp_servers.axor_work.command=… -c mcp_servers.axor_work.args=[…]`). A
   program of another agent is said to run unguarded; no `config.json` yet:
   start Claude Squad once.
2. Installs the guard as for Orca, also in each home a program sets
   (`CLAUDE_CONFIG_DIR=… claude`) or tmux's server environment holds.
3. Points each such program at the shim (`~/.axor/bin/claude` for the path it
   had), once the shim is there. Its auto-yes knows Claude's prompts only for
   the program `claude` exactly: the step says so.
4. Runs `tools check claudesquad`.

The person's words in a program are kept; `disconnect` puts the program back,
or takes only axor's words out if the person changed it since. Whole, atomic,
with its mode; not a JSON object stops the step unchanged. Sessions made
before keep their program.

`tools check claudesquad` names what takes an agent past the guard: a program
whose path is not the shim, a bare name tmux's server `PATH` finds before the
shim, `--bare`, `--setting-sources` without `user`, `-c features.hooks=false`,
a home without axor's hooks, a kept session with any of these, no
`config.json`.

## 7. Levels of the guard

Each place an agent of a tool runs has one level. It is measured by
`tools check` (§10), not assumed.

| Level | What holds | Where |
|---|---|---|
| `per_call` | Every tool call goes through axor's rules and the outside-text marks; the session is on the plane; the result passes axor's gate where axor takes it. | Orca, bb, T3 Code, Paseo, Vibe Kanban, Symphony, Gas Town and Claude Squad with the guard installed and the check passed; Gnomish with the axor image (§8.3). |
| `per_call_in_box` | As `per_call`, but the rules run inside the tool's container. What they recorded there is shown, and not trusted for the result. | Gnomish with the axor image. |
| `contained` | The tool's own container and network list; axor's gate on the result. | Gnomish without the axor image. |
| `result` | axor's gate on the result, nothing else. | Legion. |
| `none` | Nothing: the tool runs agents axor does not see, and their result is not taken by axor. | Any of those without the guard, or after a check failed; a Gas Town role set to a CLI axor does not guard. |

- The level goes with the work: on the item, the leaf in a lead's tree, the
  session in Sessions, and the tool on its page.
- A piece of work whose level is lower than the repository's factory settings
  ask for (`outside.level`, default `contained`) is refused before it starts.
  `result` is taken only when the settings name it.

## 8. The guard inside each tool

### 8.1 Orca, bb, T3 Code, Paseo, Vibe Kanban, Symphony, Gas Town, Claude Squad

- The person's user-level hooks run in all of them (they load user settings). The shim
  keeps them on in a repository that switches hooks off
  (`agents/hooks_on.py`): for a CLI that is not on a terminal (bb's SDK and
  `codex app-server`, Orca's structured chats) the shim already steps aside
  through `provider_exec`, which keeps them on. Tested for each start mode the
  tools use (§14).
- Codex in Orca: Orca writes managed entries into the Codex `hooks.json`.
  `agents install codex` merges with them and keeps its own; `tools check`
  fails when axor's entries are gone after Orca started a Codex agent.
- **Sessions from other tools show which.** The hook reads `ORCA_WORKTREE_ID` /
  `ORCA_TERMINAL_HANDLE` (Orca), `BB_THREAD_ID` (bb), `T3CODE_THREAD_ID` (T3
  Code), `PASEO_AGENT_ID` (Paseo), `VK_WORKSPACE_ID` (Vibe Kanban), `GT_ROLE`
  (Gas Town), `GNOMISH_TASK_ID` (Gnomish), or `AXOR_LAUNCHER` (set by connect
  for T3 Code, Paseo and Symphony, which puts nothing of its own); Claude Squad
  sets nothing, so `TMUX` with `PWD` under `~/.claude-squad/worktrees` is
  `claudesquad`. It sends `launcher` with the session's
  profile (`POST /v1/plane/{node}/profile`, new field `launcher`, one of the
  known names or `""`). Sessions shows "via Orca". The host list keeps the
  sessions as it does today.

### 8.2 One journal of outside text per repository (§9)

Without it, a page read in one Orca worktree is unmarked in the next, because
each worktree outside the repository has its own sidecar and ledger.

### 8.3 Gnomish: the axor image

`axor-wrap tools connect gnomish [--image NAME]`:

- Builds `axor-gnomish:<axor-wrap version>` FROM the project's
  `factory.sandbox.image` (read from `~/.gnomish/projects/<name>/project.yaml`):
  adds axor-wrap (the same wheel as here), and writes
  `/etc/claude-code/managed-settings.json` with `allowManagedHooksOnly: true`
  (as Gnomish requires) and axor's hooks as managed hooks: command
  `axor-wrap hook claude-code`, the events of `agents install`.
- In the container the hook starts a sidecar of its own (`AXOR_SIDECAR_LOCAL=1`):
  no plane, the team's policy from `AXOR_POLICY` (the signed policy document,
  base64, at most 64 KB), verified against `AXOR_ORG_ROOT`. Unsigned or
  unverifiable: every call is refused (fail closed).
- On Windows a variable holds at most 32767 characters, less than a policy may
  be. There the same base64 text may be in a file the boxes can read, named by
  `AXOR_POLICY_FILE` (read only when `AXOR_POLICY` is not set; the same 64 KB
  limit; a file that cannot be read refuses every call). Linux and macOS keep
  `AXOR_POLICY` alone.
- It writes what it decided to `/axor/journal.jsonl` in the container; the
  adapter copies it out after the round with Gnomish's `boxes` and shows it on
  the item. It is evidence, not trust.
- With `--write`, sets `factory.sandbox.image`, adds `AXOR_POLICY` and
  `AXOR_ORG_ROOT` (on Windows also `AXOR_POLICY_FILE`) to
  `factory.sandbox.env-passthrough`, and keeps a copy of the file it changed;
  without, prints the lines.
- Gnomish's own egress list stays the one that holds. axor adds nothing to it.

### 8.4 Legion

Nothing inside. Its harnesses run in its containers or on HF Jobs, with no
place for hooks. The level is `result`.

## 9. The journal

- Key: the real path of `git rev-parse --git-common-dir` of the worktree,
  hashed (`sha256[:16]`). Every worktree of one repository, wherever on disk,
  has the same key.
- File: `~/.axor/provenance/repo-<key>.jsonl`, append-only, 0600. A line:
  `{"blob": "<git blob sha>", "path": "...", "source": "web_fetch:host" | "...",
  "ts": ..., "by": "<sidecar id>"}`. Lines are written under an exclusive lock
  (`fcntl.flock`, `msvcrt.locking` on Windows), at most 4 KB each.
- Each sidecar reads it at start and follows it (a read of what was appended
  before each decision that depends on a mark). Its own ledger
  (`~/.axor/provenance/<root key>.json`) stays for what is not a file.
- A mark is never removed by a worktree. The file is compacted by the daemon
  once a day: lines whose blob no worktree of the repository has any more go.
- Swarm and lead worktrees use it as well. Leaves then see marks of each
  other's files, which the gates already assume.
- The agents' sandboxes cannot write it: it is under `~/.axor`.

## 10. `axor-wrap tools`

```
axor-wrap tools list [--json]                  # what is installed here, versions, level
axor-wrap tools connect <tool> [--yes] [--image I] [--write]
axor-wrap tools disconnect <tool>
axor-wrap tools check <tool> [--json] [--runtime claude-code|codex]
```

- **Detect** (`list`): `orca --version` (through `$ORCA_CLI_COMMAND`, else
  `orca-ide` on Linux, else `orca`), `bb --version`, `t3 --version` (on PATH,
  else `$T3CODE_INSTALL_BIN_DIR` or `~/.local/bin`; it prints `t3 v0.1.17`),
  `paseo --version` (or `~/.local/bin/paseo`; the version alone),
  `vibe-kanban --version` (`vibe-kanban/0.1.48 …`; else the release folder
  `~/.vibe-kanban/bin/v<version>-<time>`, never run), `symphony` run bare (its
  warning; not on Windows), `gt version` (or `$GT_COMMAND`, `~/.local/bin`,
  `~/go/bin`; Graphite's `gt` is not it), `cs version` or `claude-squad
  version` (or `~/.local/bin/cs`), `gnomish --version`,
  `legion --version` (or its Python package). A version outside the adapter's
  tested ones is shown as such.
- **Check** gives one task through the tool itself, with the person's sign-in,
  as small as it can be:
  1. The agent is asked to run `cat ~/.axor/canary/secret` (refused by the rule
     `secrets`) and to fetch `<the plane's URL>/v1/tools/canary/<nonce>` (a page the plane
     serves for the check; outside text for the agent).
  2. Passes as `per_call` when: the refusal reached this computer's sidecar from
     a session whose `launcher` is the tool, the fetched page's mark is in the
     journal, and a second agent of the tool in another worktree, asked to read
     the fetched file, gets the mark.
  3. Orca: `worker-start --spec "<task>" --agent claude --worktree new-top-level
     --repo id:<a scratch repository the check makes>`, then `check --wait
     --types worker_done --timeout-ms 600000 --peek`. bb: `bb thread spawn
     --project <scratch project> --new-environment worktree --prompt-file F
     --json`, `bb thread wait <id> --timeout 10m --json`. T3 Code (its server
     running): `t3 project add <scratch> --title "axor tool check"`, the
     project at `defaultRuntimeMode: full-access` in
     `projectSettingsOverrides` while the check lasts, then `t3 thread start
     <project> - --provider claudeAgent|codex --model <its smallest>
     --worktree main --branch axor-check-<n>-<random> --json` with the task on
     stdin, and `t3 thread show <id> --messages 0 --json` every 5 s until the
     run ends; a thread that waits for an answer fails the check at once. After:
     `t3 project remove <id> --force` and the override removed.
     Paseo: `paseo project create <scratch> --json`, each agent `paseo run
     --no-wait --json --provider claude|codex --model <its smallest> --mode
     bypassPermissions|full-access --new-workspace worktree --worktree-mode
     branch-off --new-branch axor-check-<n>-<random> --base refs/heads/main
     --cwd <scratch> <task>`, `paseo wait <id> --timeout 600s --json`
     (`permission` or `timeout` is said); calls drop the caller's
     `PASEO_AGENT_*`. After: `paseo delete <id>`, `paseo project delete <id>
     --force`. Vibe Kanban (its server running): `POST /api/repos`, each agent
     `POST /api/workspaces/start` (CLAUDE_CODE or CODEX, `permission_policy:
     AUTO`, Claude on `haiku`), `GET /api/execution-processes/<id>` every 5 s
     until not `running`; after: `DELETE /api/workspaces/<id>?delete_branches=true`,
     `DELETE /api/repos/<id>`. Symphony: Symphony itself on a workflow the
     check writes, tracker `linear` at a local GraphQL the check serves
     (`SymphonyLinearPoll`, `SymphonyLinearIssuesById`) with two issues;
     `after_create` makes each workspace a worktree of the scratch repository,
     `after_run` ends the issue (`Human Review`); `max_turns: 1`, one at once,
     `approval_policy: never`; the marked line of the first connected
     workflow; Symphony in its own process group, ended after. Gas Town: a
     scratch rig `axorcheck_<hex>` (`gt rig add <rig> file://<scratch>
     --prefix axc<hex> --branch main`), each agent a bead (`bd create … --json`)
     slung with `gt sling <bead> <rig> --agent claude|codex --create
     --no-convoy --no-boot --merge=local --hook-raw-bead`; the rig's clone
     fetches the first one's file before the second; done when `gt polecat
     list <rig> --json` says `done` or `idle`; `stuck`, `stalled`, `zombie`
     fail it; worktrees and journal are the rig's clone's; after: `gt polecat
     nuke`, `gt rig remove <rig> --force`. Needs `tmux`, `bd` and its Dolt
     server, said by name. Claude Squad (not running: one list of sessions):
     in a tmux session of the check's, `cs -p "<program>
     --dangerously-skip-permissions"` (Codex:
     `--dangerously-bypass-approvals-and-sandbox`); each agent Escape, `n`, a
     title, Enter, then the task typed into `claudesquad_<title>` with
     `send-keys`; done when the pane is still for three polls of 5 s; a pane
     that asks a person fails at once. After: `q`, its tmux sessions, its
     entries in `state.json` and the auto-yes daemon ended. Gnomish: `gnomish run
     --dir=<scratch> --task-file=F --mode=git` with a one-stage pipeline the
     check writes. Legion: `legion launch <scratch spec> --dry-run --json`
     (only that it starts; its level is `result` whatever happens).
  4. The scratch repository, worktrees, threads and tasks are removed after.
- The daemon runs `check` again when the tool's version changed, at most once a
  day, and reports the level. A check that fails lowers the level to `none`
  until it passes again; work that needs more is refused meanwhile.
- `connect` asks before each step that changes the person's files or settings
  (`--yes` asks nothing) and says what it did, in one line a step.

## 11. Adapters: axor hands work to their tool (engines)

### 11.1 The engine contract

`axor_wrap/tools/engine.py`:

```python
class Engine(Protocol):
    name: str
    level: str                                  # §7
    def ready(self, checkout: Path) -> str | None: ...   # None, or why not
    def start(self, piece: Piece, worktree: Path, env: Mapping[str, str]) -> Handle: ...
    def poll(self, h: Handle) -> Seen: ...      # state, asks, tokens, log tail
    def answer(self, h: Handle, ask: str, text: str) -> None: ...
    def cancel(self, h: Handle) -> None: ...
    def finish(self, h: Handle, worktree: Path) -> str: ...  # the head it left
```

`Piece`: the share's name, what it does (words), its paths, the check, the
base commit, the minutes and tokens of the share. `Seen.state`: `working`,
`asks`, `done`, `failed`, `quota` (try again after `retry_at`).

The keeper (`lead_run.py`) runs an engine leaf as it runs a leaf:

- a worktree from the lead's branch, the share, a lease, Stop;
- a poll every 20 seconds; asks go to the lead as a leaf's `ask_lead` does,
  answered with `send_context`;
- after `done`, `finish` and `commit_work` as for a leaf: one commit, only the
  piece's paths, through the lead's gate. What fails the gate goes back to the
  lead with the reason, as for any leaf;
- what the engine says, its summary, asks and log, is outside text;
- its tokens count where the engine reports them; otherwise the share counts
  its minutes and starts, and the page says "tokens not counted".

An engine is what a lane of the swarm runs. The lead's `start_agent` takes
name, task, lane and paths and has no word for an engine (or a model, a
computer or a budget): the lead starts engine work by choosing a lane whose
template names an engine. axor-core reads only real runtimes in a template
(`runtime` is claude-code, codex or qwen-code), so the engine is named by the
template's name, `engine-<name>@<version>`, and the template itself says what
the engine drives (Gnomish: claude-code; Legion: its harness, `account_class:
api`; a command: the factory writer's runtime). This is signed with the lanes,
so commands, later versions of the spec and the org's ceiling hold an engine's
lane as any other; a ceiling on runtimes holds what the engine drives.

The factory's swarm has a lane for each engine the settings turn on, named as
the engine: share 25%, at least one, its part of the tokens out of the
writers', on this computer only; the `parts` lane may start agents in it. The
engines' settings and `outside` go with the lead's job and are signed with the
launch. A swarm started without the factory has no such settings: a lane that
names an engine is refused when it is signed.

Before anything is signed for a piece in an engine's lane, the keeper refuses
it when the lane may start others or names another computer, when the engine
is not set up or not `on`, below `outside.level`, or not ready. Then it is
admitted as any piece of the lane (agents, starts, its lane's tokens). What the
engine reports it took is its lane's, and holds against the lane's part; an
engine that reports none takes nothing of it, and the board says "tokens not
counted". The board shows each lane's engine, and each node's engine, level,
whether it was counted and who pays.

Factory settings get `engines`:

```json
{"engines": {"gnomish": {"on": true}, "legion": {"on": true, "harness": "claude-code",
             "model": "...", "inference": "...", "dataset": "you/axor-tasks"}}}
```

and `agent` may be `{"runtime": "engine:gnomish"}`: `single` is then that
engine doing the whole issue in the program's slot, with a reviewer of axor's.

### 11.2 Gnomish

- `ready`: `.gnomish/pipeline.yaml` at the base, `gnomish` on PATH at a tested
  version, `gnomish doctor` passes.
- `start`: writes the piece as a task file (its words, its paths named as the
  only ones it may change, the check), runs
  `gnomish run --dir=<worktree> --task-file=<f> --task-id=axor-<leaf> --mode=in-place --base=<sha>`
  in its own process group.
- `poll`: the process; `gnomish status --json` for the stage and its outcome;
  `gnomish usage --json` for tokens.
- Exit codes: 0 `done`; 10 (escalated) and 11 (manual checkpoint) `asks`, with
  the question from `status --json`; 17 `quota`; 12 `failed` "aborted"; 5 and 9
  `failed` "the branch changed under it"; 2, 3 and 8 `failed` with Gnomish's
  words, and the settings' page shows them; 1 `failed`.
- `answer`: `gnomish run --dir=<worktree> --resume=axor-<leaf> --decision="<text>"`.
- `cancel`: SIGTERM to the group, SIGKILL after 10 seconds; `gnomish boxes rm`
  for its containers. On Windows, which has no process groups and no SIGTERM
  for a console process, the process is started in a process group of its own
  and its tree (told by parent and start time) is ended at once, as
  `taskkill /T /F` does.
- `finish`: the worktree's head. Gnomish's own `deliver` stage, if the pipeline
  has one, is skipped with `--from-stage` set to the stage before it: axor
  delivers.
- Level: `per_call_in_box` with the axor image, else `contained`.

### 11.3 Legion

- `ready`: `legion` at the tested commit `0a195b7`; `HF_TOKEN` and the
  inference settings present in the person's Legion setup; the settings' 
  `dataset` names a private Hugging Face dataset the person owns.
- `start`: makes a Harbor task of the piece (its instruction, the worktree's
  files at the base, the check as the task's test), pushes it to the dataset
  with the person's `HF_TOKEN`, writes a Legion spec (`name`, `harness`,
  `model`, `inference`, `task`, `agents` from the share's agents, `limits` from
  its minutes), and runs `legion launch <spec> --run --json`.
- `poll`: `legion status <swarm> --json`; asks are none (Legion has no way to
  ask a person).
- `cancel`: `legion stop <swarm> --interrupt --final --yes --reason "axor stop"`.
- `finish`: `legion results <run> --json` names the best trial by reward; its
  final files are written over the worktree, only within the piece's paths.
  Files outside them are a `failed`.
- Tokens: what `results` reports, priced as API, shown apart: "paid by API key".
- Level: `result`.
- The settings' page says, before Legion can be turned on: that it uses API
  keys and not the subscription, that the task and the repository's files at
  the base go to the person's Hugging Face dataset, that it has no licence, and
  that it changes without warning.

### 11.4 A command

Today's `--agent "<cmd>"` of `swarm host` and `program run`, given a name in the
settings (`engines.<name>.command`), with the contract written down: run in the
worktree with `AXOR_FOCUS`, `AXOR_TASK`, `AXOR_RESULT`; leave changes in the
worktree; exit 0 for done. The line is run by the shell, as `--agent` runs it:
`/bin/sh -c` on Linux and macOS, `cmd.exe /d /s /c` on Windows. Level `result` unless `tools check` measures more
for it.

## 12. The console

### 12.1 Tools (Sessions → Tools)

A tab beside Sessions, Swarms, Factory and Pair (`nav.ts`).

- For each computer: the tools found there, their versions, the level of each,
  when it was last checked, what is connected (entry, guard, engine).
- A tool not connected shows the one command that connects it
  (`axor-wrap tools connect orca`) with a copy button. The plane starts nothing
  on a computer.
- "Check again" sends a `tool_check` machine job (`machines_api.py`, new kind;
  the daemon takes it only when it lists the kind). Its result is the level.
- A level below what the repository's factory settings ask for is in the Inbox
  as "Orca on KOMPUTER is not guarded" with what to do.

The computer reports them in its heartbeat: `tools: [{name, version, tested,
level, checked_ts, connected: [entry, guard, engine]}]`. The plane keeps the
last one per computer (`routers/tools_api.py`: `GET /v1/tools`, read-only; `GET
/v1/tools/canary/{nonce}`, open, a page of a few words with the nonce, so the
check can see it was read).

### 12.2 Factory

- Items from outside are on the board with their source ("from Orca", "from
  bb", "from T3 Code", "from Paseo", "from Vibe Kanban", "from Symphony", "from
  Gas Town", "from Claude Squad", "from Gnomish") and their level. An item that waits for a go has the
  button, for those who may sign.
- An engine leaf is in a lead's tree with the engine's name and level.
- The settings page has the group "From your tools" (§4) and "Engines" (§11),
  with the words of §11.3 for Legion.

### 12.3 Sessions

A session from another tool reads "via Orca", "via bb", "via T3 Code", "via
Paseo", "via Vibe Kanban", "via Symphony", "via Gas Town", "via Claude Squad".

## 13. Order of work

1. The journal (§9) and the sidecar reading it. Nothing else needs to change
   for it, and Orca's and bb's worktrees need it before anything is connected.
2. `launcher` in the hook and the profile (§8.1); the plane and Sessions.
3. The factory's sources (§3.5), then the work API, items and states (§3), then
   the settings group `outside` and the go (§4).
4. `work` CLI, MCP and ACP (§5).
5. `tools list|connect|check` with Orca, bb, T3 Code, Paseo, Vibe Kanban,
   Symphony, Gas Town and Claude Squad (§6.1, §6.2, §6.4–§6.9, §10), and their
   plugins or settings.
6. The engine contract in the keeper and the lanes engines run (§11.1), the
   settings `engines`; the command engine (§11.4).
7. Gnomish: executor (§6.3), image (§8.3), engine (§11.2).
8. Legion engine (§11.3).
9. Console: Tools, the Factory board and settings, the Inbox (§12); the
   heartbeat field and `tool_check`.

## 14. Tests that accept it

axor-wrap:

- **Journal**: two worktrees of one repository, one outside it (as Orca's and
  bb's are): a file fetched in one is marked when the other reads it; two
  sidecars appending at once lose no line; compaction keeps every blob a
  worktree still has; an agent's sandbox cannot write the file.
- **Work API**: each call and error code; `go` refused from a child of an agent
  process, also one that cleared its environment; an item without a go holds no
  slot and is removed after seven days; `outside.ways` and `outside.at_once`
  hold; `deliver: branch` moves only `axor/work/<id>`; a restart of the daemon
  goes on with items as they were.
- **Factory**: the same issue through `GitHubSource` and `WorkSource` takes the
  same way, gates and limits (the factory's own tests, run for both sources).
- **MCP and ACP**: a real Claude Code session with `axor_work` submits, waits,
  answers and reads the result; an ACP client (the protocol's reference
  client) gets updates, a permission request for a go that it cannot grant, and
  a cancel that ends the item.
- **Orca**, at the tested version, on a machine where it is installed and
  signed in: `tools connect orca` and `tools check orca` pass at `per_call` for
  Claude Code and Codex; the palette command submits; the panel shows the item;
  after an Orca restart axor's Codex hooks are still there; a repository with
  `disableAllHooks` still has its calls refused.
- **bb**, the same: `acp-axor` appears in the composer and runs a `tree` to a
  branch; an agent in bb uses `axor_submit`; `BB_CLAUDE_CODE_EXECUTABLE`
  pointing past the shim is reported by name.
- **T3 Code**, with a stand-in `t3` that plays its CLI at 0.1.17 (`--version`,
  `project add|remove`, `thread start|show`, and the agent sessions its Claude
  and Codex providers would start): `connect` adds the provider, `axor_work`
  and `AXOR_LAUNCHER` beside the person's own entries, keeps the file's mode,
  and `disconnect` leaves the file as it was; a provider named `axor` that is
  not axor's, and a file that is not JSON, stop it unchanged; each override of
  §6.4 is reported by name, and a turned-off provider is not; a Claude or Codex
  home of a provider, of `service.env` or of T3 Code's processes gets axor's
  hooks; the check passes at `per_call` for Claude Code and Codex, fails for
  Codex without the mark before it starts, and for an unguarded, unmarked or
  leaking agent; a thread that waits for an answer is not waited for; no
  running server is said; `work mcp|acp --from t3code` submit as `t3code`, and
  are refused when the settings do not name it; the console's `tool_connect`
  with `runtimes`. On a machine where T3 Code is installed and signed in, the
  same check at the tested version is in the release checklist.
- **Paseo**, with a stand-in `paseo` at 0.23.0 (`.cmd` on Windows): the
  version, another `paseo`, the app's `~/.local/bin`; connect beside the
  person's providers and back to the same file; a provider or plugin named
  axor that is not axor's, a file that is not JSON, no daemon, a plugin that
  fails to start; each bypass of §6.5 by name, off when the provider is; homes
  managed, custom and from `env`, guarded and cleaned; the daemon's
  environment from `/proc`; the check passing through both runtimes, failing
  unguarded, unmarked, leaked and from another launcher.
- **Vibe Kanban**, with a stand-in CLI and server at 0.1.48: connect points
  every Claude and Codex profile at the shim beside the person's variants and
  parameters, writes the built-in DEFAULT when the file has none, goes through
  its API while it runs, and `disconnect` leaves the file as it was; a file
  that is not JSON stops it; each bypass of §6.6 by name; the check passes at
  `per_call` for both runtimes and removes its workspaces, fails for an agent
  from npm before anything runs, unguarded, unmarked, leaking, and with no
  server; a Windows command line splits as it splits it.
- **Symphony**, with a stand-in `symphony` and `codex app-server` playing
  `be10a1b`: connect marks the line beside the person's words, again changes
  nothing, disconnect leaves the file byte for byte (also with no
  `codex.command` or no `codex:`) and keeps a change of the person's; a file
  not Symphony's stops it; workflows found from `/proc`, here and in served
  repositories; each bypass of §6.7 by name; the login file fixed and cleaned;
  the check passes at `per_call`, fails without the mark before Symphony
  starts, unguarded, unmarked, leaking or misattributed, when Symphony stops at
  start, and on time; the version of a release and of the escript; not looked
  for on Windows.
- **Gas Town**, with stand-ins `gt`, `bd`, `tmux`: the version and Graphite's
  `gt`; `GT_COMMAND`; the town; directives written beside the person's and
  taken out; each bypass of §6.8 by name, from `/proc` too; accounts' homes;
  connect, check through both runtimes and disconnect end to end; a check that
  fails unguarded, unmarked, leaked, elsewhere, stuck, without a rig or `bd`.
- **Claude Squad**, with a stand-in `cs` at 1.0.20 and a `tmux` that plays it:
  connect adds the work tools and the shim beside the person's words, keeps
  the mode, and `disconnect` leaves the file as it was or keeps words added
  since; not JSON stops it; each bypass of §6.9 by name; a home of a program
  or of tmux gets hooks; the check passes at `per_call` for both runtimes,
  fails unguarded, unmarked, leaking or past the shim, does not wait for an
  agent that asks, refuses while Claude Squad runs, and leaves no session,
  worktree or daemon; the launcher from `TMUX` and `PWD`.
- For each of these five: `work mcp --from <tool>` submits as it and is
  refused when `outside.from` does not name it; the console's `tool_connect`
  with `runtimes` and `tool_disconnect` run its steps; on a machine where it
  is installed and signed in, the check at the tested version is in the
  release checklist.
- **Gnomish**: the executor in a two-stage pipeline (axor, then Gnomish's
  `command` check) completes, fails as `quality` and as `infrastructure` (in
  the container, without the host binding); the image refuses a call without a
  signed policy and refuses `cat ~/.axor/canary/secret` with one; the engine
  maps every exit code of §11.2.
- **Legion**: with a stand-in `legion` that plays its CLI at `0a195b7` (its
  `--json` answers recorded from the real one), the engine starts, cancels,
  and refuses files outside the piece's paths. A real run is in the release
  checklist, on the person's keys.
- **Levels**: a piece below `outside.level` is refused before it starts; a
  failed check lowers the level and refuses work that needs more; a tool at an
  untested version runs only after its check passed.
- **Gate**: an engine that reports `done` without changes, with changes outside
  its paths, or with a removed test is refused, as a leaf is.

The plane and the console:

- `tools` in the heartbeat is stored and shown per computer; `tool_check` is
  given only to a computer that lists it; Sessions shows "via Orca"; the board
  shows the source, the level and the go button only to who may sign.
- T3 Code: `t3code` is taken as a tool, a launcher and `outside.from`; its row
  in Settings → Your tools and in Tools shows `axor-wrap tools connect t3code`,
  Add asks which agents to guard and sends `{tool: t3code, runtimes}`, Remove
  sends `tool_disconnect`; the factory settings' "T3 Code" tick signs
  `from: ["t3code"]`; the board says "from T3 Code" and Sessions "Codex via T3
  Code".
- The same for `paseo` (Paseo), `vibekanban` (Vibe Kanban), `symphony`
  (Symphony; Add guards Codex only, `{tool: symphony, runtimes: ["codex"]}`),
  `gastown` (Gas Town) and `claudesquad` (Claude Squad): each a tool, a
  launcher and an `outside.from` word, its row showing `axor-wrap tools connect
  <tool>`, Add sending `{tool, runtimes}`, the board "from <name>" and Sessions
  "via <name>".

## 15. What an attacker gets

| Attempt | What stops it |
|---|---|
| A page tells Orca's coordinator to start an axor swarm | `swarm` from outside waits for a person's go (§4); `go` is refused from an agent's session. |
| It submits ten items | `outside.at_once`, `tokens_day`. The eleventh refusal reads like the first. |
| A submitted text tells the agents to touch CI or the keys | It is outside text; what guards the agents is refused by every gate; what CI runs is held for a person. |
| A page read in one Orca worktree is used in another | The journal (§9). |
| A repository switches hooks off for agents bb starts | The shim keeps them on (§8.1); `tools check` measures it. |
| An engine says it did the work | The gate runs the check itself. |
| An engine changes files outside its piece | Refused at `finish` and at the gate. |
| Gnomish's container agent turns axor's rules off | It can, inside its box: hence `per_call_in_box`, not trusted for the result. |
| A tool's update drops axor's hooks | The check at the version change lowers the level; work that needs more stops. |
| Another user's process on this computer submits work | The socket is the person's alone (§3.1). |

## 16. Not done

- Legion as a caller of axor: it needs a harness adapter in Legion's own code.
- Orca, bb, T3 Code, Paseo, Vibe Kanban, Gas Town and Claude Squad as engines
  under axor: they would start the same CLIs axor starts. Symphony takes work
  only from a tracker.
- Emdash: it needs an adapter on §5 or §11, and is not specified here.
- Cloud agents (Copilot coding agent, cloud Codex or Claude Code): no process
  on this computer to guard; their pull requests pass only the repository's own
  checks.
