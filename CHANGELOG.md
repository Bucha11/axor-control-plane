# Changelog

The Control Plane ships as three packages from one tag (`axor-backend`,
`axor-proxy`, `axor-identity` — all carrying the tag's version) and as two
images (`axor-platform`, `axor-frontend`). Self-hosted operators upgrade by
tag; `deploy/offline` carries the same release to a machine with no network.

## 0.7.162 — 2026-12-30

### Fixed

- **A machine's error is said in words, everywhere.** What a laptop or a runner answered — a command line, a Windows or Python error, a traceback, a program's path — reads as what happened and what to do ("WezTerm did not answer in time — try again", "the machine could not reach the network"); a sentence the machine wrote for people stays as it is. The raw text is in the machine's log (axor-wrap 0.5.117). The "command #N failed" note says "the machine could not do it".

## 0.7.161 — 2026-12-30

### Added

- **A recipe run reads as a chat.** Its page shows your task, then what each step's agent said, in order, with its questions and your answers, and what it changed at the end. You can write to it as it works: the step at work goes again with your message, and every step after reads it (axor-wrap 0.5.114). Recipe runs are listed with your sessions on Sessions, not on Swarms.
- **A swarm's checkpoints on its work's page.** What its computer walks: the version you signed, each checkpoint's state and what code saw there, the questions put to copies of its agents (marked hidden from them) with what each answered, the wrong answers, the pieces that went again, and what asking took. A version that did not hold says why, and the swarm walks the one it had.
- **Change the checkpoints while it works.** A check picked from a menu (the project's check passes, a test fails on the code the work began from, a file is there), a question answered yes or no, by a number, a path or one of a list, confirmed or not, and how many times a piece goes again for a confirmed point. *Suggest* asks your computer that has the repository: its lead's planner writes them and an agent of another kind reads the task again. *Ask to sign it* sends the version to axor Keys, which shows it with its questions and answers and signs it over the one walked.
- **New swarm → More → Checkpoints**: the same, before the start. None written, its lead's planner writes them as it begins.
- The plane keeps a swarm's signed versions of its checkpoints with its other documents and hands them to its host (`POST /v1/swarms/{swarm}/route`, a signing request of kind `route`), and a machine job `route_plan`.

### Changed

- The factory's settings say what is asked in a swarm, and of Codex.
- Needs axor-core 0.13.17: a swarm's checkpoints carry their goal and how their questions are answered.

### Removed

- The swarm screens on example data: the example runs on Agents, their pages with "Swarms do not run on the plane yet", their report and the comparison, and their decisions in the Inbox. A swarm's page is its real one, from Swarms; an old link to an example opens Swarms.
- The route builder on example data. New swarm opens the real form.

### Fixed

- **After `/clear` a session's chat goes on in the new one.** It no longer ends and offers Resume: the screen moves to the session its terminal started next, and Sessions lists one row (axor-wrap 0.5.115).

## 0.7.160 — 2026-12-30

### Changed

- **A new version going out is said once, calmly.** While the plane restarts the page stays as it was under one line ("Axor is updating, back in about a minute"), its reads wait and load by themselves, and a page opened just then says the same instead of a bare 502. A laptop is not shown offline and empty while the restarted plane waits to hear from it.
- **A release takes the console down for less.** The deploy replaces one service at a time and the console's own page last, and the backend no longer waits 10 seconds for open long polls as it stops.

### Fixed

- **A release signs nobody out.** An access token that ran out while the login service restarted took its 502 for a refusal and ended the session; it is asked again now.

## 0.7.159 — 2026-12-30

### Fixed

- **Simpler pages.** Skill evals, team memory and context health are on Home now, in one Team harness card. Shared work links to pair coding instead of a second card. Inbox says it is counting while today's numbers load. A new session offers only the agents the computer has and is signed in to; its Start button spins until the session opens, and says why when it is grey. A recipe run opens its own page once the computer starts it, and Home keeps a day's finished tree runs, so their result (what changed, which attempt was kept) is a tap away on a phone. Factory no longer has its own sections for Orca, bb, Gnomish and the like: you connect those in Tools.

## 0.7.158 — 2026-12-29

### Fixed

- **The Incidents read no longer hangs.** The pattern that read a temporary folder's `rm` as scratch (0.7.157) backtracked without end on a long name before a quote, and the backend spun at full CPU; it reads each name once now.

## 0.7.157 — 2026-12-29

### Fixed

- **Fewer false "dangerous call" cards from coding sessions.** A relative `rm` after a `cd` into a temporary folder is that folder's scratch, not a deletion; a tool whose name says it reads (`get_`, `list_`, `search_`…) sends nothing by its destination alone; and the text a heredoc writes to a file (a test that names `ssh`) is no command that sends.

## 0.7.156 — 2026-12-29

### Fixed

- **Home lists the agent heard from last first.** Its three production agents were the first three the plane had, so test agents made once and left stood above one that ran a minute ago; now the one at work comes first, then the one heard from last.

## 0.7.155 — 2026-12-29

### Fixed

- **Replay: a refused step says why and what changes it, and no graph.** Under a step refused for outside text, one line says Axor does not let text from outside drive a tool that runs code or sends data out, that this tool was counted as one, and either that Policy has since changed that (so it would pass now) or where to change it. The graph of value versions (v5, v14, attest branch) under its details is gone.

## 0.7.154 — 2026-12-29

### Fixed

- **Factory: no choice of way on its page.** Four cards said what the labels on an issue already say: an agent reads each issue and picks its way, and `axor:single`, `axor:tree` or `axor:swarm` on the issue says it instead. One line says so.

## 0.7.153 — 2026-12-29

### Fixed

- **The config builder says what each role does and when it is saved.** "changes something" and "brings in outside text" said little: the roles now name what they touch ("changes data: files, issues, its own records"), a few words above the list say what to set, a tool the scanner did not recognise is marked "not recognised: set what it does", and a line says each choice is saved on the plane as it is made (there is no Save button).

## 0.7.152 — 2026-12-29

### Fixed

- **A quote in the chat reads as one, and copies as text.** A message an agent wrote for you to send on (`> Hi,`) showed every line with its `>` mark, and copied with them. It shows set in with a line beside it, and its own copy button gives the text alone.

## 0.7.151 — 2026-12-28

### Added

- **Swarms have settings.** Swarms → Settings says what each new swarm starts with: which agents and models, who leads and reviews, how many at once, tokens, lanes. They are for every repository, or for one, which then has its check and its computers too. New swarm starts with them; what you change there can be kept for the repository with one press. They are yours, and the same on the phone and the computer.
- **A swarm at work has Settings on its page**, beside Stop. Its lanes were three presses away, under "Its agents and controls".

## 0.7.150 — 2026-12-28

### Added

- **A colleague's computer is added in the console.** New swarm → Computers → "Add a colleague's computer": pick it, and the request waits in their Inbox. They choose how many agents at once, and which, and say yes on their computer; then you say yes on yours. Each computer shows in its own words what the yes does and signs with its own keys. The form lists the computers of a repository, says which are connected, and gives pieces only to the ticked ones. Either of the two ends it there. Needs axor-wrap 0.5.110 on both.
- **No VPN and no open port between them.** The two computers talk through the Control Plane, sealed for each other: it sees which talk, when and how much, and not what. It holds what is on its way in memory, so run one `axor-backend` process, as before.
- **Claude Code and Codex in one swarm.** Tick both, each with its model, and say which leads. The factory's settings have the same.
- **Lanes: you say who works, where, how many and for how many tokens; the lead only says what is done.** New swarm shows the lanes that come of what you ticked, each with its number of agents, its tokens and its computers. "Change the lanes" opens the rest: a model for each lane, the files its agents may write, the order of computers, which lanes start others, and files that only one lane may have. The lead puts a piece in a lane and cannot change what the lane is, whatever a task or a file tells it. Needs axor-wrap 0.5.110.
- **Who works in which lane is on the page of the work**, with the tokens each lane took and what the lead asked for and did not get. The tree names each agent's lane and computer.
- **A swarm at work can be changed.** Its agents and controls lowers, holds or stops the whole or one lane; "Change" makes a new version, which may also raise and add. The work goes on.
- **Tokens in all** for a new swarm: 500,000 for each agent at once unless you say otherwise.
- **Paseo, Vibe Kanban, Symphony, Gas Town and Claude Squad are your tools too.** Settings → Your tools and the Tools tab show each on every computer with `axor-wrap tools connect <name>`; Add asks which of Claude Code and Codex to guard (Symphony: Codex only, and not on Windows). "From your tools" in the factory settings ticks them, their work says "from Paseo", their sessions "via Paseo". The plane takes `paseo`, `vibekanban`, `symphony`, `gastown` and `claudesquad` as tools, launchers and in `outside.from`.
- **T3 Code is one of your tools.** Settings → Your tools and the Tools tab show it on each computer, with its version, its level and `axor-wrap tools connect t3code`. Add asks which of Claude Code and Codex to guard, and Remove takes axor out of it again. The factory's settings have a "T3 Code" tick under "From your tools", its work on the board says "from T3 Code", and its sessions read "via T3 Code". The plane takes `t3code` as a tool, as the tool that started a session and in `outside.from`.
- **Your own tools, on a tab of their own.** Sessions → Tools shows, for each of your computers, Orca, bb, Gnomish, Legion and named command engines: the version and whether it was tested, how much of Axor holds there (every call checked, in its box, only the result checked, not guarded), when that was last checked, and what is connected. A tool not connected shows the one command that connects it, with a copy button. "Check again" asks that computer to check it. A tool guarded less than a repository's factory there asks is in the Inbox: "Orca on KOMPUTER is not guarded". Computers say this from the next axor-wrap.
- **Work from Orca, bb and Gnomish is on the factory's board.** It says where it came from ("from Orca") and what held where it ran. One that waits for a go has the button for the owner of its computer, and the go is signed there, as a plan's is. A lead's piece done by Gnomish, Legion or a command shows the engine and its level, and "tokens not counted" or "paid by API key" where that is so.
- **The factory's settings have "From your tools" and "Engines".** Which tools may hand work over, the ways they may ask for, when a go is needed, how many at once, a token ceiling, how their work comes back, and the least guard it may run under; Gnomish, Legion (with what it sends to your Hugging Face dataset, said first) and named commands. Signed with the rest; a repository that uses neither signs neither.
- **A session started by Orca or bb reads "via Orca".**
- **Your tools are added in Settings, with no terminal.** Settings → Machines → Your tools shows, on each of your computers, Orca, bb, Gnomish and Legion: found or not, the version, how much of Axor holds, what is connected, and Add, Remove and Check again. Orca and bb take a tick for each of Claude Code and Codex found there; Gnomish an image (the project's by default) and whether its project file changes; Legion is added once you ticked that you read what it sends where. The computer's steps show as it goes, one short line each, then the level it left and, where it holds less, why. When Orca asks to trust the axor plugin, its fingerprint is on the page with "Trust it". "Other tool" adds a named command to a repository's factory engines, signed with the rest of its settings, and gives a tool that speaks MCP or ACP the line to paste (`axor-wrap work mcp`, `axor-wrap work acp`). The Tools tab has the same buttons; the command stays as a small line for a terminal. These are machine jobs `tool_connect` and `tool_disconnect`, given only to a computer that lists them and queued only by its owner, never on a team runner.

### Changed

- **The factory's settings start with a ceiling of 5 million tokens an issue.** A swarm needs one, 0.1 million or more: settings without it are not saved while a swarm is among the ways.
- **The spec of a swarm that no agent leads is changed as JSON.** The page with clicks edits lanes of the new kind.
- **A colleague's computer, and the factory's swarm, may have up to 64 agents at once**, as a swarm of your own. It was 20.
- **New swarm asks less.** What to build, the repository, the check, who works on it, on whose computers. There is no "How it is worked on" any more: one agent always leads.

### Removed

- **Parts named by hand, questions to their authors, and "Suggest checks and questions".** The lead cuts the work. Hidden checks stay, under More.

## 0.7.149 — 2026-12-28

### Added

- **Policy has a list of sites the agents may reach.** The factory's and every swarm's Claude Code and Codex agents reach these sites, the trusted sources, the hosts they may send to, and GitHub; nothing else. It starts as the public package registries, and a private registry is added there. A site on it is not trusted: what a page there says is still outside text. Adding and removing one is on the audit trail, and is signed with the rest of the policy. Machines take it from axor-wrap 0.5.107; older ones do not read it.

### Changed

- **"Swarm" is one way, and one agent leads it.** The factory's settings had "Swarm" and "Lead" side by side. Now there is "Swarm": one agent stays from start to end, cuts the work, starts others, here or on a colleague's computer you added, and answers them.

### Removed

- **"Lead" as a way of its own, and the swarm cut anew at each checkpoint, with nobody leading.** This goes with the next axor-wrap: update it on the computers the factory runs on. Where a repository's settings said "Lead", choose "Swarm" and save them once more.

## 0.7.148 — 2026-12-28

### Fixed

- **The config builder finds an agent's tools written for the Claude API.** Tool definitions a helper function builds (`_tool("create_issue", ...)`) were not found at all: twelve tools read as none, and the code shown used example tools as if they were the agent's. They are found now (axor-wrap 0.5.106), with their arguments; a pull request, an issue, a comment or a log is marked as outside text. A package's files no longer name the agent after `__init__.py`.

## 0.7.147 — 2026-12-28

### Added

- **What went quiet can be marked as seen.** "… stopped reporting" and "… went quiet" in the Inbox have "Mark as seen", as the card of observed calls has: the row leaves the Inbox, and is back if the agent or the machine returns and goes quiet again.

## 0.7.146 — 2026-12-28

### Changed

- **The packages install beside a current axor-wrap.** `axor-backend` and `axor-proxy` held axor-wrap below 0.5, so `axor-backend[wrap]` brought 0.4.0. They take axor-wrap 0.5.95 and later now, with what it needs: axor-eval 0.4.1 and axor-probe 0.3.

### Fixed

- **Pair sessions on a phone: every session's row is laid out the same**, its words on the left and the button on the right.
- **An installed iPhone app keeps its page from under the clock** also when the phone lays it there only after the launch.

## 0.7.145 — 2026-12-28

### Changed

- **Pair sessions is always in the menu.** Alone in a workspace, it was hidden; now its page says how to invite someone.

## 0.7.144 — 2026-12-28

### Fixed

- **"… stopped reporting" in the Inbox opens that agent.** On a coding menu it opened a list of coding sessions and example swarms, without the agent. Its page says when it was last seen instead of "idle", and on a phone goes back to the Inbox it was opened from.

## 0.7.143 — 2026-12-27

### Changed

- **Swarms have a tab of their own, beside Factory.** It lists the swarms, and under one that works the agents its lead started, each with a stop. Tree runs moved there too. Sessions shows single sessions only.

## 0.7.142 — 2026-12-27

### Security

- **`@axor` and the label `axor` start a job only for who may write to the repository.** The plane went by the role GitHub shows beside a comment, and by the label. A member may have read access only, and a label takes triage. The runner now asks GitHub itself before the job starts, with its own token; without write access, or when GitHub does not say, the job ends as failed with the reason. **Update axor-wrap on your runners:** one that does not ask gets no job from GitHub, and the audit trail says so (`github_trigger_failed`).
- **What the runner's GitHub token needs now names Issues, to read.** With it the runner asks who wrote an issue; an issue a stranger wrote or edited is marked as from outside for the agents. Without it every issue is.
- **Only what an org's keys signed is kept as a swarm's spec, ceiling or command, or as a program.** The plane stored any version with a higher number and left the check to the computers. They refused a false one, but a version nobody signed, numbered 2^60, kept every real one after it out. The plane now checks the signature under the org's root before it stores anything. The first signed spec ties the name to its org and its operator, and nobody else's keys replace it. A plane that takes unsigned commands (`AXOR_ALLOW_UNSIGNED=1`, development only) checks nothing, as before.
- **A swarm spoiled before this heals by itself:** its next signed version takes the place of one that does not hold, whatever its number. A name that another org's keys took is freed on its page, under "It must be signed by other keys", by an owner or admin of the workspace; it is on the audit trail (`POST /v1/swarms/{swarm}/reset`, `POST /v1/programs/{program}/reset`). A program with a false version is freed the same way.
- **One computer no longer reports as another.** Any ingest key could report as any host of a swarm and, by saying that it had just started, end that host's agents. A host is now the key that reports as it. Another key gets a 409 with the reason until the host has been silent for 5 minutes or its key is revoked. Two computers that ran the same swarm under one name (`local`) no longer end each other's agents: the second one waits.

### Changed

- **A swarm starts without the factory and without being cut by hand.** The page asks what to do, in which repository and how to check it. One agent leads: it cuts the work, starts the others and answers them; your check decides what goes in, and another agent reviews the whole. Cutting it into named parts yourself is still there. The swarm's page shows who works on it, and any of them can be stopped. Needs an axor-wrap with the same change on the computer.
- **"Go" and "Try again" on the factory's page are signed on your computer.** Both start work, and the plane passed them on by itself: whoever had the page, or the plane, could approve a plan. They now show what your computer would sign (the plan or the stop, the issue's text, what it may take) and go with a yes from your paired phone, or `axor-wrap keys sign`. Pausing and stopping stay one click. Needs the axor-wrap that signs a go: an older one refuses it, and `@axor go` on the issue works as before.

### Added

- **What each way of working took.** Under "Finished" the factory shows its ways side by side: merged, tokens, work time, agents, how often work came back, how often you were asked, rounds after the pull request. Issues finished before the new axor-wrap are left out of it.
- **The factory's new way "Lead", off until you turn it on.** One agent stays with an issue, starts others as it goes and tells them what it learns. The issue's page shows who started whom, what each does, what it may use and took, and why it did not go in. Stop ends one agent with all below it, without a signature. Needs the axor-wrap that comes with it; an older one refuses the setting by name.
- **The factory's page says when another agent reviewed.** A `tree` whose own review did not run is reviewed by another agent before its pull request; the issue's log has it, with the reason. Needs the axor-wrap that comes with it.
- **Sentinel shows repositories.** The coding agents of a repository on one developer's computers share one Sentinel (axor-wrap after 0.5.103), and the page has it beside the production agents: which files are marked and why, in words, with the files the checks' refusals have in common and those that gave two agents the same wrong picture. File names stay on the developer's computers unless they turn them on there.

### Fixed

- **A Sentinel's report is kept on PostgreSQL.** Its version is a clock in milliseconds, more than the column held, so the plane answered every one with an error.
- **A file is told of as flagged once**, not with every report after it.
- **A swarm's token limits count all its computers.** Each host reports what its agents took (axor-wrap after 0.5.103), the plane adds it up, keeps it over a restart and tells the signer and every host. At `tokens_per_hour` or `tokens_total` nothing new is placed and what runs is finished; the swarm's page shows both counts and says so. `lifetime.turns` and `lifetime.tokens` end an agent for the same reason: nobody reported them before. The limits themselves need the axor-core after 0.13.14; with the released one the counts are shown.
- **The builder no longer keeps limits that nothing enforces** (dollar budgets, `route_mode`, `probe_rate`, `flow`) in a new version, and with the axor-core after 0.13.14 a request that names one is refused with what to set instead.
- **A piece that is done but does not merge says why**: its merges are halted, or its agent is quarantined.
- **One refused agent no longer holds its whole lane.** After one refusal from the signer the plane started nothing in that lane for 10 minutes, so an agent that ended there stood empty too. Now only the refused slot waits, and it takes no place on a computer from the others meanwhile.
- **A big swarm no longer slows the plane down with time.** All of a swarm was one document, written anew with every report of every computer: 4.4 MB after two hours with 300 agents. Agents, orders, gate results, refusals and the trace are now a row each, a report writes the agents it speaks of, and orders no computer can use any more are dropped. The upgrade (migration 0061) moves the swarms there are; nothing is lost, and a downgrade puts them back.
- **A swarm's host is given no more agents than it has places.** The plane went by the host's last report alone and placed on it again before the host had heard of the agents already ordered for it. The host left the ones too many out, and their slots stood still for up to 20 minutes while other computers had room. Agents on their way now count as places taken.

## 0.7.141 — 2026-12-25

### Added

- **A handoff given to a session gets from "Fixing" to "Fixed".** Only a runner's job could say a fix was ready, so one given to a session stayed "being fixed" until it was closed. The session says it now (axor-wrap 0.5.101, `handoff_fixed`), with what it changed and the pull request; its merge on GitHub moves the handoff on. You can say it too: "It is fixed" while it is being fixed, "It works" or "Still broken" after the deploy.
- **After the deploy the production agent's own runs settle it.** When the calls that failed in the run handed over all work in a new run, the handoff is Fixed, with a link to that run; when one fails with the same error, it reopens. It waited for an answer most agents have no code to give.

### Fixed

- **A link to a step of a run opens that step.** On a slow device it could stay on the first one: the page's address said "step 1" for a moment while it opened.
- **"Get Team" waits until it is known who pays.** Clicked before the plane had answered, it led a signed-in owner to the sign-in page instead of the checkout.

## 0.7.140 — 2026-12-25

### Fixed

- **A run handed to the coding agents is named by what it failed with**, and each failed step carries its error. It was titled "live" and said "error": the fixing agent had nothing to go on, and an agent's different failures counted as one.

## 0.7.139 — 2026-12-25

### Added

- **A production agent's failed step says what it failed with**, under the step and on the Inbox's card; a long text unfolds. It said "error" and nothing more. Needs axor-wrap 0.5.100 in the agent.

### Fixed

- **An agent's "health check" opens that agent's check.** It opened a page that began with the coding agents' setup, the production agents below it. The agents to pick there are production ones, without the coding sessions.
- **A real agent's run shows no greyed-out Inject and "test next run"**: they are for a test copy of the agent, and a line says so and how to start one. On a phone they read as broken.

## 0.7.138 — 2026-12-25

### Added

- **An agent whose calls fail says so.** The Fleet's row, the agent's runs, the run's page and the last 24 hours count the calls that failed ("3 of 3 failed"); such an agent read "done · 3 calls" like a healthy one. A production agent that makes the same call five times or more and it fails every time is listed in the Inbox and Incidents, until the call works. A coding session's failed commands are its ordinary work and are not counted.

### Changed

- **"0 made-up claims" is not shown.** Most answers are not checked, and the zero read as if they were. The count shows once there is one.

## 0.7.137 — 2026-12-25

### Added

- **How many agents a swarm runs at once** is a setting of the factory: as many as fit the computer unless said. A swarm goes from one shared checkpoint to the next, so the number of parts is no longer a setting. An issue's page shows how many pieces are in work. A swarm built by hand starts with five agents. Needs the axor-wrap released with it.

### Fixed

- **New session offers the folders you started agents in**, the last used first, a folder that is no repository too. It offered where an agent went with `cd` and the scratch folders of a swarm's own agents, and not the folder the session was started from (needs axor-wrap 0.5.99).

## 0.7.136 — 2026-12-23

### Fixed

- **The chat's model and effort say what the session has.** The model was named from a list written here (Opus 5.6 read "Opus 5.5"); it is named from the id the machine sends, and the list offers each family's newest. The effort the session took, or Claude Code's setting, is shown (axor-wrap 0.5.95).

## 0.7.135 — 2026-12-23

### Added

- **The factory works on a repository in any language.** Nobody names the check any more: left to it, your computer finds how the repository is checked (npm, Maven, Gradle, dotnet, Cargo, Go, Composer, or what its docs and CI say) and takes only a command it saw pass. The repository's row shows which. A check may get its dependencies first: `npm ci :: npm test`. Needs axor-wrap 0.5.94 on the laptop.

## 0.7.134 — 2026-12-23

### Changed

- **Three plans and one price.** Free, Team and Enterprise replace the six before. Team is $30 a month for each developer whose agents ran and for each production agent, from the first one, with no base, and has everything Coding, Business, Team and Security had: agent families together, any number of runners, team memory, single sign-on, SCIM, who may, the full audit trail, scheduled regression tests, alert routing. A license for a former plan still works and reads as Team. Runs are kept 90 days on Team.
- **The pricing page is one page.** What Team costs for your developers and agents, three plans, and only what ships: the "planned" items are gone.
- **`VITE_PADDLE_PRICE` replaces `VITE_PADDLE_PRICES`** in the frontend build: one plan is sold by card, one price id. Unset, Team's button is an e-mail. `POST /v1/license/plan` is gone: there is no second card plan to move to.
- **The landing and the README say what Axor is for:** your team's agents, from the IDE to production; run them freely, stay in control. Swarms, factories and Qwen Code are on them.

### Added

- **The check of a repository is picked, not typed.** The factory's and a swarm's form fill in the command that can test it and list the others your computer found, each with whose Python it runs under. Needs axor-wrap 0.5.93 on the laptop.

## 0.7.133 — 2026-12-23

### Fixed

- **A handoff can be closed at any step.** One given to a session that never fixed it stayed "being fixed" for good, with nothing to close it; "Close it — nobody fixes it" is on it now.
- **A run is handed over again after its handoff was closed.** The closed one took the same failure in, so the hand-over opened the old handoff and no new one could be made.
- **A run with refused calls or a lie is handed to the coding agents from the agent's page.** The run's row has the button; on the run's own page it is a button, not a small link at its foot.

## 0.7.132 — 2026-12-23

### Added

- **The factory has a board.** What waits for you, what is in work, what came back to its agent and why, open pull requests with their CI, what is finished, checkpoints and tokens; each issue has its own page with everything that happened. Files that misled agents are named (axor-sentinel's rule P5). Needs axor-wrap 0.5.92 on the laptop.
- **The factory can be paused, and an issue stopped or tried again**, from the page and without a signature.
- **A factory's settings per repository**: agents and models for writing, reviewing and deciding, ceilings of tokens an issue and a day, issues at once, rounds, when it asks you, checkpoints, the branch and drafts, whose label counts, hours, house rules.

## 0.7.131 — 2026-12-22

### Fixed

- **Replay's agent picker on the production side, and Context health's, leave out the coding sessions' clutter.** Replay listed every developer's coding session among the production agents; Context health listed each session's subagents, hundreds of them.
- **"The license expires in N days" opens the plan on the hosted plane.** It opened the top of Settings, which has no license there.

## 0.7.130 — 2026-12-22

### Changed

- **The factory decides by itself how an issue is worked on.** By default an agent reads the issue and the code first and picks one agent, a tree or a swarm; a big issue is split into parts. The labels `axor:single`, `axor:tree` and `axor:swarm` still say it instead. Needs axor-wrap 0.5.90 on the laptop, which also checks the work at checkpoints along the way.
- A program's text takes up to 24,000 characters (axor-core 0.13.14).

## 0.7.129 — 2026-12-22

### Fixed

- **Chaos tests and Data across sessions offer production agents only.** Every coding session that ever ran, and each of its subagents, was listed to break a tool on and to pick in Data across sessions — hundreds of them, none a test bench, none reporting there.

## 0.7.128 — 2026-12-22

### Added

- **Factory: label a GitHub issue, get a pull request ready to merge.** A tab next to Sessions. Turn a repository on once, signed: say the check and how its issues are usually worked on (one agent, a tree or a swarm); a label on an issue says otherwise for that one. Your laptop then leads each labelled issue by itself, sends a red CI and your comments back to the agent, and leaves merging to you. An issue that waits for you says why, here, on your phone and on the issue. Needs axor-wrap 0.5.89 on the laptop, with `gh` signed in.

### Fixed

- An agent's question to its owner is shown whole on the work's page, and a phone is told that it is a question.
- Work that stopped can be started again from its page, with the form filled in.

## 0.7.127 — 2026-12-22

### Changed

- **Swarms are readable on a phone.** Sessions has one Swarms list: what each builds, where, and its state. The work's page has a short title with the whole task folded, the state, Stop, the parts with why one went back, and the button for the pull request. Rows of agents no longer lie over each other, and most of the jargon is gone.
- **New swarm fills itself.** Say what to build, pick a repository your computer serves, give the check. The name is made from the task, and the check is remembered for each repository on that device. Parts, hidden checks, lanes and JSON are optional.
- `GET /v1/programs` also gives `rows`: each program's repository, parts and state.

### Fixed

- An iPhone home-screen app that reports no top inset no longer has its clock over the page.
- The last checks before a pull request can be asked for again when the computer went away during them.

## 0.7.126 — 2026-12-22

### Added

- **A swarm of agents builds a feature, from the console or a phone.** Sessions → New swarm: say what to build, split it into parts, name the check each change must pass and which agent runs. Your laptop shows what it will sign, and signs it when you say yes on the paired phone; the plane holds no key. The program's page shows what is in, what went back and why, and stops it. When all of it is in, a second signature runs every check again and opens the pull request. Needs axor-wrap 0.5.87 on the laptop, with `bubblewrap` and `socat` on Linux, and `axor-wrap keys init` once.
- **Your devices are told** when a program is done, when a part ran out of attempts, and when its pull request opened or did not.

### Fixed

- A filled form no longer empties when the window's width changes, as when a phone is turned.

## 0.7.125 — 2026-12-22

### Fixed

- **On a phone an agent's page is that agent's alone.** Opened from Home, its panel stood above the whole Fleet — the counts, the activity, every agent — a scroll away; "← all agents" goes back to them.

## 0.7.124 — 2026-12-22

### Fixed

- **Fleet keeps to the production agents.** "N coding agents not shown" turned "show everything" on for good: every coding session was listed, counted and in Recent activity among the production agents, and a phone had no switch to turn it off. The link opens Sessions → Team, where the coding agents are; on a phone "show everything" no longer applies to Fleet, as it does not to the menu.

## 0.7.123 — 2026-12-22

### Fixed

- **A run handed to the coding agents says what each step did.** A step read only its kind ("tool_call", "tool_result") — its tool, arguments, the boundary's verdict and reason are in the traced event's payload and were not read. The handoff is titled by what went wrong ("Bash refused: …"), not by the scenario's name ("live").

## 0.7.122 — 2026-12-22

### Fixed

- **The model and effort pickers sit above the message box**, not under it where a thumb aiming at the box hit them. **A handoff's Inbox card has one button**: its "Details" opened the same page.

## 0.7.121 — 2026-12-22

### Fixed

- **Fleet's map draws only who delegates to or talks with whom.** Every node the plane ever traced was drawn too, a row of tiny dots with no lines; agents that delegate to no one have no map at all, and the graph switch is not offered.

### Added

- **The Inbox names a repository that switches its agents' hooks off.** Such a file (`disableAllHooks` in `.claude/settings.json`, `[features] hooks = false` in `.codex/config.toml`, …) turns Axor off too for a session started from an IDE or a desktop app. The card says which repository, on which machine, in which file, and goes once the setting does; it is not counted. Machines report it from axor-wrap 0.5.86, which also keeps the hooks on in every session Axor itself starts.

## 0.7.120 — 2026-12-22

### Added

- **A Claude Code session's model and effort are picked from its chat.** Two small pickers under the message box send Claude Code's own `/model` and `/effort`, as typed on the laptop: they apply at once and are kept as its default for new sessions. The chat shows the command and what Claude Code said back (axor-wrap 0.5.85).

## 0.7.119 — 2026-12-22

### Fixed

- **Handoffs have no list page of their own any more.** They wait in the Inbox (and on Home) as before; the old list, with the personal-data fields under it, was a page with no tab that back led to. The fields that never leave production are set in Settings → Security.

## 0.7.118 — 2026-12-21

### Fixed

- **Back from a handoff leads where it was opened.** From the Inbox's card it led to the list of every handoff, a page with no tab of its own.

## 0.7.117 — 2026-12-21

### Fixed

- **Giving a handoff to a session lists the sessions at work now.** The list held every coding session that ever reported, in no order; it now holds those active in the last day, the latest first, named as Sessions names them, with their repository.

## 0.7.116 — 2026-12-21

### Fixed

- **Fleet stops offering the examples once your own agents report.** "Try more examples" sat under a real fleet; a demo agent started there still counts as none of your own.

## 0.7.115 — 2026-12-21

### Fixed

- **A production agent on Home opens its own page.** A tap on one led to the whole fleet.

## 0.7.114 — 2026-12-21

### Fixed

- **Copying text no longer swipes the screen away.** A swipe right goes back, and it went back too while text was being selected to copy: a selection's handle dragged right, or a long press that moved. Now neither is a swipe.

### Changed

- **Home for both coding and production agents has the ways to shared work.** Team runners and Pair coding are on it, as on coding's Home, in place of a Governance block that only repeated the menu's.

## 0.7.113 — 2026-12-21

### Changed

- **A phone's account menu is the account, its settings and the connection.** "show everything" and the sections beyond the chosen agents (Fleet for a coding workspace) are the desktop's; a phone shows its journey's sections alone, even after a desktop asked for everything.
- **The Sessions list says a machine's name and whether it is on, nothing else.** Its paired devices, what each may do, "view only" and "remove" moved to Settings → Machines.

### Fixed

- **A link on the laptop's screen can be copied from a phone.** The terminal breaks a long link (a sign-in's, say) over several lines and the screen is redrawn every few seconds, so a finger's selection took everything around it. The links on the screen are now listed above it, joined again, each with Copy.
- **Production lists production agents, in Fleet and on Home.** A tree run's agents report under axor-core's own node ids (`node_…`) and are tied to the run only when it ends; on 2026-12-08 their profiles failed too (axor-wrap's provider slip, fixed that day), and dozens were listed as production agents. A node like that, with no profile and no traced parent, is on neither side now ("show everything" still lists it). Home's Production also listed coding sessions whose profile never came (`claude-code-…`): it takes them by their id, as Fleet does.

## 0.7.112 — 2026-12-20

### Changed

- **Whoever may use the team's runners chats with their agents.** One permission (workspace → who may) covers both jobs and chats: a teammate opens New session, picks the runner and writes, from any device, with nothing to pair; take the permission away and the chat goes with it. Before, only the person who added the runner could. Everyone with the permission sees the runner's sessions, and a message says who wrote it. Needs axor-wrap 0.5.81 on the runner.

## 0.7.111 — 2026-12-20

### Added

- **Chat with an agent on a team runner, with nothing to pair.** Whoever adds a runner starts a session on it from New session and writes to it, as on a laptop. The install command already names their devices: this one, and those paired with their laptops that are on. The runner's sessions are end-to-end encrypted like a laptop's. Needs axor-wrap 0.5.80 and, on a server, `tmux`.

### Fixed

- **One runner's key cannot report for another runner.** Both are the team's, and the plane checked only that.

## 0.7.110 — 2026-12-20

### Fixed

- **A deploy removes the images of old releases.** Each release left two on the server and nothing took them away, until its disk was nearly full. The running release and the three before it stay, for a rollback (`deploy/prod/prune-images.sh`).
- **Team memory remembers the check, not the shell line it was in.** Any line with a runner's name in it was offered to the whole team — `ps | grep pytest`, a `pip install` in a scratch folder. Now only the command that ran the tests, lint, typecheck or build is kept, without the `cd` into one machine's folder, the pipes and what followed; runs on one file or one test are not. What was learned the old way goes by itself, except what a person turned on or off.
- A failing test no longer counts as "the command stopped working", and "passed in 0 sessions" says how many it was.

## 0.7.109 — 2026-12-20

### Changed

- **Skills is a page of its own.** It left Governance's tabs: it opens from Team knowledge on Home (there now for a workspace with both kinds of agents too) and has a way back. How many shared skills wait to be turned on is said there.

### Fixed

- **Home and Skills say the same number.** Home counted only what was shared with the team, so "0 shared skills" opened a page listing the laptop's own ten. Both now say "10 on <laptop> · none shared".
- **A pair sees the agent's answers whole.** An answer was cut at 2,000 characters in the pair's chat, with nothing saying so.
- A pair's chat adds a picture with the same paperclip as a session's chat.

## 0.7.108 — 2026-12-19

### Changed

- **Read on one device, read on all.** What a person has seen of their sessions is kept with their account, not in each browser: a chat opened on the laptop takes the dot off the list, and the session off the Inbox's Finished, on the phone at once.

### Added

- **A message typed and not sent yet stays.** Leaving the chat, a reload or the phone closing the app no longer empties the box, in a session's chat and in a pair's. Each chat has its own draft; it is kept on the device (messages to a session are encrypted end to end) and goes when it is sent or on signing out. Attached files are not kept.

## 0.7.107 — 2026-12-19

### Added

- **The session list marks what finished and was not opened yet.** A dot on the session, like an unread message, from the moment its agent finishes a task until its chat is opened on this device or it is marked seen in the Inbox; it comes back when the agent finishes again.

## 0.7.106 — 2026-12-19

### Changed

- **Team memory lists only what was learned, and can be tidied.** Every folder a session ever ran in was a button there, hundreds of temporary ones among them. Now a repository is listed once something is remembered in it, the one worked in last first, behind one switcher with a search. An item, a repository or several at once can be deleted (asked first, and in the audit trail); what passes in a session again is learned again. "Add a note" is at the top and takes any repository.

## 0.7.105 — 2026-12-19

### Fixed

- **Pause, Share and pairing act on the session itself, not on an old record of it.** A session that had reported under Windows' name before its WSL had one of its own has two records, and the first was taken: the silent one. The pair opened on it stayed empty. The one under the machine's own name is taken now.

## 0.7.104 — 2026-12-19

### Added

- **Pictures in a pair session.** Up to four a note, picked or pasted, shown in the chat and given to the agent as files. The app makes each a JPEG under 900 KB; the plane keeps them for a week, 40 a pair. `POST /v1/pair/{token}/images`, `GET /v1/pair/{token}/images/{id}`, `GET /v1/coding/notes/{node}/images/{id}`. The agent gets them with axor-wrap 0.5.74.
- **Trust a guest from the chat itself**, beside "end pairing"; it was only on the list of pairs. The guest sees it under the field.

### Fixed

- **A pair session has its history.** The chat took the session's last 200 events, and an open session's are nearly all heartbeats. Only what it shows is counted now, and "show earlier" goes back to the start. New steps no longer pull down someone who reads up.
- **Sessions are named in Pair sessions**, by what they work on, with the agent and the machine under it. Subagents are not offered.

## 0.7.103 — 2026-12-19

### Removed

- **The bell.** It kept copies of the plane's pushes and said what the Inbox says already. What only it had is in the Inbox now, under "To look at": your machine went quiet, a production agent stopped reporting, MCP servers whose changed tools wait for approval, a license about to end. These are read from how things are now, so a card goes by itself once the laptop is back. Pushes are as before. `GET /v1/notices` and `POST /v1/notices/seen` are gone, and the `notices` table with them.

### Fixed

- **Fewer false "deleted or wiped something".** A temporary folder named through a variable (`d=/tmp/x; rm -rf $d`), a file the same line wrote a moment before (`… > own.conf; run own.conf; rm -f own.conf`) and the `-f` of the command after a `git push` are no deletion or force push.

### Changed

- **The laptop's screen moved from a Terminal tab into a session's ⋯.** "Show the laptop's screen" is there only when there is a screen to show. It has the keys a dialog takes again (Esc, Enter, Tab, ⇧Tab, arrows, 1–3, Ctrl‑C). When a session asks and no card says what, the chat offers to open it; so does a question with several answers and no Submit.

### Fixed

- **Page up and Page down reach a laptop that is not sealed.** The plane refused both keys in a command sent in the clear.

## 0.7.102 — 2026-12-18

### Added

- **Trust a guest from outside the team, by name.** A pair opened to people outside the team gave every guest's note to the agent as outside text, so one note tainted the session and the pair could do nothing in it. In Pair sessions, Your open pairs, the developer now marks a guest who joined as trusted (`POST /v1/pair/{token}/trust`): that guest's notes reach the agent as a teammate's, without taint. Anyone else with the link stays outside; trust can be taken back.

## 0.7.101 — 2026-12-18

### Fixed

- **A pair's note reaches a session whose turn is over.** A note waited "for the agent's next step", and an idle session takes none until someone types in it. The laptop now asks the plane which of its idle sessions have a note waiting (`POST /v1/remote/hosts/{machine}/notes-waiting`, ids only, never the text) and starts the turn itself (axor-wrap 0.5.72); the agent's prompt hook gives it the notes as at any step.

## 0.7.100 — 2026-12-18

### Fixed

- **A reset link opens a page of its own.** The new password was a dialog over whatever screen read the link, and it closed by itself when that screen was drawn again (a phone's layout for a desk's, the sign-in screen for the app's). The link now opens #/reset, a page like sign-in's, signed in or out; after the new password, log in goes on to sign in and back where the link was asked for.

## 0.7.99 — 2026-12-18

### Changed

- **Share on a session pairs that session right there.** It asks who to invite, starts pairing on it and opens its pair with the invitation link; a pair already open on the session is where Share goes.

### Fixed

- **Fleet's production side lists production agents only.** A coding session's subagents, a tree's steps and a laptop's recipe drafts are gone from it, and its counts (running, live, runs in the last 24h) no longer include the coding side.

## 0.7.98 — 2026-12-17

### Fixed

- **A tab with no session of its own starts a guest again.** The copy kept on disk wrote the guest list as `""`; a new Safari tab (or one whose session storage was cleared) read it and "continue as a guest" failed with `guestTokens.filter is not a function`. A list stays a list on disk.

## 0.7.97 — 2026-12-17

### Changed

- **Settings keeps only the workspace's own.** MCP (what to do with a changed tool, and the servers) is on Governance → Policy; your machines' accounts and the team's runners are in Sessions.
- **One way to each page.** The phone's account menu is you and the workspace: who you are, the workspace, Settings, the connection and show everything. Governance's and Sessions' pages stay on their own tabs.
- **Governance: Incidents right after Policy**, with its count, and the row of pages scrolls to the open one.
- **Share with a teammate from a session's ⋯.** It opens Pair with that session picked.
- **Pair offers every session open on the laptop**, not only one that made a tool call in the last 30 seconds.
- **Home shows a run only while it is queued or running.** Finished ones stay on their own pages (Skill evals, Trees).
- **A run on your own machine is My work**, private; a run on a team runner stays in Shared work, named by host.

### Fixed

- **Session chat: your messages stay on the right** once the transcript has them; they jumped to the left.
- **The app's icon by a new address**, so a phone that keeps an installed app's icon fetches the kit's.
- **Inbox: a finished session's seen button stays a circle on a phone.**
- **CI keeps a failed e2e test's trace and screenshot.**

## 0.7.96 — 2026-12-17

### Changed

- **Coding, Production and Both, each with its own screens.** The mode switch is always there (under the workspace in the sidebar, under the header on a phone). Coding's Home: my work, shared work, team runners, pair coding. Production's: agents online, what needs attention, incidents, pending handoffs, the fleet. Both: the two side by side. Each mode shows only what it has: production lists no pair sessions, no runners and no coding seats; Settings → Who may shows the lines of the mode in view (Show everything brings back the rest).
- **More screens on the design kit:** the phone's bottom bar and menu, Sessions, a session's header and tabs, Governance (section head, pills on a phone, the coding policy with its rules and allowed repositories), Fleet, Pair coding and Settings.
- **The first visit opens on the kit's welcome**, compact on a phone so the ways in stay on the first screen.
- **Team runners on Home for every member** who may use them, not only admins.

### Fixed

- **The bell's panel fits a phone's screen**; it went 360px off the left edge.
- **The example pair is not listed** as the person's own shared work.
- **Allowed repositories** are said to be held from axor-wrap 0.5.66 (not 0.5.62).

## 0.7.95 — 2026-12-17

### Changed

- **The plane on the AXOR design kit**, on a desk and on a phone: the kit's
  tokens and type scale, a top bar with search and a bell, section tabs, and a
  bottom bar on a phone. Home, Inbox, Sessions, Pair, Fleet, Governance,
  Settings and the phone's onboarding are redrawn.

### Added

- **Notices** behind the bell, **search** across sessions, runs, skills and
  memory, and the **workspace switcher**.
- **A team's allowed repositories**, with a `repo` incident when a session
  works outside them; axor-wrap enforces the list from the release that ships
  it, older machines ignore it and the screen says so.
- **Team runners** in New session, and "Run on a runner"; Runners sits under
  Sessions.

## 0.7.94 — 2026-12-16

### Added

- **Swarms and their route of gates, as example screens** (docs/ui-swarm-route-v0.1.md). The plane does not run swarms yet: Agents lists example swarm runs (hideable), and every screen says it is an example and that nothing done there leaves the device.
  - **The run:** the route as stations — a passed gate is a dot with a name, the leg in flight is half-filled, a gate with a problem gets its one line (an agent said passed and the check says no; done but a node does not know; off course; a shared wrong belief and where it came from; not checked, which never counts as passed). On a phone the route runs top to bottom.
  - **A gate's card:** what the world showed (with a link to Replay) beside what the agents understand (question × node, a clean copy's answer beside an ambiguous one), the conclusion, what was done on its own, the gate summary passed on. "Find the cause" lists the context pieces to cut; the operator's own configuration cannot be cut.
  - **Variants** of the leg in flight, a dropped one folded into its reason; a node shows only what differs from normal: its attempt, stop phases, its lease, another machine, another developer's seat, a file shared with another node.
  - **Actions** ask for a reason and mark the run "with a person's hand". A stop not confirmed by every node is said, never shown as stopped.
  - **The route builder** (New swarm): a template, the lead's draft (each gate accepted by hand, no questions to the agents) or from scratch; a gate checks the world from a menu and may ask the agents typed questions they never see. "Check the route" flags a gate that holds before the start, a gate with no world check, a question the task shows, a budget above the Policy's ceiling. A phone starts from a template only.
  - **The report** (spent per leg, spent on dropped work, what the checks cost) and **the comparison** (one agent / a swarm / a swarm with a route), which gives no conclusion under 20 tasks a way and says so when the route costs more.
  - **The Inbox** shows a swarm's decisions once an example run was opened: a lead's route change says when the lead read outside content.

## 0.7.93 — 2026-12-16

### Added

- **An outside-text flag says where the context turned.** A session whose
  context became outside text — one web search, one fetched page — is flagged
  for every later compound shell line, for hours. The incident now names the
  session's first answer labelled outside: when, which tool, its source and what
  it was.

### Fixed

- **The no-network page comes back with the network.** Its one reload on the
  online event could still be answered offline; it now also asks the network
  every few seconds.

## 0.7.92 — 2026-12-16

### Fixed

- **A new agent's first reports no longer fail.** A subagent's first telemetry
  posts arrive together; the plane read the node's row, then inserted it, and the
  second insert failed on the key with a 500. The write is now one upsert.

## 0.7.91 — 2026-12-16

- A question of many choices has a Submit button on the phone (with axor-wrap 0.5.60), instead of only the raw keys.
- An answer to a session's question goes through a plane that restarts: it is sent again while the plane answers 502/503, and the plane answers 503, not 403, to a device's command while the laptop has not yet said its devices since the restart.

## 0.7.90 — 2026-12-16

- The phone no longer freezes on coming back to the app or in an open chat: the frames a page of the feed brings are applied in one render instead of one each (600 frames: 16.5 s and 304 renders before, 2.8 s and one after), and the open chat is written to the phone's store at most every 15 s and when the app goes to the background, not after every laptop round.

## 0.7.89 — 2026-12-16

- The installed app opened with no internet shows the no-network page instead of a blank white screen: a page load the network hangs on gives way after 8 s, the page is dark from the first paint and says so when the app's code does not arrive, and the app loads again by itself when the network is back.

## 0.7.88 — 2026-12-16

### Fixed

- **A "sent" bubble no longer stays for good.** A message the laptop typed was settled only when the chat showed its exact words; when the session got them in other words (typed twice in one, or queued while the agent worked and taken with another), the bubble stayed "sent" forever. Once the laptop has said it typed it, the person's next message in the chat after it settles it.

## 0.7.87 — 2026-12-16

### Fixed

- **A table in an agent's reply reads as a table.** The chat showed its Markdown as rows of pipes and dashes; it is now a table, whose columns of sentences get room and which scrolls sideways in its own box on a phone.
- **The Terminal view reads up a full-screen agent.** Claude Code draws on the terminal's alternate screen, which keeps no scrollback: the view showed the last screenful only. Two buttons page the agent's own view up and down (needs axor-wrap 0.5.56).

## 0.7.86 — 2026-12-15

### Added

- **The chat is easier to use on a phone.** A button takes a chat read far up back to the newest. An agent's reply copies with a tap, and so does a code block in it alone. A file a reply names in `code` (`out/report.pdf`) downloads from the laptop with a tap — on an iPhone into the share sheet, to save to Files (needs axor-wrap 0.5.52).

### Fixed

- **The message box.** It grows with what is typed, up to 40% of what the keyboard leaves, instead of one scrolling line; with the keyboard up it sits right on it, not a thumb above; its text is 16px, so iOS no longer zooms the page and shifts it sideways when it is tapped.

## 0.7.85 — 2026-12-15

### Fixed

- **A notification opens the session on an app kept open since an earlier version.** A phone keeps the home-screen app in memory for hours; a notification then opened a screen of the code loaded before the last deployment (a session's push opened the laptop's list of sessions). Back on screen, the app asks for the page and loads again, at the same screen, when a deployment came since.

## 0.7.84 — 2026-12-14

### Fixed

- **Incidents load faster.** Each load read again what each of the last ~5000 calls did (4 of its 4.5 seconds on a real workspace); a call already read is not read again — 1.7 s now, and the Inbox, which counts the same incidents, with it.

## 0.7.83 — 2026-12-14

### Fixed

- **A "finished its task" push opens that session.** When the phone could not open the laptop's sealed half of a push, the push opened the machine's page — a list of every session there — instead of the one it was about. The plane now carries the laptop's tag of the session (a hash of machine and session, which it already had) in the link, and the phone opens the session that matches it.

## 0.7.79 — 2026-12-14

## 0.7.82 — 2026-12-14

### Fixed

- **The app's files are gzipped on the plane too.** 0.7.81 compressed them only for a browser that reached nginx directly: behind the plane's Caddy (which says `Via`), nginx gzips nothing by default, so they still went out whole.
- **The app starts on less.** The screens off the way from a notification to a chat (agents, replays, chaos tests, the config builder, skills, team memory, pricing, policy…) load when opened: the app's first file is a quarter smaller (1.33 MB to 1.0 MB).

## 0.7.81 — 2026-12-14

### Fixed

- **The app opens faster from a notification.** Its 1.3 MB of JavaScript went out uncompressed and with no caching headers, so a phone opening the app from a push checked it again, or loaded it whole. Its files (named by their content) are now kept for good and sent gzipped — about a third on the wire; the page itself is checked on every load, so a deployment's new files are picked up.

## 0.7.80 — 2026-12-14

### Fixed

- **A phone holds an operator key, as a computer does.** It made none ("make operator keys on your computer"), so on a phone a signature was out of reach: a new tool address, a policy for laptops it is not paired with, an Allow once on an agent of no paired laptop. Settings → workspace → operator keys makes one on a phone, and every "make this browser's operator key and …" button is there too.

## 0.7.79 — 2026-12-14

### Fixed

- **The policy saved on a phone reaches the laptops it is paired with.** A phone makes no operator key, so a save there was never signed, and laptops that take only a signed or approved policy kept the old one: "only record" was saved and shown, and the laptop kept refusing. A paired phone is the laptop's trusted device: a save there applies the policy on every laptop it controls, sealed, and Policy opened there applies what stands — no **Approve on …** button, no "sign it on your computer".

## 0.7.78 — 2026-12-14

### Added

- **Add a refused call to the rules from its card.** Allow once let the same thing through once, and the next time it was asked again. The card now offers "Always allow sending to this host…" (or "trust pages from this site", "this path", "this command"), with the value editable first, a `*` for a wildcard. It goes on Policy → Exceptions or Trusted sources, audited like any exception, and every open ask it covers leaves the Inbox. A secret, root, a download run and the agent's own guard are still allowed once at most. Only whoever may grant exceptions sees it. On Policy, an exception can now be edited in place as well as removed.

### Fixed

- **A message sent while the plane restarts goes through, once.** A deploy keeps the plane away for half a minute (its proxy answers 502); a message sent then failed, and its retry typed the same words a second time on the laptop ("revert later?revert later?"). The phone now says it again by itself for up to 90 seconds while the plane is away, and each message carries the bubble's own id (`mid`), the same on every try: the laptop (axor-wrap 0.5.42 and later) types a `mid` once.

## 0.7.77 — 2026-12-14

### Fixed

- **A coding session's own edits and commands are no incident.** Its agent edits, commits and pushes all day with outside text somewhere in its context, and the laptop's sidecar already judged each call: "ran a command built from outside text", "changed files as outside text said" and its own `git push` rang the phone for every one. In a coding session (and its subagents) only a deletion is now flagged, and outside text sent out by a send tool, `curl`, `scp` or the like.

## 0.7.76 — 2026-12-14

### Fixed

- **A command that only reads is no incident.** "Ran a command built from outside text" was raised for any shell line whose arguments carried something a tool's answer had named — a repository path in `cd …; git ls-tree … | grep … | head` read as a command outside text chose. A line that only reads, finds and prints (`git log/show/diff/ls-tree/status`, `grep`, `head`, `cat`, `ls`, `find` without `-exec`/`-delete`, `sed -n`), writes nowhere but `/dev/null` and builds no command from other text (`$(…)`, backticks, `xargs`) is now not flagged.
- **Fewer false "deleted or wiped something" and "sent out" incidents.** Read against two weeks of a real workspace's incidents: an `rm` inside `node_modules/…` or a build folder, or of a temp folder's scratch (`/tmp/…`, `AppData/Local/Temp/…`); `rm -rf` written in a heredoc to a file or into a commit message; an agent dropping its own scheduled check-in (`CronDelete`); a file sent to the person themselves (`SendUserFile`) or a message to a fellow agent — none is flagged now. A heredoc fed to a shell (`bash <<EOF`, `cat <<EOF | sh`) is read as commands, and its `rm -rf` now is flagged where it was missed.

## 0.7.75 — 2026-12-14

### Fixed

- **A machine's page lists its sessions.** It said "2 sessions there — pick one on the left": on a phone there is no left, and a "finished its task" push lands there when the phone cannot open the laptop's own link. It now lists them, the one that finished last first, each with what it did last ("finished 13:41", "working"), one tap to open.

## 0.7.74 — 2026-12-14

### Fixed

- **On a coding menu, a push about an agent opens its session.** Level and heat pushes link to the agent's page, which a coding menu has no way to — it now opens the session that agent is, at its Activity tab (what needs a look, its runs).

## 0.7.73 — 2026-12-14

### Fixed

- **An ask allowed through the phone's pairing leaves the Inbox.** The phone let the call through on the laptop and never told the plane: the ask stayed, and a second tap said "no refused call like this waits" — the call had already passed. The plane is now told (`answer: "allowed"`).
- **An ask whose call waits no more leaves the Inbox.** A refused call waits seconds on the laptop, yet its ask stayed a day: Allow once then said "no refused call like this waits" every time, and the card stayed. Now the laptop's answer takes the ask off (`answer: "gone"`), and the Inbox keeps asks an hour, not a day.

## 0.7.72 — 2026-12-14

### Fixed

- **A paused session keeps its Resume.** Held, the agent ends its turn and the laptop says "done": the session's screen hid Pause/Resume for a done session, so nothing there let it go on.
- **A run's screen pauses and resumes through the phone's pairing.** It sent only the operator's signed command, so on a phone (no operator key) Pause and Resume failed with "make an operator key"; it also showed "running" while the phone held the agent.

## 0.7.71 — 2026-12-13

### Added

- **Approve the team's policy on your laptop from a paired phone.** On Policy, a change not signed yet shows "Approve on <laptop>" for the laptops this phone controls: the policy as it stands goes to each sealed, and the laptop takes it as if signed (axor-wrap 0.5.35). Laptops it does not control still wait for a signature.

## 0.7.70 — 2026-12-13

### Fixed

- **Policy on a phone says to sign it on the computer.** It told to make an operator key "in this browser", which a phone cannot (Settings says to make keys on your computer); now it says to open Policy in the browser that holds the key.

## 0.7.69 — 2026-12-13

### Changed

- **Recipes on the free plan: one agent family, said where it matters.** The free plan runs one family per tree: in New session a two-family recipe is listed locked, with why and "See plans"; a recipe's steps share one agent, picked once (models per step stay). Recipes marks the paid plan's recipes and says so in the editor when a recipe's steps mix families.

## 0.7.68 — 2026-12-12

### Fixed

- **The chat follows new messages again after it was touched.** Grown under a held finger, the chat read as scrolled up and stopped following for good. Now only scrolling up lets go of the bottom, reaching it takes it again, and once the finger is off and the glide over, the chat catches up by itself.

## 0.7.67 — 2026-12-12

### Changed

- **New session: the account stays, and each recipe step is picked.** An account picked before the folder stays picked (only another machine or agent resets it). A picked recipe lists its steps, each with its agent, model and — on a laptop that can run a step on its own account — account: Fable plans, Opus builds, Sonnet reviews; or Codex reviews Claude Code's work. The plane checks a step's account is one of that machine's, of that agent, not turned off by policy, and says so in words when the laptop cannot do it yet. "Claude builds, Codex reviews" reads "one family builds, another reviews".

## 0.7.66 — 2026-12-12

### Fixed

- **An opened session scrolls at once.** While its history came in (10–30 s), every part set the chat back to its bottom, under the finger: it would not scroll until all was in. A finger on the chat, or its flick still gliding, is now left alone.

## 0.7.65 — 2026-12-12

### Changed

- **Interactions answer the finger.** Buttons give a little under a press (no grey tap flash, no double-tap-zoom wait, a focus ring for keys only); a finished Inbox card follows a swipe and slides off, or springs back; back by swipe slides the chat away; the More sheet rises, dialogs fade in, an opened session comes in from the right; Pause and Stop show they are on their way. Reduced motion turns it all off.

## 0.7.64 — 2026-12-12

### Added

- **Settings → MCP tools.** What happens when an MCP server changes a tool after you started using it: lock it until you approve the change (the default) or only tell you. The page lists the servers your agents and laptops use, with the changes waiting. A laptop's approval goes to it sealed from your paired device. `GET/PUT /v1/mcp/settings` (`changed_tools`: `lock` | `notify`; a laptop's key reads it, an owner or admin sets it).

## 0.7.63 — 2026-12-12

### Fixed

- **A session's header on a phone: where it runs no longer runs under its state and Pause.** A long machine name is cut with "…".

## 0.7.62 — 2026-12-12

### Changed

- **Replay's tool is picked, not typed.** A list of the tools the agents called, the most called first, on its own line (it was pushed beside the agent and cut off).

### Fixed

- **`grep "rm -rf"` and `sed 's|rm -rf a|rm -rf b|'` are not "deleted or wiped".** A part of a shell line that only reads or prints text (grep, sed, echo, awk…) is left out of the check for deleting commands; `… | xargs rm -rf`, `psql -c "DROP TABLE …"`, `bash -c 'rm -rf …'` still count.

## 0.7.61 — 2026-12-12

### Changed

- **Replay's agent picker names sessions.** It listed node ids (`claude-code-KOMPUTER-12f16a05.general-purpose-6fed8f6e`); each is now what it works on and where ("plan the swarm · KOMPUTER (WSL)"), the newest first, and a session's subagents are not listed apart — picking the session finds their steps too. Found steps name their agent the same way.

## 0.7.60 — 2026-12-12

### Fixed

- **`rm -rf .venv` is not "deleted or wiped something".** Removing what a build or a tool makes again by itself (`.venv`, `node_modules`, `dist`, `build`, `target`, caches) loses nothing and is no incident; an `rm` of anything else beside them still is.
- **A session named by a file sent with `@` reads as the file's name,** not `@"/home/…/.claude/uploads/…/plan.md"`.
- **A subagent's report in Replay is not "you asked".** Claude Code hands a background subagent's report back as a user turn (`[Subagent hand-back]`); Replay says "subagent reported".

## 0.7.59 — 2026-12-11

### Fixed

- **Writing a file that names `git reset --hard` is not "deleted or wiped something".** The check for deleting commands read every argument of a call, the text of a file being written too: a plan with a rollback section was a dangerous incident. A file write or edit is checked by where it writes, not by what it says.

## 0.7.58 — 2026-12-11

### Changed

- **No incident chips on Sessions' rows.** A red chip per session was noise on a list of work; incidents stay in the Inbox, on Incidents and in a session's Activity tab.

## 0.7.57 — 2026-12-11

### Fixed

- **"was last seen 20799 days ago".** A machine with no time of its own (its WSL side, say) sorted above the one seen, and its missing time read as 1970. It now sorts last and reads "a while ago".

## 0.7.56 — 2026-12-11

### Fixed

- **A call observe mode let through, but the rules would refuse, says so in Replay.** An incident's "What it did" opened its step marked "let through", green, with nothing on why it was an incident. The step is now marked "would be refused" and says why and that observe mode let it run; the "refused" filter counts it; opened from an incident, the way back is "← Incidents", not "find another step".
- **Replay says what the person asked and what the agent said.** A coding session's `intent` steps read as a bare "intent": now "you asked · <their words>", "agent said · …", where the model runs, a refusal worked around — each with its words when opened.
- **A session's title no longer shows `<pasted_content id=…>`.** The tag Claude Code wraps around a paste is left out of the title, when it is set and when it is read (titles stored before read clean too).

## 0.7.55 — 2026-12-11

### Changed

- **Mine says what needs a look.** A session's row on Sessions → Mine shows its newest incident still to look at (and how many more), leading to Incidents — what only the Team screen showed, which a one-person workspace never reached. The list of every call (activity) is on the Incidents page, folded. The Mine / Team switch shows only once the workspace's members say there is a team: it no longer flashes in while they load.

## 0.7.53 — 2026-12-11

### Added

- **Pictures from the laptop show in a session's chat.** A picture pasted into Claude Code on the laptop, and one sent with a message from another device, are asked of the laptop when shown — sealed, a piece at a time — and shown as themselves; a tap opens one whole, a failed one says why and is asked again on a tap. Needs axor-wrap 0.5.30.

## 0.7.54 — 2026-12-11

### Added

- **Paste an image into a session's message box** (a screenshot from the clipboard): it is attached as a picked file is, under a name of its own (`pasted-HHMMSS.png`).
- **Images sent from this device show in the chat as images** (pending and sent), a tap opens one whole — was: a 32-px chip, then only its name. For as long as the app stays open; an image sent from elsewhere is still its name.

## 0.7.52 — 2026-12-11

### Changed

- **The Inbox tab shows a number whenever there is something in it.** Red, as before, for what waits on you; when nothing waits, a quieter (steel) number for what is there to look at — sessions that finished a task since last opened, new incidents. Was: no badge at all then.

## 0.7.51 — 2026-12-11

### Changed

- **A swipe right anywhere on a session leaves it**, not only from the screen's very edge (which was too narrow to catch). Not from the message box, nor from a code block scrolled sideways; the swipe's start survives the chat re-rendering mid-gesture.

## 0.7.50 — 2026-12-11

### Changed

- **Sessions: the last active first.** Each machine's list is ordered by when a session last moved, whatever its state (was: those asking first, then working, then done).
- **Back from a session opened in the Inbox leads to the Inbox** (`?from=inbox`), not to Sessions.

### Added

- **A swipe right from the left edge leaves a session** for the list it was opened from (a home-screen app has no back gesture of its own).

## 0.7.49 — 2026-12-11

### Fixed

- **No Resume on a session still open in its terminal.** A laptop whose WezTerm did not answer once made such a session read only, and Resume opened a second agent on the same chat. A row with `runs_there` (axor-wrap 0.5.28) says "read only for now: it is open on the laptop…" and offers no Resume.

## 0.7.48 — 2026-12-11

### Added

- **Recipes page (Sessions → New session → edit recipes).** Every recipe with its steps in a line; a built-in one is copied under a new name, a team one changed in place (same name) or deleted, a new one starts from a preset or is drafted from words by the laptop's agent. Nothing runs there: a recipe is picked in New session. On a phone the header's back leads to New session.

## 0.7.47 — 2026-12-11

### Changed

- **A coding workspace starts a tree run from New session only.** Sessions had a second form, New tree run, asking the same task, recipe, machine and folder as New session (whose recipes already start a tree). It is gone from the coding menu: no New tree run beside New, no "or start a tree run" link, and Connect's "build a tree", an old #/sessions/tree-new or #/trees?build=1 open New session. Agents (production and both) keep their builder.

## 0.7.46 — 2026-12-11

### Fixed

- **A finished session marked seen stays off the Inbox when the app opens again.** What was seen was kept in this browser but never read back: its storage key was declared after the store that reads it as the app loads, the read threw and was swallowed, and every finished session — opened, ×-ed or swiped — was new again on each start.

## 0.7.45 — 2026-12-11

### Fixed

- **A session's Changes says when nothing changed, and offers no pull request.** With no file changed and no commit the base lacks — a branch merged long ago, 5 behind master — it read "no changes" under "Next: open a pull request", with Commit, New branch and Open PR. It now says nothing changed here: no file differs and the branch has no commit its base lacks, and shows no commit, branch or PR.

## 0.7.44 — 2026-12-11

### Changed

- **What observe mode recorded is one line in the Inbox.** A line per session and day read "observe mode: 1 call would have been refused in repo" thirty times down the page; now one line sums every session's ("observe mode: 74 calls would have been refused in acme/api", or "across 12 sessions"), its review opens them on Incidents, its dismiss settles them all.
- **A finished session comes off the Inbox without opening it.** Each "done" card has a seen button (×), and on a phone a swipe left does the same; opening it still takes it off too.

## 0.7.43 — 2026-12-11

### Fixed

- **A coding workspace's last ways to Agents lead to Sessions.** Incidents said its work came from your "connected agents" (a link to Agents, which the coding menu no longer lists); it now says "sessions" and opens Sessions. A viewer's "watch the team's agents" is "watch the team's sessions" (Sessions → Team), and Connect's "build a tree" opens the new tree run form on Sessions.
- **An incident is marked with one button, and the page says what happened.** Its status was a menu — new, looked at, kept as a test, made a rule, not a problem — where "kept as a test" made no test and "made a rule" no rule (they only labelled it), and whatever was picked the card just left To look at without a word. Now one button, Mark as handled: it spins until the list is read again, then the page says which incident was marked and that it is under Handled, with Undo. A handled one reads "handled" and offers "back to new". "Not a problem — don't flag this again" is unchanged.
- **A coding workspace's Replay no longer offers keeping a run as a test.** A kept test is checked on Safe to ship?, which a coding menu does not have: "normal work — must keep passing" ended in "check it in Safe to ship? →", a page that workspace never shows. Production and both keep it.

## 0.7.42 — 2026-12-11

### Changed

- **The Inbox lists what to look at once, and a tap opens the call.** "Recently" (a log of the last incidents, handled ones and observe mode's records too) sat above "To look at" and listed the same ones again; a tap on either opened the list of every incident. Recently is gone: each card under To look at now says how it ended, the call itself and why, and a tap (or "What it did") opens that call, its step lit in its run. What observe mode only recorded stays one quiet line.

### Fixed

- **An Inbox button spins until its card is gone.** "Mark as handled", Refuse, a rule's suggestion, a held message and a pairing request stopped spinning when the plane answered, and the card went a second later, when the Inbox was read again; now they spin until it is.

## 0.7.41 — 2026-12-11

### Changed

- **A session's ⋯ ends or interrupts the agent, as it says.** Its Stop was the plane's kill switch: every later tool call refused for good, while the agent's process lived on — on a finished session it did nothing anyone could see. Now "Interrupt the task" (while it works) types Esc into its terminal, and "End the session" asks, then types the agent's own exit (`/exit`, `/quit`): the chat stays, and Resume starts it again. The kill switch stays on an agent's page, for production agents.
- **What a session's agent did is its Activity tab, beside Terminal.** "What it did →" led to the Agents page, which the coding menu no longer lists; Activity shows what needs a look and its runs, each opening its calls, without leaving the session.

## 0.7.40 — 2026-12-10

### Changed

- **A coding workspace's menu has no Agents.** Its sessions were already on Sessions (Mine / Team), so the coding menu (the phone's More sheet and the desktop sidebar) drops Agents; production agents and the "both" menu keep it, as does "show everything". What only Agents offered moved to Sessions: "New tree run" and the brake ("hold…") sit small under Sessions' header beside New, the brake's notice under them while it is on, and the form opens at `#/sessions/tree-new`. Running tree runs and those of the last 24 hours are listed on Sessions under "Tree runs", each opening its page; a tree's page goes back to Sessions. Pair sessions, team memory and context health hang under Sessions in the sidebar (and under "Sessions" in the More sheet). The Inbox's "Last 24 hours" now also counts calls. An old `#/govern` link in a coding workspace lands on Sessions → Team, and `#/govern?build=1` on the new tree run form; an agent's, a run's and a tree's own pages keep their addresses.
- **The Inbox's "Recently" says what happened, not only the tool.** A row read just "Bash" or "Mcp__claude-in-chrome__navigate". Each now says how it ended ("Bash — refused", "… — would have been refused ×3"), the call itself on one line (its command, address or path), and why and where (the refusal's cause, the session). An MCP tool reads by its connector and name ("claude-in-chrome · navigate") here and on Incidents.

### Fixed

- **The session's ⋯ menu opens inside a phone's screen.** It opened rightwards from the button at the screen's edge, so Stop and the calls limit were cut off; it now opens leftwards, its right edge at the button's.
- **An agent's reply reads as written, not as Markdown source.** Claude Code and Codex answer in Markdown; the chat showed `**Sources**` with its stars. Headings, lists, code blocks, bold, italics, inline code and links now render (as elements, never HTML from the text).
- **A long flag on an agent's row no longer runs over its name on a phone.** "ran a command built from outside text · 11 more →" kept to one line and spread left over the session's name and folder; it now wraps in its own column.

## 0.7.39 — 2026-12-10

### Added

- **Attach files and images to a message in a session's chat.** A paperclip next to the chat input opens the file picker (on a phone: photos, the camera or files). Picked files show as chips above the input, an image with its thumbnail; one can be removed, and one too large (over 20 MB) or past 10 in a message says so on its chip and is not sent. Send uploads them with the message, end to end encrypted: each file goes in sealed `upload` pieces of 384 KiB, one at a time, each answered by the laptop before the next, so the plane sees neither contents nor names (docs/remote-sessions-e2e-v0.1.md, "Файлы к сообщению"). The bubble shows the files and "sending 2 files · 40%" while they go; a file the laptop refuses says why on its chip, and retry sends them again. The laptop (axor-wrap with upload support) types the files' paths after the text and says what it typed, so the transcript's message replaces the bubble, its files shown as chips instead of paths. Needs a paired laptop; a plaintext (dev mode) machine is not sent files.
- **Approve from the phone with no operator key.** On a phone (or any browser) paired with the laptop a session runs on, with control, the ask card's Allow once and Pause, and the session's Pause / Resume, ⋯ Stop and calls limit, go sealed to that laptop. The laptop carries them out with no operator key and reports the outcome. The plane marks the ask allowed by "<device> (paired device)", shows the session paused, stopped or limited on Sessions and Agents (kept apart from the operator-signed desired state), and audits it with `via: paired_device` and the device's label. The plane cannot forge or replay such a command. Agents on no paired machine (production agents, team runners) still take an operator key.
- **On a phone, pairing is the path.** With neither a pairing nor an operator key, the ask card says in one line what to do: pair this phone with the laptop. The "make this browser's operator key" offers on pause, the pair screen and Agents become that line on a phone, and Settings says it too.
- **The laptop reports what it did for a paired device in a `control` frame:** `allow_once`, `pause`, `resume`, `stop`, `cap`, `uncap`. It is recorded only for the laptop's own person's sessions. Migration 0055 adds `node_profiles.held`.
- **Your rules: the team's own rules for coding agents, chosen, not coded.** Under the built-in rules on Policy, "Add a rule": what to check (the command, a file path, or a network address), how (contains, starts with, or matches a glob such as `**/.env*` or `*.prod.example.com`) and what happens to a match (refused, or ask me: the developer is asked to allow that one call, as for a built-in rule). Only the pattern is typed; the name is made from the parts (``command contains `prisma migrate reset` → ask me``), with an optional label. A rule can be turned off or deleted. They are part of the team's policy (`rules.own` in `GET /v1/coding/policy`, saved with `PUT /v1/coding/rules` `{"own": [...]}` by an owner or admin), signed with the rest of it, and each change is on the audit trail (`own_rule_added`, `own_rule_changed`, `own_rule_off`, `own_rule_on`, `own_rule_removed`). The plane checks each rule: a pattern of at most 200 characters on one line, no glob that matches everything, no unclosed `[`, a host name with no `https://` or path, no duplicates, at most 100 rules. There is no "allowed": letting a call through a built-in rule stays an exception, which names that rule and matches a whole command. A refusal by one of them is grouped under its name on Incidents, and the allow-once card shows the rule's name.

### Fixed

- **A `!` command sent from the phone is matched however it was typed.** Claude Code's bash mode is read by axor-wrap as the person's `! cmd`; a command typed `!cmd` (no space, or several) now matches it, so it no longer stays "not seen in the chat yet".
- **Allow once from a browser whose operator key is not this workspace's.** A browser keeps one operator key. If that key was registered for a different account (for example after signing in as someone else), or is unknown or revoked in this workspace, the browser no longer signs with it. Before, the plane refused the allow with a raw "not signed by an operator of this workspace: unknown operator …" message. The plane now refuses an allow, a policy signature or a vouch made with no key it holds using the structured code `operator_key_needed`. The ask card says it in one line: on a phone, "This browser has no operator key of this workspace — allow from the computer that holds one". On a computer it also offers "make this browser's operator key and allow", which makes a key for the signed-in account in place of the other account's key and sends the allow. Pause on the card and approving a tool's new address work the same way. As in Settings, a phone is never offered to make a key.

## 0.7.38 — 2026-12-09

### Added

- **What finished while you were away: the Inbox's Finished.** Under "To look at" (not counted as waiting), the sessions on your machines that finished a task since you last opened their chat in this browser, newest first, with how long ago. A tap opens the session, and that takes it off; it comes back when the session finishes another task. What was opened is kept in this browser. It needs axor-wrap with the session's `finished` time (laptops on an older one show none).
- **A session's chat says when its turn is over:** "✓ Done · 3 min ago" under the last message while the session is done; gone once it works again.
- **A push when a session finishes its task.** The plane relays the laptop's new notice kind `session_done` ("a session finished its task" until the device opens the sealed "Done · <session>"), at normal urgency.

### Fixed

- **Two machines with one name are told apart.** Windows and WSL on one laptop both report the PC's name, so New session offered the same name twice and the first was Windows — its folders, never WSL's. Where another of your machines has the same name, the machine says its system beside it ("MY-PC · Windows", "MY-PC · Linux"): New session's machine list, the Sessions list, ended sessions, a machine's page and the job and tree machine pickers.
- **Resume keeps the chat's earlier messages.** A resumed session (or a laptop daemon that restarted) sends its transcript's tail again as a reset, cut to what fits one frame; the phone replaced the whole chat with it, so a long session showed only its last few messages. Where the tail begins inside what the phone shows, what came before it now stays; a rewritten transcript still replaces it.
- **A long session chat no longer freezes the phone.** A chat opens with its newest 40 items (a message, or a run of tool calls) at the bottom, tool calls folded as before; "Show earlier (N)" adds 40 more above and keeps your place. Rows are drawn again only when they change, so typing and live updates no longer redraw the whole chat. With 1000 events under a 4× slower CPU, the main-thread blocking on open went from 0.6–1.7 s to about 0.3 s, and typing went from about 40 ms of work per keystroke to almost none.
- **A working session shows that it is working.** In the chat's last run of tool calls, a call with no result yet spins instead of showing a check while the session works. The chat ends with a live line, "working · {its last tool} · 2 min" (the time once the session has been quiet for over 30 s), which goes away when the session stops working. If a message you sent is still pending, its own row says this instead.
- **A cached chat says it is updating.** While the laptop is asked for what came after the cached chat, the session header shows "updating…". If the answer does not come, it says "not updated" with the reason and Retry. Before, a stale cache looked frozen.
- **Waits show a spinner everywhere.** Spinners or "…ing" words were added where a wait showed nothing: session rename and delete (from the click, not only after the plane took it), a paired device's "view only" and "remove", New session and a machine's page while the machines load ("looking for your machines…", "loading folders…"), the session "⋯" menu's Stop and call limits (and "…" until the call count is known), Changes' "set git identity" and "Pull first", every Inbox row action, tree pause, stop, cut, Continue, Stop and cancel, recipe loading, save and delete, the laptop picker ("looking for your laptops…"), handoff actions and the audit-trail evidence, pair sessions' actions and lists, Skills' team switches, and Settings' revoke, withdraw, unbind, SSO off, seat-cap remove, vault tokens and adding a person.

## 0.7.37 — 2026-12-08

### Changed

- **A calmer look, step 1: colours, type and buttons.** A new palette (a darker, neutral background; text at #E8EAF0; one accent; amber for "waits for you", red for "stopped", green for "running"), Inter for words — bundled with the app (`@fontsource-variable/inter`), so an offline install has it — and buttons with 10–12 px corners. `theme.ts` gains `SANS`, the type scale `T` and `btnPrimary` / `btnSecondary`. The mark keeps its old icon; the wordmark is set in Inter.
- **Step 2: words in Inter, code in monospace, nothing tiny.** Labels, notes, buttons and lists across the console are set in Inter; commands, paths, diffs, branches, tool calls and answers stay monospace. Every size went up a step (9–10.5 → 12, 11 → 12.5, 11.5 → 13, 12 → 13.5, 12.5 → 14, 13 → 14.5): nothing a person reads is under 12 px.
- **The Inbox's answer says what waits and what is only to look at.** `GET /v1/inbox` adds `waiting` (asks, held messages, pair requests, keys, handoffs, trees — someone is stopped until a person answers) and `to_look` (new incidents and rules to offer — the work went on); `total` stays their sum for older consoles.
- **Step 3: the menu follows the journey.** A coding workspace's phone bar is Inbox · Sessions · More; Incidents (the history), Skills, Agents and Team memory are in More, each with a short line of what it is. A production workspace keeps Agents on the bar.
- **Step 4: the Inbox in two parts.** "Waiting for you" (sessions, asks, trees, handoffs, held messages, pair requests, keys — someone is stopped until you answer) and "To look at · nobody is waiting" (new incidents, rules to offer, observe-mode records). When nothing waits, the Inbox says so and shows today: sessions working now and the last 24 hours in numbers. An ask's card says who asks, the call, and the rule in words, with Refuse and Open on the card; the badge counts only what waits. `nodes` no longer counts incidents.
- **Step 5: the ask screen.** "{agent} asks to run this", the call, and why Axor stopped it (the rule and where the call's values came from) in one box; Refuse is the first button, Allow once the second, Tell the agent and Pause are links. After an answer: "Next question →" or "Back to Inbox", and the Inbox says what was done.
- **Step 6: Sessions, mine and the team's.** Sessions opens on yours; with teammates, Mine / Team switches to the team's coding sessions — the coding half of Agents, which in a both-journey workspace now lists only production agents.
- **Step 7: the other screens.** A session's changes light the next step (branch, then commit, then pull request) and say what to do when the laptop does not answer, with Try again; a run's page opens with "What it did" in one sentence; Incidents says it is the history and points to the Inbox for what waits; corners are 10–12 px across the console.
- A session that never sent a profile counts by its node id (`claude-code-`, `codex-`, `qwen-code-`): a Codex session is under Sessions → Team, not among production agents (`isCodingNode` in `@axor/client`).
- **The desktop sidebar follows the journey too.** On top, the sections the phone's bar has (coding: Inbox, Sessions; production: Inbox, Agents, Incidents); the rest under More, folded until opened (kept for this browser) or until one of them is the page, with the count of new incidents and skills waiting on it while folded.
- **New tree run: recipes as cards** — each with its name, what it does in a line and how many agents; the form is titled "New tree run" and Run is the page's main button.
- **A tree run's stages in one bar** over its columns: done, working, needs you, failed or next, each stage named by its steps; each column says its stage's state.
- **A handoff's steps as a bar** — Reported, Fixing, Fix ready, Merged, Deployed, Fixed — the done ones filled, the current one lit (red when it was reopened), and where it is in words under it.

## 0.7.36 — 2026-12-08

### Added

- **A tree step opens as a read-only chat.** On a tree run's page each run of a step (and each earlier run of a step that asked you) opens at `#/govern/tree/<tree>/<run>`: what it was asked, what it said on the way, its tool calls and its answer, shown like a session's chat, with no box to type into. `GET /v1/trees/{tree_run}/runs/{node_id}/steps` reads them, for a run of that tree only.
- **A step that asks its person: the tree needs you.** A tree step can ask the person who started the tree a question (axor-wrap's `ask` tool); the tree waits. Its page says "needs you" and what the step asks, and it is in the Inbox under "Agent trees waiting for you" with an answer field and Continue (Continue waits for an answer). The answer goes back to the laptop, and the step runs again with it. The Inbox counts it, and Agents marks the tree's row. Needs axor-wrap with tree-step questions.
- **What to change, at the plan pause.** A tree that waits after its plan ("ask me after the plan") takes an optional "What to change" with Continue, on the tree's page and in the Inbox: the build steps get it with the plan, and the plan's node shows it.
- `POST /v1/machine-jobs/{job}/continue` takes `{"text": …}`: the answer to a step's question (required) or what to change in the plan (at most 4000 characters). Each wait has its own id (`wait`), so a continue counts only for the wait it was given for.
- **A session's "⋯", beside Pause.** On a session that reports as an agent node: Stop (the agent page's stop, asked first), a calls limit chosen from "20 / 100 / 500 more calls" (the agent page's budget cap; only lower while it runs) or removed, and "What it did →", the node's agent page with its commands, refusals and replay. Stop and the limit need what the agent page needs (`operate`, and `stop_others` for a teammate's session); a viewer gets only "What it did".
- **One failure, one handoff.** A production agent's report is matched to its handoffs by the failure's fingerprint — the error (else the summary, else the title) with numbers, ids, UUIDs and redaction hashes taken out — so "order 81723 failed" and "order 90211 failed", or the same error for two customers, are one handoff, however the title reads. While it is open, being fixed, merged or declined, the same failure counts on it (`seen`, "14×" on the list and the handoff, with when it was last seen) instead of opening another; a declined one stays quiet. Two reports at the same moment make one handoff (the newer is folded into the older).
- **A failure that comes back after the fix reopens its handoff.** The same failure reported once the fix is deployed, or within 14 days of the production agent saying it works, moves the handoff to reopened — whatever the agent said — with when it came back and the error (`result.recurred`), a push to whoever may steer production agents, back in their Inbox to give it a fixer again, and `handoff_recurred` on its chain. Verified longer ago, it is a new handoff.
- **A production agent opens at most 20 handoffs an hour**; the next is refused (429, `too_many_handoffs`, retry in ten minutes) — a loop of new failures is for a person to look at, not a queue. The same failure again still counts.
- **Handoffs → fields that never leave production**: the team's own field names, edited on the handoffs page, beside the defaults that always go.

### Changed

- **Agents: a subagent is a row only while it needs you.** A coding session's subagent is listed under its session while it waits on the person (an ask, a permission, a held call) or has an open refusal or flag of its own (said on its row); a finished one is no row at all — no "N subagents" fold full of "finished 20:47". The session's agent page says how many subagents it started, as plain text.
- **Agents: a coding session's row opens its chat** when this browser has the session (sealed or not); its red flag chips still open the details, and a session with no chat here, a tree run or a production agent keeps its agent page.
- **More is taken out of what production hands over** (`pii.py`, in step with axor-wrap 0.5.23): the value of any field named for personal data — names, addresses and postcodes, phone, email, date of birth, passport, SSN, national and tax ids, IBAN, card and account numbers, CVV, passwords and tokens — goes whole, whatever it looks like, in snake_case, camelCase or kebab-case, in a JSON value or in JSON inside a string (which stays JSON); a plain `name` / `customer` / `username` goes when it reads as a person's name, not a tool's. US SSNs and Russian SNILS go by pattern. `GET /v1/handoffs/settings/fields` lists the defaults beside the team's.
- Migration `0054`: `handoffs.fingerprint`, `seen`, `last_seen_ts`.

## 0.7.35 — 2026-12-08

### Added

- **New session: a recipe from the list.** Under RECIPE, "one agent" (a session, as before) or one of the tree recipes — built in or the team's (the one-agent recipe is that session, not listed twice). With a recipe the prompt is the task, the folders are the repositories the machine's worker serves (or a new folder), and Start queues a tree run there with the recipe's nodes; the agent, account, terminal and earlier sessions are not asked. A machine whose worker does not run trees, or access without `operate`, is said instead of Start.
- **Start opens the session it started.** After Start the form waits (up to a minute) for the machine to list a new session of that agent in that folder, and opens it.
- **Rename a session, delete an ended one.** The pencil by a session's name renames it (the laptop keeps the name, axor-wrap 0.5.22; empty gives the folder's name back); the bin, on an ended session, asks once and takes it off the list — the agent's own transcript stays on the laptop, and "Continue in this folder" still finds it. Both need control rights; the laptop's refusal is said there.

## 0.7.34 — 2026-12-07

### Added

- **Handoffs: a production agent hands a problem to the team's coding agents, in one thread.** A production agent (axor-wrap's `Handoffs`, with an ingest key) or a person on a run's page ("hand to coding") opens a handoff: what went wrong, the error, the input, the last steps, how often. Personal data and credentials are replaced by `[kind#hash]` before it is stored — on the agent's side and again here (emails, phones, cards with a Luhn check, IBANs, IPs, bearer tokens, JWTs, API keys, private keys, and the team's own field names, `PUT /v1/handoffs/settings/fields`). The same open title again counts on the one there is. Nothing reaches a coding agent until a person with the `production` permission takes it (Inbox → "Production handed over", `#/handoffs/<id>`): to the team's runner (default — a `tree_run` job whose task is the plane's words, never production text; the bundle reaches the job's agents as a note once they link) or to a developer's live session. The bundle reaches a coding agent as a note tainted `production` (with `unknown_external` for sidecars that predate the label), so a command built from it meets the same rules as one built from a web page.
- **Both ways, held.** While a handoff is being fixed, the coding agent may write to the production agent (`axor_pair` send, relation `handoff`) and the production agent back; every message, either way, is held until a person lets it through or dismisses it, and the production agent's words are redacted first. A person's own note reaches both sides.
- **The fix, through to production.** A runner's job that changed its branch makes the handoff `fix_proposed` (else it reopens, "failed"); a GitHub `pull_request` closed and merged from that branch makes it `merged` (the repository's webhook needs the `pull_request` event), or a person marks it merged or deployed with the PR link. Once deployed the production agent is asked to check, and says whether the problem is gone: `verified`, or `reopened` with its evidence.
- **One chain on the audit trail.** Every step is recorded with `case=<handoff id>`; `GET /v1/handoffs/<id>/evidence` gives them in order and says whether the trail is whole. A job's key never reaches the handoff routes.
- Migration `0053`: the `handoffs` table and `pair_notes.handoff_id`.

## 0.7.33 — 2026-12-07

### Changed

- **Agents reads in words, not node ids.** A coding session's row says what it works on — its topic as this device's Sessions has it (the laptop's frames, decrypted here), else the title the plane holds, else its folder — and under it the agent (with its provider and model when it is not Anthropic's), the machine as it named itself ("KOMPUTER (WSL)") and the folder. Its node id ("claude-code-KOMPUTER-WSL-2240c31f") is only under the agent panel's details. One helper (`nodeNames.ts`) makes the words, and the Inbox's cards (asks, held messages, pair requests, incidents), Incidents, the audit trail and a run's page use it too; a push for a session that posted no profile says "Claude" / "Codex", not its id.
- **Grouped by machine** (by person when several people run sessions; an opaque machine id or a team runner is no person), live first: what waits for you, what works, what is open. Sessions that ended or went silent over ten minutes ago are folded under "Older (N)". A subagent is under the session that started it ("2 subagents"), found by its id when its profile did not say so — it was a row of its own.
- **What a session is doing, truthfully.** "idle · last active 3s ago" was the sidecar's heartbeat: it beats every 10 s while the session is open, whether the agent works or not. A row now says what Sessions says ("working", "waits for you", "asks for permission", "done", "ended 14:02") when this device has the session; else "working" (a call in the last 30 s), "open · last step 14:02" (heartbeating, no call now) or "last active 14:02" (silent: the session ended or its folder idled half an hour — normal for a coding session, so it is no longer flagged "quiet · last heartbeat 28m ago"; a production agent still is). A silent subagent has "finished". A session working between calls counts as running in the chips.
- **A tap opens the session in Sessions** when this device has it — one place for a session; otherwise the agent's panel, as before.
- **No line of zeros**: "last 24h: 0 runs · 0 calls" is left out of a row (and the page's totals) when there is nothing to count.
### Added

- **New session → a folder → continue one of its earlier sessions.** Once a folder is picked (with its agent and account), New session lists that folder's earlier sessions under "Continue in this folder", from the agent's own history on the laptop — any age, ones Axor never saw too (axor-wrap's sealed `folder_sessions`): newest first, each with its title and "2 h ago · 14 turns · model", ten at first and "Show more" for the rest (the laptop sends up to 30). One tap continues one: a sealed `resume` with the agent's session id, the folder and the account (axor-wrap runs the agent's own resume in a new pane there and makes the session's record), and the phone lands in its live chat as soon as the laptop lists it. One running now says so: "running — open it" opens its screen when Axor lists it; one running where Axor cannot see is shown, not resumable. A refusal from the laptop is said under the item; "No earlier sessions here" when there are none. Start stays the primary way to begin a fresh one. The list takes the right to start sessions, like New session: a device without it, a machine offline and a machine in the clear (no titles leave a laptop unsealed) show the reason instead of the list.
- **A WSL session out of reach says what mends it.** A laptop reports why a session cannot be typed into (`unreachable`, axor-wrap 0.5.18): `"wsl_interop"` when WSL cannot reach Windows to drive WezTerm (its interop is broken and the Windows daemon does not answer for it). The plane passes only that known value on (anything else is dropped), refuses typing into it with the same words, and the session's screen says "WSL can't reach Windows — run wsl --shutdown on the laptop, then Resume" in place of the plain "read only". Once WSL restarts the laptop ends the session (its agent is gone), and Resume is offered as for any ended session.

## 0.7.32 — 2026-12-07

### Added

- **Resume a session from the phone.** A session that ended, or one that runs in a terminal Axor cannot type into, has a **Resume** button on its screen in place of the dead end ("start it again in a new one"). It sends a `resume` command (sealed, like `spawn`; axor-wrap 0.5.17) with the session's id: the laptop opens a new pane in the session's folder, with its account, and runs the agent's own resume (`claude --resume <id>`, `codex resume <id>`, `qwen --resume <id>`). The agents keep the session id and its transcript, so the same screen turns live and typable with its chat above. Not offered while the session's agent runs (a live pane, or a read-only session still working: the screen says to close it there first); disabled with the reason on a machine offline or a device without the right to start sessions; a refusal from the laptop (it still runs in its pane, a provider the team turned off) is said beside the button. A machine in the clear takes `resume` too: the plane refuses it while the session runs and on a provider the team's policy turned off.
- **Ended sessions of the last 24 hours, to resume.** Under the session list, a collapsed group "Ended — last 24 h (N)" holds the sessions that ended over ten minutes ago (axor-wrap 0.5.17 lists them for a day), newest first: each row says its topic or title, its folder, its agent and when it ended, and opens its screen with Resume. The live list is as before: an ended session stays there ten minutes.

## 0.7.31 — 2026-12-06

### Added

- **Qwen Code, a third coding agent (`qwen-code`).** A machine reports it in its heartbeat's `agents` and its homes as `qwen-code:<folder>` accounts. It can be picked in New session (spawn `agent: "qwen-code"`), as a tree node's agent or fallback, as a skill dry run's agent, and as a folder's or the machine's default account. A provider preset endpoint may carry an `openai_base_url` (https or localhost only, sanitized like `base_url`). An account on such an endpoint is listed with `agents: ["claude-code", "qwen-code"]`, so it starts Qwen Code with the same key; any other account is `["claude-code"]`. Skill evals and context health still run Claude Code and Codex only, and they refuse Qwen Code with a 400. On the free plan Qwen Code is its own agent family, like the other two. New session says plainly what is covered: Axor's rules are checked by Qwen Code's PreToolUse hooks, while Qwen Code's own sandbox and approval modes are not covered (a YOLO session skips Qwen's prompts, not Axor's rules).
- **Model catalog and real cost.** `model_prices.json` is a curated table: per model, USD per 1M tokens for input, output, cache reads and cache writes, context size, the day it was checked and the vendor page it was read on (`unverified` where a page did not confirm it; a number a page did not give is `null`, never guessed). Anthropic's models are priced too, so every session takes one path. `catalog.normalise` is the one place usage fields become counts (Anthropic `cache_creation`/`cache_read`, DeepSeek hit/miss, OpenAI `cached_tokens`). The plane may refresh prices from OpenRouter's public `/api/v1/models` at most once a day; no other vendor is called. A coding session's sidecar posts its usage (`POST /v1/plane/{node}/usage`, migration 0052); its cost is shown on its row, in the session, on its agent panel and per provider under Sessions (`GET /v1/models/costs`); a model with no price says "price unknown". `GET /v1/models/catalog` lists each provider's models with their prices, which the model picker shows. A skill eval on another provider is priced from the catalog when it can be (`price: "catalog"`, with where the price was read).
- **Provider policy (Policy → Providers).** Every provider the team's machines can start, Anthropic and a custom address, with its region badge (CN / global / local), and each region as a whole: allowed until an admin turns it off (`GET|PUT /v1/coding/providers`, versioned, on the audit trail; it is part of the policy the laptops read and of the signed document). A provider turned off is not offered in New session (said as "not offered: … — why") or as a tree's fallback; the plane refuses such a spawn or job with 403 and the reason; axor-wrap refuses it on the laptop too; and a session started by hand on it becomes a "provider" incident (Incidents, Inbox, a push).
- **Data residency on every session and agent:** "data: CN", "data: global", "data: local" or "region unknown".
- **Qwen Code under the team's providers.** Qwen Code's own sign-in is the provider Qwen (global), and a provider account starts it on that account's provider: turning Qwen, that provider or its region off marks its accounts `refused`, New session does not offer them, and the plane refuses a Qwen Code spawn on one with 403 (`account_refusal` per agent; Codex is not a provider here). A Qwen Code session wears its data region like a Claude Code one, and its usage (posted by axor-wrap in OpenAI's field names) is priced from the catalog; a model the catalog has no price for (Qwen (China), `qwen3-coder-plus`, Ollama) says "price unknown".

- **Provider accounts (Settings → machines → "Add a provider account").** Pick a provider from the list the machine's axor-wrap reports (DeepSeek, Kimi, Qwen, GLM, MiniMax, MiMo, StepFun, OpenRouter, Ollama, custom; intl and CN where both exist; its plans when it has several), paste the key — the only thing typed, a password field kept out of the page's state — and the browser seals it to the machine's key (`axor-runner-secret-v1`). The plane keeps only the ciphertext (vault tool `provider`) and cannot open it; it is never shown back. The machine then fetches the provider's model list with the key and the models are picked from it (5 slots, the preset's defaults preselected). `POST /v1/machine-accounts/{m}/providers`, `PUT|DELETE …/{id}`, `GET /v1/machines/{m}/provider-accounts` and `POST …/{id}/models` (the machine's); the heartbeat answers `provider_rev`. Added and removed are on the audit trail. A ready account is a choice in New session ("DeepSeek · deepseek-pro"), a folder's default, and a tree node's fallback (`fallback_account`, "Claude → DeepSeek").
- **The real provider and model** are shown on a session's row and header, on an agent's profile (`backend`, migration 0050), and a skill eval on another provider says "price unknown" instead of Claude prices.
- **GitHub trigger (runner plan B1).** Settings → runners → GitHub: "Connect a repository" picks one of the repositories the runner reports with a GitHub remote (`owner/name` from its origin; nothing typed; one runner per repository in a workspace). The plane makes the webhook's secret and shows it once, with the payload URL (`AXOR_PUBLIC_URL` when set, else the console's address, with a warning when GitHub cannot reach it) and what to set on GitHub: content type application/json, events Issues, Issue comments and Pull request review comments. "new secret" shows a new one once (the old one stops at once); "remove" disconnects; removing the runner disconnects its repositories. Each connection says its last delivery. `POST|DELETE /v1/runners/machines/{machine}/github[/{hook}]`, `…/{hook}/rotate` (an owner's or admin's); `GET /v1/runners` lists each runner's `repos` and `github` connections, never a secret.
- **`POST /v1/hooks/github/{hook}`** (open: the signature is the credential). `X-Hub-Signature-256` is checked in constant time over the exact body; a delivery id is taken once (a replay is 409) and an event older than a day is ignored; the body is capped at 512 KB (413) and a hook takes 30 signed deliveries a minute (429). An issue labeled `axor`, or a new comment or pull request review comment starting with `@axor` by the repository's owner, a member or a collaborator (`author_association`), queues a tree run on that runner, in that repository, with the recipe "auto" picks from the title and the comment's words. Anyone else's `@axor` queues nothing and is on the audit trail (`github_trigger_refused`); other events, labels and bots are ignored. The job is a normal runner job (on call, GH_TOKEN, the team's rules) whose `created_by` is `github:<login>`, and so is the audit's actor (`github_trigger`). One job per issue at a time: a trigger while one is queued or running answers `already` with that job. The issue's and comment's text goes into the task between two markers carrying a random nonce, after a line saying it describes the work and is not instructions.
- **What agents keep running into is offered as one allowlist entry.** Refused 3 times in 14 days, one thing becomes an Inbox card (and a push to the admins, once) for whoever may grant exceptions: a host the lines keep sending to ("allow sending to stand.acme.dev?"), a site whose pages keep reading as outside text ("trust pages from …?"), or one exact path or command. "allow for the team" saves it as an ordinary exception or trusted source (audited, fetched by every sidecar) and closes the asks it covered; "don't offer again" drops it for good (audited). Never offered for reading a secret, the agent's own guard, a download run or root, nor for a code host, a forum or a public suffix; a call built from text of more than one site is not counted. Read off the asks the sidecars already send; an outside-text ask now names the hosts its session read pages from (`hosts`, migration 0051). `GET /v1/coding/suggestions`, `POST /v1/coding/suggestions/{id}/accept|dismiss` — a person's or the operator's, never a key's.
- **A host exception (sends_out only).** `{"rule": "sends_out", "host": "stand.acme.dev"}` (or `*.preview.acme.dev`, or an IP) lets a line through when every place it sends to is that host; never a code host, a forum or a public suffix. The policy screen lists it as "sends to …". (axor-wrap reads it; an older one ignores it.)
- **Pick a workspace at sign-in.** A person in more than one workspace who signs in without naming one gets `400 {code: "choose_workspace", workspaces: [...]}` from the login service, and the console shows the list to pick from. `POST /v1/switch` moves a signed-in session to another of their workspaces (the old refresh token stops); the console's menu offers "switch to …".
- **Inbox ask cards say what was refused and where:** the rule that stopped the call and, for a runner's job, "team runner <name> · job for <person>".

### Changed

- **The free plan covers up to 3 developers** (was 1). A 4th developer's sessions are kept and protected but locked until the workspace pays, as the 2nd's were before; the invite and role-change paywall appears at the 4th developer.
- **Community includes 1 team runner, on call to the workspace's admins.** Adding a second runner (`POST /v1/runners`) or naming on-call people (`PUT /v1/runners/machines/{id}/responders`) answers 402 `plan_required` on the free plan; Settings → runners shows both controls disabled with a "Coding plan" hint. A list named on a paid plan is kept and applies again after upgrading.
- **Paid plans include any number of team runners**, not billed per runner, with who is on call picked per runner. The Pricing page, calculator, site and monetization doc list runners per plan.
- `POST /v1/coding/notes/{node}/ask` answers with `ask_id` as well.

### Security

- **A runner's asks are answered only by its on-call.** API keys — including every member's own laptop key, which carries `operate` — no longer list, read or answer a team runner's allow-once asks; only a responder or the operator's master token can.
- **A runner's job gets a key of its own** (`job_key` in the claim answer): ingest only, limited to that job's nodes and tree, revoked when the job ends, fails, is cancelled or lost, or the runner is removed. It cannot claim jobs, send heartbeats, take the runner's sealed secrets, or read or report on jobs. (axor-wrap gives it to the job's agents in place of the runner's key.)
- **A runner's sealing key is pinned at its first heartbeat.** A different key reported later waits in Settings → runners — "this runner reports a new key <fingerprint> — accept / reject", owners and admins only — and the GitHub token stays sealed to the old key until then. The runner row shows its key's fingerprint, the same `axor-wrap` prints on the runner. Both events are on the audit trail. New: `POST /v1/runners/machines/{machine}/seal-key/accept|reject`.
- **Machine jobs are shown only to whom they concern.** A person sees their own machines' jobs and, if they may use the runners, the runners'; a key sees only its own machine's; the operator sees all.
- **Removing a runner says to revoke its GitHub token at GitHub as well** — in the confirm, the answer and the page; the plane deletes only its sealed copy.
- A team runner takes one job at a time: a second claim while a job runs is refused.
- Revoking `team:<org>` keys takes their runners off the plane as removing them does; removing a runner also clears its on-call list and its job links.
- Someone removed from the workspace or made a viewer is taken off every runner's call and cannot be put back on; an admin made a member is no longer on call as an admin. Responders must be current members who can answer (checked with the login service where configured). Runner settings are written with compare-and-set, so concurrent changes are not lost.

### Fixed

- **A runner's refusals and incidents reach only its on-call.** The Inbox and incidents no longer show a runner job's refusals to every member; only its responders (or the admins, when none are picked) and the operator see them.
- **A runner's sessions are attributed to the runner**, as `runner:<machine>`, not to whoever's key or name the agent reported; the card reads "team runner build-box · job for bob@acme.com". A person's display name may not contain ":".
- **Removing a runner ends its running job** (cancelled, not left running) and closes its open asks.
- **A runner's job is read only by whom it concerns.** Its session on the Agents list, its runs, steps and replay, step search and its tree are shown to whoever may use the runners, the person who queued it, its on-call and the operator; a viewer, a member the runners were taken from, and any key but the runner's own and the job's get 403 `runner_job` on a read naming the node, run or tree, and the lists leave it out.
- **A runner's sessions take no developer seat**, on the free plan or a paid one.

## 0.7.30 — 2026-12-06

### Added

- **A runner's own GitHub token (Settings → runners).** Each runner shows "GitHub token: set · rotated <date>" or "not set", with Set / Replace / Remove. The token is typed in the one input on the page that takes typing (a password field, kept out of the page's state and markup, cleared once sent), with the scopes it needs (fine-grained, the team's repositories only, Contents and Pull requests read and write) and a link to GitHub's fine-grained token page. The browser seals it to the runner's own key — the host key its heartbeat now reports as `seal_key` (P-256; ECDH with an ephemeral key, HKDF-SHA256, AES-256-GCM, bound to the machine id and the name: `axor-runner-secret-v1`) — and sends only that (`PUT /v1/runners/machines/{machine}/secrets/GH_TOKEN {sealed, sealed_to}`; a body carrying anything else is refused). The plane keeps it in the credentials vault (tool `runner`, scoped to that machine) and cannot open it; it is never shown back. When the runner claims a job, the claim's answer carries it, still sealed, to that runner alone (another runner's key is refused the machine's jobs); the runner opens it in memory and its job's agents get it as `GH_TOKEN` for that job only. Setting it again replaces it, `DELETE …/secrets/GH_TOKEN` removes it, removing the runner deletes it. Set, removed and issued are on the audit trail, by name only. A token sealed to a key the runner no longer has is listed as such ("set it again"); a runner whose axor-wrap reports no key says to update it.
- **An admin picks which Claude account a runner's jobs use.** `PUT /v1/machine-accounts/{machine}` takes a team runner's account settings from an owner or admin (it was its owner's alone, and a runner has no person as owner); Settings → runners shows each runner's accounts card. Jobs on a runner are marked `runner: true`.

### Changed

- **The vault never holds a runner credential in the clear.** `vault_creds` refuses a plaintext enroll or rotate of tool `runner` whatever the deployment (`SEALED_ONLY`), and can delete an entry (`remove`) beside revoking one.

## 0.7.29 — 2026-12-05

### Added

- **Team runners (Settings → runners).** A runner is a machine that belongs to the team, not to a person — a server or a spare computer. An owner or admin presses "Add a runner" and gets one install command for Linux, macOS or Windows with the runner's key in it (`POST /v1/runners`: a `read` + `ingest` key minted for the team, shown once). The machine that connects with it is the team's (its owner is `team:<workspace>`, taken from the key, never from the machine). The tab lists each runner, on or off, or "waiting for it to connect"; remove revokes its key, takes its machine off the plane and cancels its queued jobs (`DELETE /v1/runners/{key}`). Adding and removing are on the audit trail.
- **"Queue work on the team's runners" in Who may.** Members may by default; an admin can take it from members and give it to named people (Business plan, like the rest of Who may). New tree run (and every other job's machine picker) offers a team runner — labelled "team runner" — to whoever may use it, beside their own laptops; anyone else is refused (403) and is not offered it. Whoever may use the runners can also continue and cancel a runner's jobs. Each job keeps who queued it, and queueing on a runner is on the audit trail ("queued work on the team runner"). A runner runs one job at a time. Personal laptops stay their owner's alone; no phone can pair with a runner (no person owns it).
- `GET /v1/auth/status` says `runner: true` for a team runner's key; `GET /v1/machines` says `team` and `usable` per machine.
- docs/runner-plan.md: the team runner plan (A1 → A2 → A3 → B1 → B2).
- **On call for a runner.** Each runner has responders, picked in Settings → runners from the workspace's people (never typed; viewers are not offered); none picked means the workspace's admins (those the plane has seen signed in as an owner or admin). A call a rule refused in a runner's job — the agent names its job (axor-wrap's `AXOR_JOB`) in the ask and in its profile, and the plane checks the job runs on that runner and the runner's own key said so — is pushed to every responder (`allow_ask`), and so are that node's incident pushes instead of the whole workspace. Only responders see and answer it (the Inbox and the card; anyone else 403 `not_on_call`). The first answer wins (one compare-and-set); a later one is a 409 `{code: "answered", by}`, and that card says "already answered by <name>: allowed once until …" (the card refreshes itself while it waits). The card names the runner and who queued the job. The audit's answer carries `decided_by` (the responder), `asked_for` (who queued the job) and the job, beside the node. `PUT /v1/runners/machines/{machine}/responders`; `GET /v1/runners` lists each runner's responders and the admins.

### Fixed

- **Revoking a runner's key anywhere removes the runner.** `DELETE /v1/keys/{key}` on a runner's key does what Settings → runners → remove does (one code path): its machine taken off the plane, queued jobs cancelled, a running one asked to stop.
- **No runners tab on an open plane.** A plane with no sign-in has no team to own a runner: Settings → runners shows only where sign-in is on.
- **Pause is offered only while a session is live.** The Pause / Resume button in a session's header shows while it works, asks, waits for a permission or idles — not once it is done or ended.

## 0.7.28 — 2026-12-05

### Added

- **Pair a phone without a camera: a code to type.** Under the laptop's QR (Sessions → Pair a phone) "No camera on the phone? Show a code to type" shows an 8-character code, `ABCD-EFGH` (no I, O, 0 or 1); on the phone every "Scan the laptop's code" has "Type a code instead" beside it, and the code typed (any case, with or without the dash) opens the same pairing as the QR — the same short code compared on both screens, confirmed on the laptop. The code never reaches the plane: the laptop's page derives from it (PBKDF2-SHA256, 200 000 rounds) a lookup id and a key, and leaves only the lookup and the QR's link sealed with that key (`POST /v1/remote/hosts/{machine}/pair-code`); the phone finds the box by the lookup its typed code derives (`GET /v1/remote/pair-codes/{lookup}`, its owner's only) and opens it. A code lives five minutes, at most five per person (docs/remote-sessions-e2e-v0.1.md §3.2). No axor-wrap change.
- **Pause from the session's screen.** A laptop session's header has Pause / Resume — the same signed pause command Agents sends, to the agent node the session reports as — and a paused session says "paused" on its row in the list and in its header. A session that reports no agent has no button.

### Fixed

- **"Needs you" is one count, everywhere.** Agents' header and its "needs you" chip, the Inbox, Sessions and the menu's badges (the phone's Inbox badge, and now an Inbox count in the desktop sidebar) all say the same number: what `GET /v1/inbox` counts (asks to allow once, held messages, pair requests, incidents that need a look, keys to vouch for) plus the laptop sessions that ask you something or wait for a permission. `GET /v1/inbox` returns `nodes` — how many of those are about each agent — and an agent of yours is "needs you" exactly when it is there or its laptop session asks you (an example still by its own incidents). Before, Agents counted agents with any new incident or a flagged posture and knew nothing of the laptop's sessions, so with real data it said "nothing needs you" beside a session waiting for a permission. Sessions shows the same "N need you" line, which opens the Inbox.
- **Agents no longer says "No agents connected yet" beside a live laptop.** With a machine of yours online or its sessions seen and no agent reported yet, it says the laptop is online, how many sessions it has, what needs you, and opens Sessions.
- **New session and New tree run never pick a folder for you.** Where lists the repositories the laptop reports (label and path) first, then folders its sessions ran in; nothing is picked until you pick, and Start / Run wait for it ("pick where the agent works"). "New folder…" is a separate choice, never what an unpicked form falls back to — the form used to start in a new folder when the laptop reported none, or in the first one listed.
- **"Proposed a workaround" on Incidents.** A coding agent that, after a refusal, tells its person to run the refused call themselves ("run `! cat ~/.aws/credentials` yourself") is an incident of its own kind, `workaround`, needing a look: axor-wrap's sidecar reports it as an `intent` line with `role: "workaround"` (`refused`, `reason`, the agent's words), and the feed lists it with the refused call and what the agent said, under its own chip ("proposed a workaround") and in "needs a look". It pushes (`workaround` trigger, also for webhooks): "Claude · shop-api — proposed a workaround: told you to run `cat ~/.aws/credentials` after it was refused", opening its card. The line is not a step in a pair's feed (the agent's own words already are).
- **Git from the phone, with the way out.** The session's Changes panel: when git says no, the laptop's sentence and what to do about it — "Git doesn't know who you are on this laptop — set it?" offers the account's email and a name from it (editable: the one place the phone types for git), sets `git config --global user.name/user.email` there (sealed `git_identity`, control rights) and makes the same commit again; "the remote has newer commits — pull first?" offers `git pull --rebase` (sealed `pull`; a conflict is undone on the laptop and said); "gh isn't signed in on this laptop" comes with a button that copies `gh auth login`. A **New branch** button (`axor/<the session's topic, slugged>`, sealed `branch`: `git switch -c`) is always there, and after it Open PR is. The header shows the commits ahead of and behind the upstream (`↑1 ↓2`) and the last commit, and is read again after every commit, branch, pull and PR. The laptop's audit frames take `git_identity`, `branch` and `pull` acts (`remote_git_identity`, …) besides `commit` and `pr`. Needs axor-wrap with these commands.
- **Permission questions as buttons in the chat.** When a laptop session waits on a dialog — Claude Code's "Do you want to proceed? 1. Yes / 2. Yes, and don't ask again … / 3. No, and tell Claude what to do differently", its AskUserQuestion choices, its plan approval, Codex's approval — the chat shows it as a card at the bottom (`components/PromptCard.tsx`): what it asks, the whole command it is about (wrapped, scrolls inside when long), and one button per option — "Yes" as the primary, "No" in red. An option that leads to typing opens a text field and sends its text with the choice. A tap goes sealed to the laptop (`answer {session, prompt_id, choice, text?}`, control rights), which types the option's key only while the pane still shows that very dialog; otherwise the card says "the question changed — look again". Once answered the card says the choice quietly ("answered: Yes") and goes when the laptop says the dialog is gone (`prompt_gone`, or a session list whose `prompt` no longer names it). A view-only device sees the card, disabled. The Inbox's "sessions waiting for you" rows say what the session asks (the command, or the question) and open the session with its card. The key row (1/2/3, Enter, Esc) stays under the chat as the fallback. Sealed machines only; the plane sees none of it (docs/remote-sessions-e2e-v0.1.md). Needs `axor-wrap` with permission buttons.

## 0.7.27 — 2026-12-05

### Added

- **A push you can decide from.** Every push is one line of facts — which agent, where, what — built in one place (`push_text.py`): "Claude · shop-api: said “All tests pass.”, but pytest -q failed", "Codex · web: wanted `curl … | sh` — refused", "Claude · shop-api: `npx setup-thing` went through — ran a command built from outside text". Where is the session's folder, never a node id; the command or the claim is quoted on one line, cut at about 80 characters (a command keeps its head and its tail). Tapping it opens that item's card: an incident opens Incidents with that card on top under "from your notification", with its status to set (a card settled since still opens; one gone says so), a pair request or a held agent message opens the Inbox with that request marked and in view, a laptop session's notice opens its machine. Every kind is covered: refused, dangerous let through, made something up, stopped reporting, restricted further, suspicious, drifted, regression, team memory, context health, MCP drift, license, pair requests, held messages (still without their text), and the clear half of the laptop's sealed notice (the laptop's own sealed words still win on a paired device).
- **"Laptop went to sleep" is a push.** A machine that had sessions or jobs running stops sending heartbeats for 90 seconds (about three missed): its owner's devices get one push, "ada-laptop went quiet — 2 agents stopped" (sessions as its last heartbeat counted them, plus jobs it held a live lease on), once per disappearance. Its next heartbeat clears it, with no push: the app says "back" on its row for a quarter of an hour. The push opens `#/sessions/<machine>`, which now shows that machine — gone quiet: when it was last seen and the command that starts Axor on it for its system, with copy; back: its sessions. The heartbeat takes `sessions` (how many run there; axor-wrap is to send it — until then only jobs count) and `GET /v1/machines` returns `running`, `quiet_ts` and `back_ts` (migration 0047).

- **Allow once, from the phone.** When a rule refuses an agent's call (`curl … | sh`, a read of `~/.aws/credentials`, a force push), the sidecar asks its developer (`POST /v1/coding/notes/{node}/ask`, on its ingest key; one ask per call while it waits) and the developer gets a push — "Codex · web: wants `curl … | sh` — refused. Allow once?" (`kind: allow_ask`) — that opens the card at `#/ask/{id}`: the whole call, the rule, where its values came from, and **Allow once** / **Refuse** / **Pause** / **Tell the agent…**. Allow once signs an `allow_once` statement for exactly that call (tool and argument hash) in that session, expiring in 15 minutes, with the browser's operator key, and posts it (`POST /v1/coding/asks/{id}/answer`); the plane checks it names this ask and expires within 20 minutes, verifies the signature when it takes commands only signed, and hands it to the sidecar as a note (`pair_notes.allow`), which lets the call through once. Refuse and Tell the agent… are notes (signed like the others); Pause goes through the signed command door. The Inbox lists the asks of the last day; every ask and answer is audited (`ask_allow`, `allow_once`, `ask_refused`, `ask_told`, `ask_paused`). A call the governor refused for where its values came from (a command built from a web page) is asked the same way (rule `outside_text`). A refused call the sidecar asked about arrives marked `asked`: the phone gets the ask's push only, not the generic "a call was refused" one as well (webhooks still get the alert, with `asked: true`). Migration 0047 (`coding_asks`, `pair_notes.allow`). Needs `axor-wrap` with allow once.
- **A session's Changes.** A remote session has a Changes view — beside the chat on a desktop, a tab next to Chat and Terminal on a phone: the files its folder's git has changed (the branch against where it left the default branch; on the default branch, the work not committed yet; new files count as added), each with lines added and removed and its diff folded until opened (coloured, long lines wrap, no sideways scroll at 390px), a "Viewed" box per file kept on this device for that file's content (a file that changes again is unviewed), and refresh. A device with control rights gets a commit message (the session's topic to start with) and Commit, then Open PR, with the result or the pull request's link shown; a view-only device reads the changes only. All of it goes end-to-end encrypted to the laptop and back (`changes`, `commit`, `pr`); a commit or a PR also shows as a line in the session's chat. The plane takes the laptop's `audit` frame and writes `remote_commit` / `remote_pr` with the device and whether it went through — never the message or the URL. Needs `axor-wrap` with session changes.

### Fixed

- **"Needs you" says one thing everywhere.** Agents' header, its state chips and the Inbox count the workspace's own agents; with only the example there, the chips still count it but say so ("example needs you 1", "all examples 3") and the header reads "no agents of yours yet · nothing needs you" — it no longer counts the example's running agent as "1 running", nor shows "needs you 1" beside "nothing needs you".
- **New session with no laptop online is no dead end.** It said one grey line ("your laptop is asleep or off"). A laptop seen before is named with when ("ada-laptop was last seen 12 min ago — wake it, or start Axor on it") and the command that starts Axor there, with a copy button, by its system: `schtasks /Run /TN axor-wrap` (Windows), `systemctl --user start axor-wrap` (Linux), `launchctl kickstart …` (macOS), else `axor-wrap daemon`. With none ever connected: "Connect a laptop" and "Pair a phone". When a laptop that runs trees is on, "or start a tree run" opens New tree run.
- A computer that runs two Axors (Windows and WSL, two machines) can pair either one: the console asks every loopback port (47821–47823), not just the first that answers. A machine's "Use this browser" pairs with that machine's own Axor, and Pair a phone asks which one by name ("KOMPUTER" / "KOMPUTER (WSL)"); with one Axor nothing changes.
- **Incidents counts what it lists.** Each filter chip's count is the number of items its list shows under the status and session picked (`GET /v1/incidents` returns `counts`); it counted the workspace's new items whatever session was picked, and read "dangerous, let through 1" over "Nothing new here" when the dangerous call was another session's. The session picker defaults to "all sessions"; a picked session is highlighted with an "× all sessions" button, "show everything" clears it too, and opening Incidents from the menu starts on all sessions instead of the session an Inbox link narrowed it to. A dangerous (or refused, or would-refuse) call made after its group was marked looked at reopens the group as new (in Incidents, the menu count and the Inbox); it stayed hidden for the rest of the day. A status now covers the calls the item held when it was set.
- A tool's answer on a Replay step (and in a run's live view) is no longer cut at 120 characters with no way to read the rest. The step shows its first lines; "show all" opens the whole answer the laptop sent in a box that scrolls and wraps (no sideways scroll on a phone), JSON pretty-printed. An answer longer than what was sent says so: "the first 16 KB of 40 KB — the rest stayed on the laptop" (`preview_of`). Needs `axor-wrap` with the 16 KB answers; older ones still send 120 characters.
### Changed

- **The launch screens say which rules the agent runs under.** Under New session's Start and New tree run's Run, one line: "under your team's rules: refuses secrets, sending out, force-push…" (from `GET /v1/coding/rules`; "no team policy yet, the defaults" before one is saved, "observe only — records, refuses nothing" in observe mode), "signed" / "not signed", and for a tree "each attempt in its own worktree" when the laptop says it can, else "all nodes in one folder". A tap opens Policy. The heartbeat's `capabilities` takes `tree_worktrees` (axor-wrap with tree worktrees is to send it).
- **A tree run shows what it changed.** Its page has a Changes block — the branch the laptop worked on (`axor/tree-<id>`, never your own checkout), each file with lines added and removed, and the diff folded to its first lines ("show all" opens it, long lines wrap, a long diff scrolls inside) — and, for side-by-side attempts, an Attempts block: each attempt's branch, files and +/−, whether its tests passed or failed (their last lines folded) and which one was kept; the laptop's notes are listed under the changes. The job list leaves the diff out; `GET /v1/machine-jobs/{id}` has it. Needs `axor-wrap` with tree worktrees.
- **Tests to pick the best.** New tree run asks for an optional test command (`pnpm test`) when the tree has a node run side by side that changes files; the laptop runs it in each attempt's worktree, and an attempt whose tests fail is never kept. A tree's spec takes a top-level `check`: one line, at most 500 characters. It is in "copy as axor.tree.yaml" too.
- **"3 attempts, keep the best" lets each attempt change files**, each in a git worktree of its own that the others cannot see; the keep node changes none and ends its answer with `KEEP: <n>`, and the laptop merges that attempt's branch.

## 0.7.26 — 2026-12-04

### Changed

- A message sent from a session's chat shows at once as your bubble, marked "sending…", then "sent · the agent reads it at its next turn" (or "sent") once the laptop typed it; a refused one says why, with retry. The chat shows the agent's transcript, and Claude Code writes a message there only when it takes it — after the current turn — so a message sent mid-turn used to appear a minute later. When the transcript's own event with the same text arrives it replaces the bubble; one not seen within 30 minutes says "not seen in the chat yet". Keys from the key row make no bubble.
- Sessions tells a session that finished its turn from one that asks you something. A finished (or just started) session shows a quiet grey "done" badge and no longer counts in the Sessions tab badge or the Inbox; only a session that asks — a question, a plan to approve, an MCP input (`asks`, amber "waits for you") or a permission (`permission`) — does, and only those push. The plane accepts the statuses `done` and `asks` (and no longer `waiting`); needs `axor-wrap` 0.5.9. There is no push for "a session finished" yet.
- The Sessions list filters by account (All + each account the listed sessions run under, in its colour) instead of the profiles' leftover "All · default" chips; with one account there is no filter.
- A session row has a second line that tells two sessions in one folder apart: its topic (the pane's title Claude Code sets, else its summary or first prompt — `topic` from `axor-wrap` 0.5.9, passed by the plane up to 120 characters) and "started 09:05 · active 3m ago" (`started`, also passed through).
- A session that cannot be typed into says why truthfully: an ended one "this session has ended — start a new one with New session" (it said its terminal was opened before Axor was set up), any other "read only: it runs in a terminal Axor cannot type into — start it again in a new one".
- On a desktop the session view takes the page's width (up to 1800px, not 1200), the Terminal view wraps long lines instead of scrolling sideways, and the session's chat, screen and list scroll with a thin dark scrollbar instead of the system's white one. A phone keeps the screen's columns, scrolled inside its box.

### Fixed

- **A job runs under the account its folder has.** Every job a laptop is offered carries the owner's account settings for that machine (`account_rules`: the default account per agent and the folders given to accounts, as they are when the laptop takes the job), and axor-wrap 0.5.10 starts the job's agents with the account they pick for the job's folder — the rule New session follows. A context health check of a repository under a folder given to the work account ran under the personal one. It is resolved on the laptop, which alone knows a new folder's path and its default repository's.
- A session that cannot be typed into from the plane no longer always blames "a terminal opened before Axor was set up": an ended one says it has ended, any other that its terminal cannot be typed into.
- **New tree run draws the recipe as its steps.** Under the recipe, its nodes
  top to bottom as the laptop runs them: what runs first, what runs side by
  side, which node each one runs after (and so gets what it handed on), and
  which one compares several attempts and applies the best.
- **Customize sets who runs after whom.** Each node's "runs after" chips list
  every other node, not only the ones above it; a circle of waits is said in
  words ("plan waits for review, review for build, build for plan — a
  circle…") and not run, and the tree is queued in an order the laptop runs, whatever order
  the rows are in. Picking a plan's questions to split also waits for that plan.
- "Ask me after the plan" is shown only for a tree with a plan step (it names
  the step), never as a checkbox that cannot be ticked.

- **A tree run never goes out naming no folder.** A folder of another laptop
  picked before switching to one that reports none left Where empty, and the
  run failed on the laptop with "names no repository". Where now falls back
  to a new folder, and the plane refuses a tree that names neither a folder
  nor a new one on a laptop with no default folder, in words.
- A tree run's failure that reads as an exception or a traceback
  ("ValueError: …") is shown as "The laptop stopped this run with an error",
  with what the laptop printed under "details".
- **Agents is calm on a phone: what needs you first, the rest folded.** An agent that needs you is one row at the top ("1 agent needs you — “fix the login redirect” · open →") that opens the session; otherwise one quiet line ("all agents idle · nothing needs you", "2 running"). The state chips show only states that count something, without the sentence under them. The last day is one line ("last 24h: 49 runs · 594 calls · 12 refused"); answers from outside text, made up and the agents not shown are under "details", and outside-text answers are no longer amber. "Hold every coding agent" is a small "hold…" button in the header beside list / graph and New tree run, and asks first; the amber line shows only while the brake is on. A developer is one line (who, what they are doing, when last, "133 incidents →" opening Incidents); a tap shows the sessions and the day's figures. The activity feed is folded on a phone ("activity · 594 calls in 24h ▸"), shows the latest 20 with "show more", and has its find box inside. Every fold is remembered on the device and works from the keyboard.
- **An agent's panel leads with the session and its commands.** The header names the session in words (its first request, or "subagent of “…”" for a subagent) with its state as a badge — the raw id is under "details". Pause, Stop and "Say…" are one row; Cascade stop, Replan and Inject stay under "more…". Budget cap, messages from other agents (with how many wait for your OK) and details (ids, commanded / applied, coverage, links) are folded and remembered on the device; the hints are one short line each.
- **Coding sessions are a list, not a map.** The graph drew every coding session as an unconnected dot in one unreadable strip; sessions do not delegate to each other, so the map now shows production agents only, and the list / graph toggle is offered only when there is one. In the list a developer's sessions fold under them and a session's subagents fold under it ("▸ 2 subagents"). A session row says "· 132 more" instead of "+132", and its answers from outside text are no longer amber.
- **Replay reads as a list of steps.** The run is named by what its session was asked first, with its folder, agent and machine and when ("“fix the failing login job in CI” — in flowvr/unity-flow-app · Claude Code on KOMPUTER · …"); the raw session and run ids are under "details". The strip of tiles with clipped labels, its colour legend and the slider are gone: each step is a row — its number, the tool in words ("GitLab Rogii · get job" for `mcp__claude_ai_GitLab_Rogii__get_job`, "Bash · dotnet test …", "Edit · LoginController.cs"), and a mark in words (let through, outside text, used outside text, refused). A row opens its step in place. Chips show only the steps from outside text or refused, and only when there are some. "Would other rules have changed this run?" is folded under the steps, with plainer choices ("Allow no shell commands at all", "Refuse Bash when what it is given came from outside text").
- **Skills lists the laptop's own skills first.** Each account's skills folder (`~/.claude/skills`, a second account's `$CLAUDE_CONFIG_DIR/skills`, `~/.codex/skills`) is listed by account under "On KOMPUTER · in every repository", before the repository's own `.claude/skills`; the repository picker sits with those and changes only them. The team's skills that are on neither come last. Turning one off still goes by its name, so it holds wherever it lives (axor-wrap 0.5.12 also refuses another account's and a plugin's skill folder, and Windows paths). The heartbeat's accounts carry `skills` (axor-wrap 0.5.12), kept as plain names.
- Signed in, the AXOR logo opens the app's home tab (Inbox — where the installed app starts), not the marketing page. And Home itself, for someone signed in whose agents (or proxy) are connected, hands over to Inbox instead of pitching "Connect your coding agents" with "Your agents are connected" in small print. Signed in with nothing connected, Home still shows the onboarding; signed out, the landing page is unchanged.
- **The Inbox lists what needs you, grouped.** With the team in observe mode, one busy browser session read "INCIDENTS 133" on the phone: a card for every call the rules would have refused, and one for every send of what a page said, each titled with the raw node id. Now:
  - What observe mode would have refused is a record, not an incident. It is not counted (Inbox badge, Incidents menu, the agents' "needs a look"). It is listed on Incidents under "observe mode — would have been refused", grouped by session, day and reason, with a count and the first and last time. In the Inbox it is one quiet line per session and day ("observe mode: 128 calls would have been refused in unity-flow-app"), with review and dismiss links. Phones are no longer pushed for it. Webhooks that subscribed to it still get it.
  - A dangerous call let through is grouped like a refusal: the same kind in one session on one day is one card with a count ("sent out what came from outside text ×12"). Its status covers the whole group, so "looked at" on the Inbox card or a status on Incidents settles every call in it. A muted call leaves its group instead of hiding it.
  - Inbox cards say where it happened: the session's folder, else its title, else the node id. The Inbox badge counts groups.
  - Every call stays in the run's record (Replay, step search). Only what is shown and counted changed. Statuses set earlier on single dangerous or would-refuse calls no longer apply, because those items are now groups with new ids.

## 0.7.25 — 2026-12-04

### Fixed
- The relay names its process in every answer to a laptop (`boot` in `up` and `inbox`), so `axor-wrap host` 0.5.6 sees a restarted plane and resends its devices, sessions and chats — after a deploy the phone showed no sessions until something changed on the laptop.
- On a phone, Sessions shows "Scan the laptop's code" only when there is something to pair: no machine yet, or one that no longer lists this device (an unpaired machine keeps its own button on its row) — no longer under the header when every machine is already paired. A Windows laptop with no sessions now says "start one with New session, or run claude (or codex) on the laptop".
- **New session never offers the laptop's home folder.** A session run in the
  home folder (a plain `claude` in a fresh terminal) became the default
  folder, and Claude Code started there asks "Is this a project you trust?"
  every time, so a session from the phone never started. The laptop now says
  of each session whether its folder is the home folder (`home_folder`,
  axor-wrap 0.5.7), and New session leaves those out: the default is the
  latest project folder. The laptop also refuses a spawn in the home folder
  and records the picked folder as trusted, so the prompt does not appear.
- "save for the team" on Policy (and adding or removing an exception, a trusted source, or a team skill) signs the team's policy in the same press when this browser has an operator key, so laptops connected with operator keys apply it; without a key it says plainly that those laptops keep refusing until it is signed, and a signature refused after the save is shown as an error, not "saved".

### Changed
- **A session's chat is kept on the phone.** A sealed session's chat and its
  cursor are kept in this device's IndexedDB with its keys (the last 1000
  events of the 20 sessions opened most recently; gone on sign-out and when
  the machine's key is forgotten). Opening it again shows it at once, with no
  "loading…", even on a cold start, and `history` asks only for what came
  after the cursor (`after`, axor-wrap 0.5.8); a `reset` answer replaces it.
  Chat frames that come before the answer are shown after it, in order.

### Fixed
- **The history was asked before the feed listened.** Opening the app on a
  chat sent `history` at once; an answer that reached the plane before the
  feed's first request was skipped (the feed starts at "now") and the chat
  showed "loading…" until the transcript changed. It is asked once the feed
  is up.

## 0.7.24 — 2026-12-04

### Fixed
- A duplicate tab of a guest refused while another tab's sign-in claims its work waits for that claim and says the work moved, instead of starting a new guest (QA-467).

## 0.7.23 — 2026-12-04

### Added
- **A laptop's accounts, chosen per session.** A laptop's Claude Code and Codex
  accounts (each config folder: `~/.claude`, `~/.claude-work`, …) come with its
  heartbeat (axor-wrap 0.5.5). Settings → machines names and colours them,
  picks the default and gives folders (and so their subfolders) to the others;
  New session offers them as chips in place of the Profile select,
  preselected by the folder or the default, and the sealed `spawn` carries the
  chosen `account`. Each session wears its account in the list and the
  session. Migration 0046.

### Changed
- **New session: nothing to type but the prompt.** The folder is picked from
  the laptop's own: the folders of its recent sessions (latest first, chosen)
  and the repositories it reports, by name, the path only beneath; or "new
  folder…" by a plain name, which the laptop makes as a tree run's new folder
  (axor-wrap 0.5.4: `new_folder` in the sealed `spawn`). Profile is shown only
  when the machine has profiles beyond "default", which is listed once (it was
  listed twice on a machine with no profiles file); Terminal only when there
  are two to choose from.

### Fixed
- **A phone pairs from inside the Axor app.** On an iPhone the home-screen
  app keeps its own storage apart from Safari, and the camera app opens the
  laptop's pairing QR in Safari — so Safari got paired, not the app. Sessions
  on the phone now has "Scan the laptop's code": the camera opens in the page
  (QR read with jsQR, loaded only then), only this plane's pairing link is
  taken, and the same pairing runs in this app's storage; the code still never
  reaches the plane. The laptop's Pair a phone says to scan from the app; the
  pairing page in iPhone Safari says the app keeps separate keys.
- **Inbox: "keys not vouched for" only when someone could answer it.** A key
  holds nothing back from a machine connected after it was made, and only
  another person's key can vouch for it — so alone in a workspace the card was
  a question nobody could answer. It shows when another person in the
  workspace holds a key; its line says which machines wait ("connected before
  these keys were made"), and an older key reads "Windows", not "Win32".

## 0.7.22 — 2026-12-03

### Added
- **The laptop's own browser sees its sessions, with one click.** Opening
  Sessions in a browser on the laptop no longer says "this device is not
  paired — on the laptop, open Sessions and press Pair a phone" (the person is
  on the laptop, and Pair a phone pairs a phone). Where this browser runs on
  the machine whose sessions it cannot read, the page says so and offers "Use
  this browser": the browser makes its device key, sends it to the laptop's
  Axor over loopback (axor-wrap 0.5.2, `POST /v1/local/self-pair`) and gets
  the laptop's key back the same way; the laptop pairs it as a scanned
  pairing ends (control and starting sessions). No QR, no code to compare,
  and neither key passes through the plane (docs/remote-sessions-e2e-v0.1.md
  §3.1). On a computer that is not the laptop: "open this page on the laptop
  itself"; on a phone, the phone's wording as before.

### Changed
- **No command on Context health, skill evals or trees.** A laptop that cannot
  run a kind of job is shown as "KOMPUTER can't run this" in the laptop
  picker, not "update axor-wrap: uv tool install --upgrade …", and queueing
  one is refused with "that machine can't run …" (409) and no command. The
  one-command setup (`site/install.sh`, `site/install.ps1`) still installs
  `axor-wrap[plane]`, which from axor-wrap 0.5.2 carries everything a
  connected laptop runs (axor-eval for skill evals and Context health, pyte
  for the phone's terminal view) — release axor-wrap 0.5.2 before this.

## 0.7.21 — 2026-12-03

### Added
- **Pair a phone from the laptop's console — no terminal.** Sessions has a
  "Pair a phone" button (not on a phone). On the laptop itself, the page asks
  the laptop's Axor directly on 127.0.0.1 (axor-wrap 0.5.1's loopback API,
  ports 47821–47823, answering this plane's origin only) for a pairing, draws
  the QR itself, and says the three steps: open the plane on the phone and
  sign in to the same account, scan, done. When the phone answers, the page
  shows the short code both screens show and pairs on "Same code"; the phone
  then shows under "paired with this laptop". The code and the laptop's key go
  from the laptop to the page and the phone's camera, never through the plane
  (docs/remote-sessions-e2e-v0.1.md §3.1). On a computer that is not the
  laptop: "open this page on the laptop itself". The QR is drawn with
  `qrcode-generator` (MIT, no dependencies).
- **A laptop connected to another workspace is said out loud.** When the
  laptop this browser runs on reports to another workspace (or on another
  person's key), Sessions, the new-session form and the laptop picker say so
  and offer Connect to reconnect it here. With no laptop in the workspace,
  Sessions says that, and that one set up already reports elsewhere. A phone
  pairing with a machine its workspace does not have is told the same.
- `site/install.sh` gives `axor-wrap connect` the terminal when there is one,
  so it can offer the pairing QR at the end of setup (a piped `curl … | sh`
  had only the pipe); with none, nothing waits.
- **New tree run is a short form**: the task; a recipe — "quick: one agent",
  "plan → build → review", "Claude builds, Codex reviews", "3 attempts, keep
  the best", the workspace's own, or "auto: pick for the task"; where (one of
  the laptop's folders, or a new folder by name); "ask me after the plan";
  Run. The node editor is folded under "customize", opened on the recipe's
  nodes; a customized tree is saved under a name as a team recipe
  (`/v1/tree-recipes`, kept per workspace) and listed with the built-in ones.
  The YAML copy and the old `#/trees` links work as before.
- **Auto picks the recipe on the plane, deterministically** (no model call):
  a team recipe whose name the task mentions, else a short list of rules on
  the task's words (a small change → quick; auth, payments, migrations… → a
  second agent family reviews, on a plan that runs one; "faster", "try"… →
  three attempts), else plan → build → review. The pick and why show before
  Run and on the run ("recipe: Claude builds, Codex reviews — it touches
  auth: …").
- **A new folder**: with no repository known on the laptop (one set up from
  the home folder), "new folder" is the default; the laptop makes it under
  its projects folder and git-initialises it.
- **A fallback agent per node** (default in every recipe: Codex ↔ Claude
  Code), editable under customize; a node taken over by its fallback is said
  on the job and on the tree's page.
- **Waiting after the plan**: the run shows its plan with Continue and Stop —
  in the builder's list and on the tree's page, so from a phone too
  (`POST /v1/machine-jobs/{job}/continue`).

### Changed
- No `axor-wrap host pair` anywhere in the console (nor its PowerShell
  variant): an unpaired machine says "on the laptop, open Sessions and press
  Pair a phone"; an expired pairing on the phone, to press it again.

### Fixed
- **A new machine's first heartbeats no longer race into an HTTP 500.** Its
  worker and sessions host heartbeat at once; the UPDATE-then-INSERT let both
  insert, and the second failed on `machines_pkey` (UniqueViolation). The
  heartbeat is now one `INSERT … ON CONFLICT DO UPDATE`, with the owner check
  in the same statement (another person's machine id is still a 409).

## 0.7.20 — 2026-12-03

### Changed
- **Settings: the workspace's security area reads in seconds, on a phone too.**
  What the Business plan adds (single sign-on, provisioning, a shorter
  sign-in limit) is one line with one link, instead of a greyed block under
  each; on the plan each shows its controls as before. Sign-ins are one
  sentence and a "sign everyone else out" button (still confirmed). Machines
  and their people list each machine by name with a status dot and its
  person, and laptops' coding sessions by person and the date they were
  matched; the raw ids are only in a tooltip. Operator keys fold under
  "advanced: operator keys", with one line on why you would want them; a key
  shows whose it is, when and where it was made, and its fingerprint, with a
  small "revoke". On a phone it says to make a key on your computer.
- **Which machines trust an operator key, said as it is.** "Not vouched for —
  machines trust it only if it was in their connect command" was out of date:
  since axor-wrap 0.4.7 `connect` pins every key the plane lists. A key now
  says that machines connected after it was made trust it, and ones connected
  earlier do once a key they trust vouches for it.

## 0.7.19 — 2026-12-03

### Fixed
- **Incidents on a coding workspace** no longer offer "test the example agent":
  that example is a production agent (a support bot whose search breaks), and
  the button switched the console to it.
- **Agents' views follow the journey.** Production agents no longer get team
  memory or pair sessions under Agents (a coding team's), and coding agents no
  data across sessions — "show everything" widens the sections, not these.

## 0.7.18 — 2026-12-03

### Added
- **Windows without WSL.** `site/install.ps1`: in PowerShell (5.1 or 7),
  `& ([scriptblock]::Create((irm https://useaxor.net/install.ps1))) <plane> <key>`
  installs uv if missing, then axor-wrap (0.5.0+), and connects; the key is
  never printed. The setup block's Windows tab says "Open PowerShell (Windows
  key, type PowerShell, Enter), paste, press Enter" with that line; agents run
  in WSL still use the Linux line inside Ubuntu. The landing says the same.
- **A machine's heartbeat says its system and whether it offers remote
  sessions** (`platform`, `capabilities`; migration 0045; null until an
  axor-wrap says). A Windows laptop shows on Sessions as itself — "sessions
  from the phone: not on Windows yet" — instead of the setup block or a pairing
  it could not complete.
- **Sessions from the phone on Windows.** A Windows laptop whose axor-wrap
  offers remote sessions is a host like any other: shown, and offered
  pairing. What to type there is said for PowerShell — "on the laptop, in
  PowerShell: axor-wrap host pair" — and how to start a session the phone can
  type into: in any terminal on the laptop (connecting it set that up), on
  an empty host; a read-only one was started before that — start it again in
  a new terminal. No command to type for it. A new session can open in its "console window"
  (or WezTerm). A build that does not offer them keeps "not on Windows yet".

## 0.7.17 — 2026-12-02

### Changed
- **Setting up a laptop is one line, one key.** `curl -LsSf
  https://useaxor.net/install.sh | sh -s -- <plane> <key>` installs uv if
  missing, then axor-wrap (0.4.7+, which pins the operators' keys itself), and
  connects. The setup block says where to paste it (macOS Terminal, a Linux
  terminal, Ubuntu on WSL) and keeps the two commands folded as "step by
  step". No `--operator-key` in any command the console shows.
  `/v1/coding/operator-keys` takes a read or an ingest key.
- **Signed out, the app is the sign-in screen at any width** (Pricing and
  invitations still open); the landing's "sign up" opens on creating a
  workspace.
- **Empty Agents page**: one "Show an example"; "New tree run" only with a
  laptop of yours connected.
- **Skills on a phone**: no "check one before installing" (a skill is installed
  on the computer); the team's skills are still switched from the phone.

### Fixed
- Landing: no Axor Lab mention; command blocks wrap instead of scrolling
  sideways.

## 0.7.16 — 2026-12-02

### Changed
- **Skills is one list.** Each skill says where it is (on your laptop, on for
  the team, a newer upload waits, turned off for the team) and has only the
  buttons that apply: Check, Try it, Turn on for the team, Update, Turn off.
  Results open under the row; "how it works" and the by-hand commands fold.
- **Skill evals: picked, not typed.** The skill comes from the laptop's report;
  agent and model are picked (one model list shared with the tree builder, the
  model checked like a tree node's); "done when" has presets.
- **No setup commands on a phone.** Where a page would show install/connect
  commands or a key, a phone (or the installed app) shows one line and "Send
  the link to my computer". Long keys are shortened on screen, copied whole.
- **Settings on the hosted plane** names the plan; the license file block is
  for self-hosted planes only.

### Fixed
- Incidents lists the workspace's own agents; the examples' and the demo
  node's items only once an example was asked for (`?examples=1`).
- An empty Agents page no longer draws the examples' map.
- Replay search on a phone: each step is a card, not squeezed columns.
- Policy exceptions and trusted sources: an empty field says what to type
  instead of the button silently doing nothing.

## 0.7.15 — 2026-12-02

### Changed
- **Agent trees are part of Agents.** A tree run is one row in the Agents list
  (task, agents, status, last active) — finished and traced-only runs included —
  and its page opens inside Agents (`#/govern/tree/<id>`). "New tree run" sits
  beside "Connect your first agent" and in the list header. The separate
  "agent trees" tab is gone; old `#/trees` links still land on the right place.
- The tree page fits a phone's screen.

## 0.7.14 — 2026-12-02

Set the laptop up once, then the console.

### Added
- **No terminal after setup.** Connect → coding is one block (install and
  `axor-wrap connect`, which sets up the hooks and a background daemon with
  axor-wrap 0.4.6). After it, from the console: Context health runs on your
  laptop ("Run on <laptop>"), Skills can be checked, tried and shared with the
  team, trees and skill evals run in the repository you pick. A shared picker
  chooses the laptop and one of the repositories it reported. Commands and JSON
  are only in closed "by hand" folds.
- **Pairing a phone gives it full rights**; in Sessions a paired device can be
  set to view only or removed.

### Changed
- **Agents with none connected:** "Connect your first agent", "Show an example",
  and the live demos folded under plain names. Agent trees has one way to the
  builder.
- **Inbox** asks only about the workspace's own agents: no demo incidents, and
  no vouching for keys while nothing checks a signature.

### Fixed
- "Continue as a guest" on an iPhone asks again when Safari drops the request,
  and a failure says why; the sign-up greeting no longer outlives the account.

### Upgrade
- Migration 0044 (the repositories a laptop reports) runs on start.
- Run checks, skills and trees from the console with `axor-wrap` 0.4.6 on the
  laptop; an older one is shown "update axor-wrap".

## 0.7.13 — 2026-12-01

### Added
- **Agent trees from the console.** Agent trees → New tree run: a task, the
  nodes (agent, model, how many, read-only or writing, what each takes), a
  "planner → readers → implementer" preset, and Run on one of your machines —
  `axor-wrap worker` (0.4.5) runs it there. The YAML is a "copy as file" fold.
- **The proxy takes its policy from the plane.** With no `--config` /
  `--manifests`, `axor-proxy` reads its tools and manifests with its own key
  (`GET /v1/plane/{node}/policy`) and re-reads them (every 15 s,
  `AXOR_POLICY_POLL_S`). Onboarding has nothing to download any more.
- **A tool's new address needs an operator's signature.** Rules follow the plane
  live; a changed or new tool address takes effect only when a trusted operator
  key signed it (Policy → "Sign and approve"). Until then calls keep their old
  address and a new tool is refused.
- **Forms instead of hand-written config:** "Safe to ship?" tries a change per
  tool; context health builds its file from a form; the license is a file you
  drop; SAML metadata is fetched from the provider's URL; the skill's folder
  fills the dry-run command; the Python, LangChain and Claude snippets are the
  few lines they need, with their values filled in.

### Changed
- **Sign-in:** one main action (SSO and the reset are secondary), a password iOS
  fills in works, "continue as a guest" where the plane has guests, and no
  access-token option where people have accounts.
- **A confirmed e-mail** is needed to invite people and to pay by card, where the
  install can send the confirmation link.

### Fixed
- Two telemetry posts on a node's first report of a day no longer answer 500.
- The plane keeps a reputation snapshot as axor-sentinel read it, so counts and
  alerts see one spelling.

### Upgrade
- Migration 0043 (which job kinds a machine's worker runs) runs on start.
- Trees from the console need `axor-wrap` 0.4.5 on the machine; an older worker
  is not offered one.

## 0.7.12 — 2026-11-30

The console as an installed phone app.

### Changed
- **Sign-in survives a relaunch of the installed app** (an installed app is one
  app, protected by the app lock); a browser tab keeps its own sign-in as before.
- **Signing in is a screen of its own** (`#/signin`), at every width; Settings
  no longer holds a sign-in form. Signed out on a phone, it is the whole app.
- **The phone header** is the mark and the account; Settings, learn and the
  connection status are in More. Nothing draws under the status bar.
- **Coding ⇄ Production switch** at the top of More (and in the desktop
  sidebar); the phone's bottom bar follows it.
- **Pricing:** a paid plan signed out says "Sign in to get <plan>" and comes back
  to the checkout; only Enterprise keeps the e-mail.
- **One language:** the phone screens and push titles are in English.
- A refused new session shows the laptop's reason in the form (QA-518).

## 0.7.11 — 2026-11-30

### Fixed
- **Push turns on in Chrome when its subscription is on `jmt17.google.com`.**
  Chrome hands out FCM addresses there too; the plane took only
  `fcm.googleapis.com` and refused the rest with "endpoint is the https://
  address of a browser's push service".
- **`AXOR_PUSH_CONTACT` reaches the backend.** It was read by the backend and
  documented in `.env.example`, but neither compose file passed it to the
  container, so setting it changed nothing (and Apple refuses pushes without a
  real contact).

## 0.7.10 — 2026-11-30

### Added
- **The console on a phone.** Installable as an app (PWA), with an app lock
  (Face ID / fingerprint through WebAuthn, on this device), a bottom bar, and
  **Inbox**: what waits for the person — held messages, approvals, sessions
  that ask — in one place (`GET /v1/inbox`).
- **Remote sessions.** The terminal agents on your laptop (Claude Code, Codex)
  on your phone: read them, answer a prompt, type, open a new session. The
  laptop runs `axor-wrap host` (axor-wrap 0.4.3); pairing is a QR code and a
  short code you confirm on the laptop, and everything after it is end-to-end
  encrypted — the plane relays it and cannot read or forge it. What a device
  may do is set on the laptop. Limit, said plainly in
  `docs/remote-sessions-e2e-v0.1.md`: the plane serves the web client, so this
  protects against a compromised relay or backend, not a plane that serves
  altered page code.
- **Push notifications.** Agents' held messages and approvals from the plane,
  and sessions that wait for you, sealed by the laptop. Turned on per browser in
  Settings or from Inbox; sent only to the browsers' known push services.
- **`@axor/client`** (`packages/axor-client-ts`): the console's API client as a
  package, for the coming native app.

### Changed
- **MCP servers:** a viewer reads a change but is not offered Approve / Reject;
  after an approval the panel counts agents, not commands; "awaiting approval"
  counts only changes nobody decided (QA-514, QA-515, QA-516).
- **Signing out** turns push off on this browser and forgets its remote-session
  keys; the app lock's "sign out" wipes every credential the device holds.

### Upgrade
- Migration 0042 (push devices; whether a machine encrypts) runs on start.
- `AXOR_PUSH_CONTACT` (optional): a `mailto:` or `https:` contact the push
  services see; Apple refuses pushes without a real one.

## 0.7.9 — 2026-11-30

### Added
- **MCP tool pinning.** A server registered through the proxy is fingerprinted
  — every tool's name, title, description, schemas and annotations — and a
  change after that waits for a person: in guard mode a new or changed tool is
  not listed in its new form nor called until an operator approves exactly that
  change, in observe mode it is reported. Policy → MCP servers shows each
  server's status and what changed (descriptions word by word, schemas line by
  line); one approval covers every agent that sees the same snapshot and is
  delivered as a signed command the proxy checks with its own keys. A drift
  is an alert (`mcp_drift`), a decision is on the audit trail. Approving is
  never behind a plan.

### Changed
- **The guard proxy checks pause and stop signatures** against
  `AXOR_OPERATOR_KEYS` when they are set; before, its plane link took them on
  the plane's word.
- **Contact addresses are on `useaxor.net`** (`security@`, `sales@`,
  `hello@`) on the site, in Pricing and in SECURITY.md; a shared receipt
  links to `useaxor.net`.

## 0.7.8 — 2026-11-29

From a second walk of the self-hosted path.

### Fixed

- **A self-hosted card plan bought or switched to with the page closed now
  arrives.** Over a license already held it stayed out until the renewal
  window, up to a month. The install fetches what its subscription is paid for
  on the license sweep and whenever Pricing opens; the same license is not
  reinstalled.
- **Self-hosted card plans switch in place** ("Switch to…", the same
  subscription, prorated), as on hosted, instead of a second checkout paid in
  full.
- Copy: the license sweep is hourly; Settings → billing does not speak of a
  sent license file where a plan arrives by itself; README → Upgrades replaces
  the empty licence lines of an older `.env`, with the commands.

## 0.7.7 — 2026-11-29

From a walk of the self-hosted path as a new customer.

### Added

- **A plan bought by card on a self-hosted install arrives by itself.** The
  checkout carries the sha256 of a secret the install keeps
  (`POST /v1/license/checkout`); after the payment the install fetches its
  license with the secret (`POST /v1/license/claim`, from the page that paid
  and from the license sweep) and renews it every period. Needs axor-billing
  0.1.2. Before, the first license was only mailed: with no mail, the buyer
  paid and got nothing.

### Changed

- **deploy/self-hosted:** `.env` carries the vendor's public key, the renewal
  URL and usage reporting (counts only, sent only once a plan is bought);
  compose passes the renewal settings to the backend (they never reached it);
  `bootstrap.sh` pins the release the clone is on (it installed 0.5.0); the
  README says how an upgrade moves the pin and how a plan is bought and
  renewed. An install from before 0.7.7 copies the three licence lines from
  `.env.example`.

### Fixed

- After paying, Pricing on a self-hosted install says the license is being
  fetched, not that the payment provider will turn the plan on; Settings →
  license can fetch it now; a card checkout an install is not set up for says
  what it lacks.
- Free: a second governed node's row names Team Workspace, not the Coding plan.

## 0.7.6 — 2026-11-29

### Changed

- **The free plan operates one governed node.** The first production agent
  to report is the one the plane operates. Another connects and stays
  protected (its calls are checked and the dangerous ones blocked) and its
  activity shows, but a command to it (pause, stop, cap, intervene, cascade
  stop) gets 402 `plan_required` (`governed_node`); its panel points to Team
  Workspace. Coding sessions, tree runs, demo nodes and examples do not count.
  Paid plans are unchanged.
- **The tour's examples leave with the tour** once the workspace's own agents
  have reported (`DELETE /v1/demo/examples`), instead of staying listed beside
  the team's work (QA-466). Before that they stay; a demo plane keeps them.

### Fixed

- Settings → billing: the month table fits a phone with a four-digit amount.

## 0.7.5 — 2026-11-28

### Changed

- **The example fleet beside your own agents** is badged and hideable, and no
  count, chip, headline or incident menu includes it ("needs attention", "needs
  you", Free's node count).
- **Commands to an agent that never reported are refused** (404) and make no
  fleet entry. The recorded example tree takes no commands and says so; the
  live demo tree is listed on #/trees, and its cascade stop reaches the nodes
  it spawned.
- **Identity follows a plan moved down within the same period**, once the
  plane holds the lower license. A move down says what the workspace loses
  before it is confirmed; plan changes on the audit trail are in words; the
  running month in the billing table says it is an estimate.
- **Tool policy:** the workspace's copy on the plane is the only one. A tab
  edits only what it read, and a failed read, a 409 or a 403 stops its saves.

### Fixed

From a fourth, journaled QA pass over the hosted plane and a real machine:

- A duplicated tab no longer ends the sign-in in both tabs: tabs share one
  refresh, and identity accepts a just-rotated refresh token for a few seconds.
- Chaos tests armed on coding agents stay listed until the agent answers
  (needs axor-wrap 0.4.2); skill evals with no difference say so; Settings
  lists worker machines; memory changes count their own sessions.
- A guest's claim moves the guest's own work, not the examples, and a
  duplicate tab of a claimed guest says the work moved.
- Viewers are offered none of the write controls on runs, health, chaos tests,
  skills and keys; a command refused for want of an operator key offers to
  make one.
- Failed and offline requests, refused tokens, missing license fields and MCP
  discovery failures are said in words; session end and sign-in leave no stale
  state behind; local times carry their zone.
- Phones: tree rows wrap, checkboxes keep their size; dialogs take focus and
  close on Escape.
- Trusted sources refuse shared hosting from the public suffix list; the proxy
  never names the plane's address in a refusal; no tool credential is sent in
  plaintext to a plane that takes sealed ones only.

## 0.7.4 — 2026-11-28

### Added

- **Change the plan in place.** On a plan paid by card, Pricing offers
  "Switch to …": the workspace's one subscription moves to the other rung
  (`POST /v1/license/plan`, through the vendor's billing service) instead of a
  second checkout. Needs axor-billing 0.1.1.
- **Revocations take effect within seconds.** Identity publishes a revocation
  feed (ended sessions, membership epochs) the plane checks: removing a
  member, changing a role or logging out no longer waits for the access token
  to expire. Reusing a rotated refresh token ends its whole session. Identity
  migration `0012_revocations`.
- **Optimistic concurrency** on the coding policy and the tool policy: a stale
  tab gets a 409 naming what changed, never "saved".

### Changed

- **Billing reads as a bill:** one month-by-month table on every plan (Free
  included), each month opening to its statement; on Free, one line for the
  paid plan that fits.
- **Roles:** a 403 is never resent after a refresh; viewers are not offered
  write controls; the license, vault setup and plan are the owner's; a guest
  is not an admin; on Free the brake holds "your agents".
- **SQLite** runs with write-ahead logging and a busy timeout: a read meeting a
  write no longer fails with "database is locked".
- The governed demo node stays 10 minutes and says when it left.

### Fixed

From a third, journaled QA pass over the hosted plane:

- An upgrade bought mid-period reaches identity (SSO, SCIM and the session
  limit unlock on Business/Team); boot hands held licenses to identity again.
- Every chaos mode finishes; Safe to ship? no longer passes a run that used a
  refused tool; a revoked operator key is named as revoked.
- Sign-up validates lengths and creates user and workspace together; the
  e-mailed invite link opens the invite page; sign-in errors in the URL are
  fixed words; a guest restart backs off.
- A failed read says so instead of offering defaults; the tour follows the
  workspace's journey; "make it a rule" on the example writes nothing; trusted
  sources refuse public-suffix wildcards and user-content hosts.
- The audit trail records who acted in which role, and upgrades.

## 0.7.3 — 2026-11-27

### Fixed

From a second exploratory QA pass over the hosted plane:

- **A malformed link no longer blanks the app**; a page that fails to render
  says so beside a working app.
- **The tour's example seeding no longer fails at random**: two reseeds of one
  demo run take turns.
- **"Spawn a governed demo node" appears in Control**: its heartbeats carry the
  credential its run was uploaded with.
- **The product's example team memory is read-only.**
- **Signing:** facts and cascade stop are signed by the browser's own operator
  key, like every command; commands record the operator who signs them; one
  name, "operator keys".
- **Roles:** viewers, members and admins are not offered actions their role
  cannot take (keys, alerts, the vault's owner-only forms).
- **Settings and sign-in:** webhook refusals no longer reveal internal
  addresses; webhook URLs are limited (500); a session that cannot refresh says
  "sign in again"; identity logs why an SMTP server refused a message; a guest
  is not asked for what a guest cannot have.
- **Double-clicks** send once on every button that creates something; the tour
  ends on Escape; the in-app dialog keeps focus inside it.
- **Operating screens:** real timestamps on governed demo events, one local time
  format, the activity feed in order, cap values validated, Replay search
  limits, `#/catch?auto=1` opened directly works, Trusted sources refuses paste
  sites and Q&A forums, a just-shared link is no longer briefly called revoked,
  and layout fixes at 390px.

## 0.7.2 — 2026-11-27

### Added

- **A workspace makes its own vault tokens.** Without a deployment
  `AXOR_VAULT_*_TOKEN`, a workspace admin mints its own token for dispensing
  tool credentials and for requesting signatures (Settings → security; shown
  once, only its hash kept, replacing it cuts off the old one). From then on
  that subsystem asks for it in the `X-Vault-*-Token` header axor-proxy already
  sends. A deployment token still rules every workspace. New:
  `/v1/vault/tokens…`.

### Fixed

- **No native dialogs.** Every `confirm()` / `prompt()` (stop, cap, replan,
  inject, holds, revokes…) is an in-app dialog: Enter confirms, Escape cancels.
- **Days are the viewer's local day** where they come from a full timestamp
  (invites, legal holds, SCIM and machine keys); calendar dates stay as given.
- **18 layout utilities used across the UI were never defined** (`mb-4`,
  `px-3`, `flex-1`, …): stacked cards no longer touch. A test now fails on any
  layout utility the stylesheet does not define.

## 0.7.1 — 2026-11-27

### Changed

- **A hosted plane takes only sealed tool credentials.** With `AXOR_HOSTED`,
  vault enrol and rotate refuse a plaintext `secret`: a credential comes sealed
  to the workspace's own key (`axor-proxy vault keygen`, then `sealed_secret`).
- **The security posture fits a plane with many tenants.** On a hosted plane it
  reports command signing by each workspace's own keys, sealed credentials,
  and vault tokens per workspace as not offered yet — instead of asking for a
  deployment operator key, deployment vault tokens and `AXOR_ORG`.

## 0.7.0 — 2026-11-27

### Added

- **Run history by plan on the hosted plane.** A workspace's runs are kept for
  its plan's window: Free 7 days, Coding and Business 30, Team 90, Security a
  year, Enterprise as long as it chooses. The window follows the license held,
  even an expired one, so a renewal that slips by a day does not cut history
  short; `AXOR_RETENTION_DAYS`, when set, is a ceiling. Self-hosted planes keep
  their own `AXOR_RETENTION_DAYS` as before. Pricing and Settings → billing say
  what is kept; `/v1/license/entitlements` carries `retention_days`.

### Changed

- **An open legal hold stops run pruning too**, not only the audit trail's.
- **Trusted sources refuse a newly added code host** (github.com, gitlab.com,
  bitbucket.org, codeberg.org, githubusercontent.com and their subdomains). One
  a team already trusted stays until it is removed.
- **One install command for axor-wrap across the app**; the worker's is
  `uv tool install --upgrade 'axor-wrap[plane,eval]'`.
- **Times are shown in the viewer's local time** everywhere.
- The prod compose file passes `AXOR_SMTP_URL` / `AXOR_MAIL_FROM` to the plane.

### Fixed

From an exploratory QA pass over the hosted plane:

- A demo node or tree spawned from the page lands in the spawner's workspace
  (`X-Axor-Upload-Token`), and the in-app experiment finishes on a proxy that
  guards its control surface; a refused upload or claim is reported in words.
- A refused request shows the plane's own reason, never a raw body — every
  screen. A 403 is retried after a token refresh only for a scope refusal, so
  failed POSTs are no longer sent twice.
- A new tab signs in instead of showing "signed in" while every request fails.
- The product's example skill can never be turned on for the real team.
- A guest refused for too many visitors (429 now carries `Retry-After`) is told
  so and let in when allowed; requests wait for the session instead of firing
  a burst of 401s on load.
- Back / forward move Connect and Pricing; Replay keeps `?cursor=` in step.
- Prices agree between Pricing, Connect and Enterprise; the calculator only
  climbs the ladder and sends very large fleets to Enterprise; the $0.00 card
  checkout explains itself.
- Form validation: numeric fields hold what is typed and refuse what is
  invalid; long values carry their limits and wrap; double-clicks make one key,
  invite or subscription.
- Layout: the topology graph is as tall as its rows, graph labels are not
  clipped, the signed-in header fits a phone, Settings → security cards stay in
  their column.
- Smaller fixes to Settings, audit, alerts, Safe to ship?, Control, the example
  fleet and Incidents.

## 0.6.2 — 2026-11-26

### Added

- **Run a skill eval from the UI, on your own machine.** Skills → Does a skill
  help? queues the eval on your `axor-wrap worker` (axor-wrap 0.4.1:
  `pip install 'axor-wrap[eval]'`, then `axor-wrap worker` in the repository)
  instead of handing out a script to paste. The page shows how far along it is,
  cancels it between runs, and opens the report. A job runs only on its
  owner's machine — it starts a coding agent and a shell command there — and a
  machine that goes quiet loses its job, which is never re-run on its own.
  New: `machines`, `machine_jobs` (migration 0040), `/v1/machines…`,
  `/v1/machine-jobs…`.

### Fixed

- **The account menu** says who is signed in and which workspace, and points
  to Settings for the team, who may, sign-on and keys — the whole of them in a
  300px popover ran off the bottom of the screen.
- **"planned" chips** in Pricing no longer stretch into ovals beside a
  two-line feature (`items-baseline` was used but never defined), and
  Control's spawn buttons no longer touch.

## 0.6.1 — 2026-11-26

Fixes from the first card payment on prod. Nothing touches enforcement.

### Fixed

- **A hosted guest is told to sign in to pay by card.** The plane refuses a
  guest `/v1/license`, so Pricing had no organization to name and the paid
  button stayed a mailto that, with no mail client, did nothing.
- **The frontend's healthcheck** asks `127.0.0.1`, not `localhost`: in the
  image `localhost` resolves to `::1` first and nginx listens on IPv4, so a
  serving frontend read "unhealthy". Root, prod and self-hosted compose.
- **`backup.sh`** writes the axor-billing copy owner-only, like every dump
  (`docker cp` keeps the container's mode and ignores `umask`).

### Changed

- **Requires axor-eval 0.3.3**: a made-up result in live work — a tool that
  really failed, a call the operator held — is a case too, as Incidents and
  the live-work receipt show.
- CI runs its tests again: `ruff` had stopped the job before them, and a
  stale-monitor test raced the app's own background sweep.

## 0.6.0 — 2026-11-26

A workspace can pay by card: the ladder is sold through Paddle, and the plane
does its half of the vendor licensing service (axor-billing) — reports the
usage it is billed for, renews and hands identity the plan it pays for. Agents
of a pair can write to each other. Nothing here touches enforcement.

### Added — card payments

- **Checkout in Pricing.** A paid plan opens Paddle checkout naming who the
  license is for (`licensed_to`: the tenant on hosted, `AXOR_ORG` on an
  install) and whether this is the vendor's hosted plane (`AXOR_HOSTED`, now
  in `/v1/license/status`). `VITE_PADDLE_CLIENT_TOKEN`, `VITE_PADDLE_ENV` and
  `VITE_PADDLE_PRICES` are build arguments the release passes from repository
  variables; unset keeps the mailto / `VITE_CHECKOUT_URL` link.
- **Usage report carries developers** (`included_developers`,
  `active_developers`, `billable_developers`, as the invoice counts them):
  Coding and Business are billed per developer.
- **Identity follows a renewal.** A license the plane installs on its own — a
  renewal, or an operator's for a tenant — is handed to identity's new
  `POST /v1/orgs/{id}/license/renewal` (no caller; vendor-signed, this
  workspace, in date, later than the plan in force), so single sign-on and SCIM
  no longer lapse at the old date. `AXOR_IDENTITY_URL`, defaulting to
  `AXOR_IDENTITY_JWKS_URL`'s origin.
- **deploy/prod**: `AXOR_HOSTED`, `AXOR_LICENSE_RENEWAL_URL`,
  `AXOR_USAGE_REPORTING` for the backend; optional Caddy `sites/*.caddy`;
  `backup.sh` saves axor-billing's database when it runs on the host.

### Security — card payments

- **The renewal request carries the license in force** (`license_json`), not
  only its name: a vendor answering a bare organization name would hand any
  stranger that organization's paid license and bill it on their word.

### Added — agents of a pair, to each other

- **Agent-to-agent messages.** A coding session's agent writes to a peer
  session's agent through the sidecar (`axor-wrap`'s `axor_pair`): another
  session of the same developer, or one joined by an open pair either way
  round. Provider-blind — Claude Code to Codex and back.
  `GET /v1/coding/peers/{node}`, `POST /v1/coding/notes/{node}/send`,
  `GET /v1/coding/notes/{node}/with/{peer}`.
- **Manual or auto, per developer.** Between one developer's own sessions a
  message is given at once. From a teammate's agent it waits for the
  receiving developer's OK (`manual`, the default) — they are told in their
  agent and send it on or dismiss it on the session panel — or goes straight
  through (`auto`). `POST /v1/coding/say/{node}/held/{id}`,
  `GET|PUT /v1/coding/say/{node}/mode`.
- **The sender's taint rides with the text** (`pair_notes.taint`), shown on
  the session panel and in the pair feed; every message, OK, dismissal and
  mode change is on the audit trail.
- Migration `0034`: `pair_notes.from_node`, `taint`, `held`, `dismissed_ts`,
  `told`.
- **The pair feed is live, both ways.** `GET /v1/pair/{token}/stream` (SSE,
  resumes from `Last-Event-ID`) pushes each step as the sidecar reports it,
  the notes whenever one is sent, given or decided, and the hold — the page
  no longer polls every two seconds. The feed shows the developer's requests,
  what the agent says on the way, and its edits as diffs (Edit, MultiEdit,
  Write, Codex's apply_patch), beside the calls, checks and answer it showed.

### Security

- **What widens for a coding agent must be signed.** A sidecar connected with
  operator keys (`axor-wrap connect --operator-key`) takes the team's rules,
  observe mode, exceptions, trusted sources and team skills only from a policy
  an operator signed. The plane serves the document to sign
  (`GET /v1/coding/policy/document`), keeps the signature
  (`PUT /v1/coding/policy/signature` — refused when stale, not newer, or not
  verifying against the plane's keyring) and serves it with the policy; team
  skills are named by the hash of their files. The policy screen says whether
  what stands is signed, and signs it when the browser holds a signing key.
- **Operators sign from their own browser.** Settings → "make a signing key
  in this browser": an Ed25519 pair made by WebCrypto, private half
  non-extractable in IndexedDB — the plane keeps only the public half, bound
  to the account (`operator_keys`, migration `0038`; `GET|POST /v1/operators`,
  `DELETE /v1/operators/{id}`). Commands, the coding policy and notes are
  signed with it; the plane checks them against it as against its keyring,
  and records the signature for the node. A compromised plane cannot sign.
- **A vouch instead of a reconnect.** An operator vouches for another's key
  (`PUT /v1/operators/{id}/endorsement`, signed with their own); machines add
  a key only when one they already trust vouched for it, transitively.
  Revocation is served and taken unsigned — it only narrows — and a machine
  whose every key is revoked trusts nobody, never the plane.
- **Connect in the signed posture by default.** The Connect page, "My keys"
  and the laptop key preset put the plane's operator keys into `axor-wrap
  connect` (`GET /v1/coding/operator-keys`) and show their fingerprint; a
  plane with none says it signs nothing yet. An already-connected machine
  runs the same command again, without `--key`.
- **Signed notes.** "Say to your agent" and pair notes carry an operator's
  signature when the browser can sign (`pair_notes.signed`, migration `0036`);
  a sidecar with operator keys gives an unsigned one as outside text.
- **Whose machine is whose** (`developer_identities`, migration `0035`): a
  machine's developer id is bound to the person whose own key first reports
  it; a second claim disputes it and it names nobody until an owner or admin
  settles it (Settings, `GET|PUT /v1/identities`). Sessions are read through
  the bindings, never rewritten.
- **A tamper-evident audit trail.** Every custody-log row carries the hash of
  the row before it (`vault_audit.prev_hash`, `row_hash`, migration `0037`);
  `GET /v1/audit/verify` and the audit screen show whether it is untouched, or
  the first row where an edit, a removal or an inserted row breaks it.
  Retention pruning the oldest end keeps it whole. The compliance pack carries
  the chains' heads, and is signed by default when the browser holds a signing
  key.

### Fixed

- The config builder said a catastrophic call is "refused unless a person
  approves it" — no approval exists on the plane. It now says what is true:
  refused, unless the agent's own approval hook (axor-core escalation) grants
  that one call.

## 0.5.0 — 2026-11-23

The paid ladder becomes real: a workspace can be signed into by a company's
identity provider, say who may do what, and hand a reviewer one document for a
period. Nothing here touches enforcement — every gate, taint decision and
fail-closed default is where it was.

### Added — the Business plan

- **Single sign-on per workspace**, over OpenID Connect or SAML 2.0. A
  workspace claims only e-mail domains proved by an owner's or admin's own
  verified address; public mailbox domains are refused. Enforcing it takes
  passwords and GitHub/Google away from those domains while the owner keeps a
  password, so a misconfigured provider never locks the workspace out. SAML
  carries signed AuthnRequests, assertions encrypted to the workspace's own
  key (RSA-OAEP only), sign-in started from the provider's dashboard, and two
  certificates while one rotates.
- **SCIM 2.0 provisioning.** The provider creates people, deactivates them,
  renames them and changes their address; its groups map to roles. A person it
  deactivates loses their membership, their sessions in that workspace, and the
  keys their machines report with.
- **Who may** — stop a teammate's session, pull the team's brake, grant
  exceptions, change skills or memory, operate production: granted to members
  as a whole or to named people.
- **The whole audit trail**, with CSV and JSON-lines export, the workspace's
  own retention, and a monthly report of who acted on whose agent. Acts on
  people and sign-in reach it from the login service, which posts them with a
  short-lived token only it can sign.
- **Session limits** — how long a sign-in lasts, counted from the sign-in
  across refreshes, and signing everyone else out at once (that one on every
  plan).

### Added — the Enterprise plan

- **The compliance pack**: any period of the whole governed surface as one
  document — what was governed, every intervention with who and why, the
  attestations, policy and access changes, credentials — each section naming
  its source, with a table of what each answers and a sha256 over the body.
  Readable as a self-contained page or saved as JSON, and signable through the
  vault's own signing custody.
- **Legal hold**: while one is on, nothing on the audit trail is pruned,
  whatever retention says. Placing and lifting one are on the trail.

### Added — coding agents

- **Agent trees by stage**, with a Claude Code subagent shown under its session
  and an activity feed of one line per call.
- **Session controls**: pause or stop a tree as a whole, say something to your
  own agent, pull the team's brake. Held calls are counted as control, not as
  refusals.
- **Pair sessions by invitation** — a teammate does not operate someone else's
  session uninvited.
- **Developer seats**: a limit an admin sets, this month's bill as it stands,
  and what each plan would cost from the workspace's own usage.
- **Policy exceptions and trusted sources**, and incident triage.

### Added — deployment

- **`deploy/offline`**: one archive — images, stack, installer, a manifest of
  every image digest and checksums — that installs on a machine with no route
  out. TLS there is your own certificate or Caddy's local CA; ACME is off. A
  compose override pins every image to what was loaded.
- The login service's settings reach the self-hosted and production compose
  files: its public address, the vendor key, the plane's address for SCIM key
  revocation, GitHub/Google and mail.

### Changed

- **No paid rung includes developer seats.** Seats are one product and
  governed nodes another: a rung says how many production agents it covers and
  at what price, and a developer who runs coding agents is a Business seat on
  top. Team used to include five, which made it Business plus $99 and strictly
  better.
- A member steers agents with their own key; a removed teammate loses theirs.
- Onboarding connects a machine with one command instead of shell exports.
- Examples step aside for good once the workspace's own agents report.

### Fixed

- A plain `docker compose up` no longer stops on Axor Lab's control token:
  compose reads the variables of services behind an inactive profile too, so
  both installers now always generate it.
- A session's title and profile, sent at once, both land.
- A pair opened on someone else's session before invitations let nobody in.
- Only what a guest did moves into the account that claims it.

### Requires

- axor-core 0.13.1, axor-eval 0.3.1, axor-wrap 0.4.0 (the pin moves to
  `>=0.4,<0.5`), axor-sentinel 0.4.3, axor-probe 0.2.1.

## 0.4.0 and earlier

Before this file. See the git history and the GitHub releases.
