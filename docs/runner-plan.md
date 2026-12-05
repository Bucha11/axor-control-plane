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
  typing into runner sessions.

## A3. Runner secrets

- The runner has its own fine-grained GitHub token, kept in the existing
  secrets vault in the mode where the plane sees only ciphertext. It is
  issued only to that runner, only for the job's duration, as `GH_TOKEN`.
- The runner has its own Claude account.
- No personal `.env` files or keys on the runner.

## B1. `POST /v1/triggers/github` (HMAC webhook)

- Triggers: label `axor` on an issue; `@axor <task>` in an issue or PR
  comment.
- Map repo → runner (from the repos the runner reports in its heartbeat).
  Recipe is chosen automatically by default.
- Map GitHub login → team member (an extension of the identity table).
  A non-member gets the reply "ask someone on the team", and no job is made.
- Issue and comment text is outside text (tainted).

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
