# Team runner plan

Goal for v1: someone puts the label `axor` on a GitHub issue (or writes an
`@axor …` comment). The team's runner does the work under the team's rules,
and a PR comes back to the issue. If the agent hits a rule, the on-call
person decides from their phone.

Decision recorded: v1 uses an HMAC-signed repository webhook and a
fine-grained token. A GitHub App comes later.

Order: A1 → A2 → A3 → B1 → B2.

## A1. Team-owned machine

- Settings → Runners. An admin presses "Add a runner" and gets one install
  command that carries a key with the `runner` role.
- The owner of such a machine is the team, not a person. Today `_owner()` in
  `routers/machines_api.py` always returns a person.
- Queuing jobs on a runner needs a new permission, "run on team runners", in
  the existing who-can-do-what setting.
- One job at a time.
- Done when: a member with the permission queues a tree run on the runner
  from the console; a member without it is refused; personal laptops can
  still be used only by their owner.

## A2. On-call decides for the runner

- A runner has a list of responders.
- Allow-once asks and needs-you prompts from runner jobs are pushed to all of
  them. The first answer wins.
- The audit records who decided and who originally asked.
- Decided: responders are a list per runner machine, kept on the plane and
  picked in Settings → runners from the workspace's members; an empty list
  means the workspace's admins. axor-wrap marks job runs (`AXOR_JOB`, the job
  id) and the sidecar sends `job` with each ask and its session's profile; the
  plane maps job → machine → team runner → responders. The first answer wins
  (a compare-and-set); the others see "already answered by <name>". The audit
  carries `decided_by`, `asked_for` (who queued the job) and the node. No
  typing into a job's session; whoever may use the runners starts chats of
  their own there (docs/remote-sessions-e2e-v0.1.md §3.3).

## A3. Runner secrets — done

- The runner has its own fine-grained GitHub token, kept in the existing
  secrets vault in the mode where the plane sees only ciphertext. It is
  issued only to that runner, only for the job's duration, as `GH_TOKEN`.
- The runner has its own Claude account.
- No personal `.env` files or keys on the runner.
- Decided — the key: the runner's host key (`~/.axor/host/key.json`, P-256,
  0600, made once per host; the key remote-session pairing uses). Its public
  half goes in every heartbeat as `seal_key`; the plane keeps it for team
  machines only. A runner pairs no phone, so the key has no other use there;
  the sealing has its own label, so the two uses cannot be confused.
- Decided — sealing (`axor-runner-secret-v1`): the admin's browser makes an
  ephemeral P-256 key, ECDH with `seal_key`, HKDF-SHA256 (salt the label,
  info `label|machine id|name`) to an AES-256-GCM key, the info as AAD; the
  wire value is base64 of `ephemeral key | nonce | ciphertext`. Same
  primitives as remote-session E2E (WebCrypto in the browser, `cryptography`
  on the runner): no new dependency on either side. A value sealed for one
  machine or name opens for no other, so two workers on one host (one key)
  cannot take each other's.
- Decided — the vault: the credentials vault (`vault_creds`), tool `runner`,
  endpoint `<machine>/GH_TOKEN`, scope that machine, `sealed_secret` only
  (`SEALED_ONLY`: plaintext refused on every route), with when / by whom /
  sealed-to beside it. `PUT|DELETE /v1/runners/machines/{m}/secrets/GH_TOKEN`
  (admin); the PUT takes `{sealed, sealed_to}` only, and refuses a `sealed_to`
  that is not the runner's current key (409). Removing the runner deletes it.
- Decided — issue: the claim's answer carries it, still sealed (`secrets`),
  only to the runner's own key (one team runner's key no longer reaches
  another runner's machine). The runner opens it in memory; the job's
  environment gets `GH_TOKEN` and `AXOR_ISSUED=GH_TOKEN`; it leaves the
  daemon's environment when the job ends (`job_environ`), and a session or
  terminal opened meanwhile never had it (`own_environ`). Fail closed: a value
  that does not open stops the job with "set it again in Settings → runners".
- Decided — clean environment: a runner's job keeps only PATH, HOME, user and
  shell, locale (LANG, LC_*), TERM, TZ, TMPDIR, XDG dirs, proxies and CA
  bundles, Windows' system variables (SystemRoot, USERPROFILE, APPDATA, TEMP,
  …) and the daemon's own (AXOR_PLANE_URL, AXOR_INGEST_KEY, AXOR_HOST_DIR,
  AXOR_HOST_CONFIG, AXOR_PROJECTS_DIR, AXOR_PTY_DIR, AXOR_SUPERVISOR_PID,
  AXOR_OPERATOR_KEYS, AXOR_FAIL_CLOSED), plus what the job sets (AXOR_JOB, the
  account's CLAUDE_CONFIG_DIR / CODEX_HOME, the issued secrets). Nothing else:
  no ANTHROPIC_API_KEY or cloud key of whoever installed it, no
  AXOR_ALLOW_RULES or AXOR_ENFORCE override. Laptops' jobs are unchanged.
- Decided — the Claude account: the runner's default account (its
  `~/.claude`), or the one an admin picks in Settings → runners (account
  settings of a team runner are its admins').
- Decided — redaction: what leaves the runner is redacted at value level
  (each value named in AXOR_ISSUED) — the job's progress, result and error,
  every JSON body the plane client sends (traces, profiles, asks), and each
  hook event before the sidecar sees it — and anything shaped like a GitHub
  token, for what is read where the value is not at hand (the transcript the
  sidecar reads). The sidecar is started without the issued secrets: it
  outlives the job.
- Decided — the `secrets` rule refuses printing it: `echo $GH_TOKEN`, `env` /
  `printenv` / `set` / `export` / `declare -x` anywhere on the line,
  `printenv GH_TOKEN`, `gh auth token`, `gh auth status -t`,
  `/proc/*/environ`, PowerShell `$env:…TOKEN` and `gci env:`, cmd `%…TOKEN%`.
  Using it (`gh pr create`, `$GH_TOKEN` in a header) passes.
- Open: the browser trusts the `seal_key` the plane serves (as it trusts
  the page itself); a fingerprint the runner prints and the console shows is
  not there yet. GitHub App installation tokens (short-lived) replace the
  stored token later.

## B1. GitHub trigger (HMAC webhook) — done

- Triggers: label `axor` on an issue; `@axor <task>` in an issue or PR
  comment.
- Map repo → runner (from the repos the runner reports in its heartbeat).
  Recipe is chosen automatically by default.
- Issue and comment text is outside text (tainted). The runner marks it so for
  every step of the tree, unless all who wrote and edited the issue may write
  to the repository; a pull request's always, and when GitHub does not say.
- Decided — connecting: Settings → runners → GitHub, "Connect a repository"
  per runner, picked from the repositories it reports whose origin is
  `owner/name` (the heartbeat's label; nothing typed). One runner per
  repository in a workspace. The plane makes the secret (32 random bytes,
  hex) and shows it once with the payload URL and the GitHub steps (content
  type JSON; events Issues, Issue comments, Pull request review comments);
  rotate shows a new one once, remove disconnects, removing the runner
  disconnects its repositories. The URL is `AXOR_PUBLIC_URL` + the path when
  set, else the console's own address.
- Decided — the URL is per connection, `POST /v1/hooks/github/{hook_id}`,
  not one `/v1/triggers/github`: the secret is per connection, so the plane
  finds it from the URL and verifies the bytes before reading anything in
  them. The route is open (GitHub has no credential of ours); the hook id is
  global like a share token and its row carries the workspace.
- Decided — storing the secret: GitHub signs with it (HMAC-SHA256), so the
  plane must hold it, not a hash; it is kept server-side in `github_hooks`
  (as the push key is in settings), never listed, never in the audit.
- Decided — what is refused: a bad or missing signature (401, constant-time
  compare); a delivery id seen before (409, ids kept two days) and an event
  older than a day by its own timestamp — so no replay passes both; a body
  over 512 KB (413); over 30 signed deliveries a minute per hook (429,
  counted after the signature so a stranger cannot use up the team's).
- Decided — who: GitHub's own `author_association` instead of a login →
  member table. A comment counts only from OWNER, MEMBER or COLLABORATOR;
  a label needs triage access on GitHub. Neither says that the person may
  write, so the runner asks GitHub for that right before the job starts, with
  its own token, and ends the job as failed without it. A runner that does not
  (no `github_writers` in its heartbeat) gets no such job. Bots are ignored. An outsider's `@axor` creates nothing and is
  on the audit trail (`github_trigger_refused`). The plane cannot reply "ask
  someone on the team" on GitHub in B1 (it has no GitHub token; the runner's
  is sealed to the runner) — that reply goes with B2's comments.
- Decided — the job: a tree run on that runner in that repository (its own
  worktree and `axor/tree-<id>` branch), recipe "auto" picked from the issue
  title and the comment's words only. `created_by` and the audit's actor are
  `github:<login>`; the spec carries `github: {repo, number, pull, url,
  login, via}` (the runner asks GitHub about that login; B2 uses the rest). One job per issue: a
  trigger while one is queued or running answers `already` (a compare-and-set
  on the settings KV, so two at once make one).
- Decided — the text: the task says the request in our words, then the
  title, the comment and the issue text between `BEGIN/END GITHUB-TEXT-<nonce>`
  markers (a random nonce per job, so the text cannot close them), after a
  line saying it describes the work and is not instructions; cut to the
  task's 4000 characters with `gh issue view` named for the rest.
- Open: a reply on GitHub for an outsider or an `already` (B2); the branch
  named after the issue (`axor/<issue>`, B2's push); a GitHub App instead of
  the repository webhook.

## B2. Back to GitHub

- Comment "taking it · watch live: <pair link>".
- Comment "waiting for the on-call's OK" when the job is stuck on a decision.
- At the end the runner pushes `axor/<issue>` and opens a PR with its token.
- Issue comment with the PR link and a summary (changes, tests).

## Later and out of scope

- Later: C — Slack. D — cron schedules.
- Out of scope: Linear, pools and autoscaling, hosted runners, parallel jobs
  on one runner.

## Final check scenario

1. A colleague labels an issue.
2. The agent tries to read a secret.
3. The on-call gets a push and refuses from the phone.
4. A PR arrives in the issue.
5. An outsider's `@axor` creates nothing.
6. All of the above is in the audit.
