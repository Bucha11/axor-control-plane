"""Startup, shutdown, and the loops that run between them.

The backend keeps three things in process memory — the share registry, the
notifier's subscriptions, and the verified licenses — and all three are rebuilt
here from the database at boot. The database is the system of record; memory is
a working copy. That is also why the deployment is one process: a second worker
would hold a second, independent copy of all three, plus its own event bus.

Every background loop faces the same hazard, and each one names it: a task has
no request, so the ambient tenant is the public one. Sweeping under it would
silently exempt every other organization. Each loop iterates
:meth:`Store.list_orgs` (or the narrower ``orgs_with_setting``) and sets the
tenant per iteration.
"""
from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import FastAPI

from axor_backend.corpus import record_corpus_run, regression_report
from axor_backend.licensing import active_license, load_licenses, stored_license
from axor_backend.monitor import running_stale_monitor
from axor_backend.storage import VAULT_AUDIT_KINDS, init_db
from axor_backend.tenancy import PUBLIC_ORG, set_current_org

log = logging.getLogger("axor.backend")

RETENTION_SWEEP_SECONDS = 6 * 3600
# The entitlement pass. More often than retention because two of the three
# things it does are notices with a deadline: the 1-day expiry notice has to
# land on the day it names.
LICENSE_SWEEP_SECONDS = 3600
# A machine is quiet after three missed heartbeats (axor-wrap beats every
# 15-20 s), looked for twice a minute. Older silences are not pushed: a plane
# that was down while a laptop slept has nothing timely left to say about it.
QUIET_SECONDS = 90
QUIET_SWEEP_SECONDS = 30
QUIET_MAX_AGE_SECONDS = 1800


@contextlib.asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    """Boot the deployment, run it, and stop its tasks cleanly."""
    warn_about_open_posture(app.state.config)
    await init_db(app.state.store.engine)
    # Retention runs at boot BEFORE the projections are rebuilt: pruning deletes
    # runs, and a share link rehydrated first would point at one that is gone.
    await prune_once(app.state)
    await rehydrate(app.state)
    tasks = [
        asyncio.create_task(regression_schedule_loop(app.state)),
        asyncio.create_task(chaos_schedule_loop(app.state)),
        # Always: entitlement housekeeping answers to the license, not to
        # whether the operator configured a retention window.
        asyncio.create_task(license_loop(app.state)),
        # Always, for the same reason one step further: `prune_once` now carries
        # the vault audit's disk backstop as well as the retention window, and a
        # deployment that keeps its history forever still has a disk. The window
        # itself is still opt-in — `prune_once` checks it.
        asyncio.create_task(retention_loop(app.state)),
        asyncio.create_task(quiet_machines_loop(app.state)),
    ]
    try:
        # The node_stale trigger is edge-detected by a background sweep (spec
        # §16): a silent node emits nothing, so its absence is what we watch.
        async with running_stale_monitor(app):
            yield
    finally:
        # Deliveries no longer block the caller, so at shutdown there can be
        # notifications in flight. Give them the moment they need rather than
        # dropping them: a lost delivery that never reaches the dead-letter log
        # is exactly the silence this channel exists to prevent.
        with contextlib.suppress(Exception):
            await app.state.notifier.drain(5.0)
        for task in tasks:
            task.cancel()
        for task in tasks:
            with contextlib.suppress(asyncio.CancelledError):
                await task


def warn_about_open_posture(config: Any) -> None:  # noqa: ANN401 - AppConfig
    """Open dev posture must be loud (SECURITY.md).

    All of these default to off, and silence reads as "the wall is up" when it
    is not. No token means every endpoint is public; unsigned commands mean no
    operator integrity; a vault without its own token falls back to the scope
    ladder alone instead of its separated credential; and no licensed org means
    any vendor-signed license activates here, including one issued to somebody
    else.
    """
    if not config.auth_enabled:
        log.warning(
            "AUTH IS OFF (no AXOR_API_TOKEN) — every endpoint is open. "
            "Fine for localhost, not for a deployment; see SECURITY.md."
        )
    renewal_url = config.license_renewal_url
    if renewal_url and not renewal_url.startswith("https://"):
        scheme, sep, _ = renewal_url.partition("://")
        log.warning(
            "LICENSE RENEWAL OVER %s (AXOR_LICENSE_RENEWAL_URL=%s) — the request "
            "carries this deployment's organization and, with usage reporting "
            "on, its node counts. The reply is signature-checked either way, so "
            "this is about what LEAVES, not what arrives.",
            scheme.upper() if sep else "NO SCHEME AT ALL",
            renewal_url,
        )
    if config.allow_unsigned and not config.operator_keys:
        log.warning(
            "UNSIGNED PLANE COMMANDS ACCEPTED (AXOR_ALLOW_UNSIGNED=1, no "
            "operator keys) — set AXOR_OPERATOR_KEYS for any real deployment."
        )
    for subsystem, env in (("creds", "AXOR_VAULT_CREDS_TOKEN"),
                           ("signing", "AXOR_VAULT_SIGNING_TOKEN")):
        if getattr(config, f"vault_{subsystem}_token") is None:
            log.warning(
                "VAULT '%s' HAS NO SEPARATE TOKEN (%s unset) — the wall "
                "between dispensing credentials and requesting signatures is "
                "down; admin scope is the only check. Set it for any real "
                "deployment (spec v2 Ch.5 §3).",
                subsystem, env,
            )
    if config.vendor_pubkey and not config.org:
        log.warning(
            "NO LICENSED ORGANIZATION (AXOR_ORG unset) — a license names the "
            "organization it was issued to, and with nothing to compare it "
            "against ANY vendor-signed license activates here, including one "
            "issued to another customer. Set AXOR_ORG to the name on your "
            "license."
        )


async def rehydrate(state: Any) -> None:  # noqa: ANN401 - app.state is dynamic
    """Rebuild every in-memory projection from the database."""
    # Value provenance is NOT rebuilt here, and no longer exists as a projection
    # at all: it is derived from one run's events when a request asks for it
    # (see axor_backend.provenance). A projection keyed on value refs was a
    # projection keyed on names that repeat in every run.
    # Decision #13 says it in terms: "own crypto storage is a red flag in a
    # security product; the differentiator is scoped sink-side injection, not
    # storage." What ships is the lightweight dev backend that decision allows —
    # the settings KV, and not even encrypted at rest. Silence would read as "a
    # secret store is underneath"; it is not.
    creds = await state.store.get_setting("vault_creds/v1")
    plaintext = [k for k, e in (creds or {}).items() if not e.get("sealed_secret")]
    if plaintext:
        log.warning(
            "TOOL CREDENTIALS ARE IN THE DEV BACKEND (%d of %d enrolled held "
            "in plaintext) — the settings table, unencrypted. Fine for a test "
            "bench. Register a sealing key (POST /v1/vault/creds/sealing-key, "
            "`axor-proxy vault keygen`) and this deployment stores only what it "
            "cannot open (ui-spec §14.2); a real one also plugs a Vault/KMS-"
            "class store behind the same interface (decision #13).",
            len(plaintext), len(creds),
        )
    # Notification subscriptions are primary data held in process: rebuild the
    # notifier so a restart keeps them firing (see storage._subs). Share links
    # need nothing here — they are read from the table on every resolve, which
    # is what keeps a revoke and a retention prune from being one restart away
    # from taking effect.
    for sub in await state.store.all_subscriptions():
        state.notifier.subscribe(
            sub["url"], sub["triggers"], sub["debounce_seconds"],
            label=sub.get("label", ""),
            node_pattern=sub.get("node_pattern", "*"),
            org=sub["org_id"], boot=True,
        )
    await load_licenses(state)


# ── retention (launch-readiness §1) ───────────────────────────────────────────

async def prune_once(state: Any) -> None:  # noqa: ANN401
    """Housekeeping over stored history, in every tenant.

    Two passes with different rules, and mixing them up is what this shape
    exists to prevent:

    * **The retention window** drops runs and ages out the vaults' custody logs.
      Unset means keep forever, which is the right default for an audit trail.
    * **The disk backstop** on those logs runs REGARDLESS, because it is not
      retention — it is the bound that stops one tenant filling a disk, and a
      deployment that keeps its history forever still has a disk. (The license
      sweep taught this lesson already: a pass that must always run cannot live
      behind a setting that is usually unset.)

    Eviction by age rather than by count is what makes the custody logs
    un-flushable: writing rows cannot accelerate the clock, so the surface a log
    records cannot be used to erase the record of having used it.
    """
    from axor_backend.compliance import open_holds

    try:
        for org in await state.store.list_orgs():
            set_current_org(org)
            days = retention_days(state, org)
            cutoff = (
                (datetime.now(UTC) - timedelta(days=days)).isoformat()
                if days and days > 0 else None
            )
            for kind in VAULT_AUDIT_KINDS:
                dropped = await state.store.trim_vault_audit_to(kind)
                if dropped:
                    log.warning(
                        "VAULT AUDIT AT ITS BACKSTOP: dropped %d %r row(s) for "
                        "org %s. A disk bound, not retention — a tenant this "
                        "far past it is being drained or is misconfigured, and "
                        "the dropped rows are gone.",
                        dropped, kind, org,
                    )
            await prune_audit_trail(state.store)
            # a legal hold outranks retention here too: nothing is pruned
            # while one is open
            if cutoff is None or await open_holds(state.store):
                continue
            pruned = await state.store.prune_runs_older_than(cutoff)
            if pruned:
                log.info(
                    "retention: pruned %d runs older than %s (org %s)",
                    pruned, cutoff, org,
                )
            audit = await state.store.prune_vault_audit_older_than(cutoff)
            if audit:
                log.info(
                    "retention: pruned %d vault audit row(s) older than %s "
                    "(org %s)", audit, cutoff, org,
                )
    finally:
        set_current_org(PUBLIC_ORG)


def retention_days(state: Any, org: str) -> float | None:  # noqa: ANN401
    """How long one workspace's runs are kept. On the hosted plane it is the
    plan's (ee.entitlements.RETENTION_DAYS), never longer than the
    deployment's own window when one is set; self-hosted, the deployment's."""
    days = state.config.retention_days
    if not state.config.hosted:
        return days
    from axor_backend.ee.entitlements import plan_retention_days

    plan = plan_retention_days(stored_license(state, org))
    if plan is None:
        return days
    return min(plan, days) if days and days > 0 else plan


async def prune_audit_trail(store: Any) -> int:  # noqa: ANN401
    """The workspace's own retention for its audit trail (Settings → audit):
    rows older than it go; unset keeps them for the deployment's window."""
    from axor_backend.audit import KEY_KIND, KIND, RETENTION_SETTING
    from axor_backend.compliance import open_holds

    days = await store.get_setting(RETENTION_SETTING)
    if not isinstance(days, int) or days <= 0:
        return 0
    if await open_holds(store):
        # a legal hold outranks retention: a policy that quietly deletes
        # evidence during a dispute is worse than no policy
        return 0
    cutoff = (datetime.now(UTC) - timedelta(days=days)).isoformat()
    return await store.prune_audit_kinds_older_than((KIND, KEY_KIND), cutoff)


async def retention_loop(state: Any) -> None:  # noqa: ANN401
    """Housekeeping over stored history. Always started — see `prune_once` for
    which of its two passes is conditional and which is not."""
    while True:
        await asyncio.sleep(RETENTION_SWEEP_SECONDS)
        with contextlib.suppress(Exception):
            await prune_once(state)


async def license_loop(state: Any) -> None:  # noqa: ANN401
    """Entitlement housekeeping, on its own task.

    It used to run inside `retention_loop`, which the lifespan starts only when
    `AXOR_RETENTION_DAYS` is set — and the default is unset, "keep forever". So
    on an ordinary deployment renewal never fetched, `license_expiring` never
    fired and an over-ceiling fleet was never warned about, all three silently,
    all three gated on an unrelated housekeeping setting. The tests called
    `license_sweep_once` directly and stayed green throughout.
    """
    while True:
        await asyncio.sleep(LICENSE_SWEEP_SECONDS)
        with contextlib.suppress(Exception):
            await license_sweep_once(state)


async def license_sweep_once(state: Any) -> None:  # noqa: ANN401
    """The entitlement housekeeping pass, per tenant.

    Three things that all used to be answered once and never again, or never at
    all: whether the fleet outgrew its licensed ceiling, whether the license is
    about to run out, and whether a newer one is waiting to be fetched.

    Renewal runs FIRST, so a license that renews in this pass is not also
    announced as expiring in it. None of the three ever refuses anything: a
    governed node is a safety surface, and safety never checks a license.
    """
    from axor_backend.licensing import (
        claim_once,
        notify_expiring,
        renew_once,
        renewal_due,
        warn_over_ceiling,
    )

    try:
        for org in await state.store.list_orgs():
            set_current_org(org)
            # Guarded like its two siblings. It used to be the only one that
            # was not, so a single tenant's failure skipped every later
            # tenant's expiry notice and ceiling warning — swallowed by the
            # loop's own suppress, with nothing said.
            with contextlib.suppress(Exception):
                if await renewal_due(state, org):
                    await renew_once(state, org)
            # a self-hosted card plan bought or changed with the page closed:
            # its license is fetched here, on the next sweep, as well as by
            # the page (claim_once is a no-op off a card plan)
            with contextlib.suppress(Exception):
                await claim_once(state, org)
            with contextlib.suppress(Exception):
                await notify_expiring(state, org)
            with contextlib.suppress(Exception):
                await warn_over_ceiling(state, org)
    finally:
        set_current_org(PUBLIC_ORG)


# ── a machine that went quiet ────────────────────────────────────────────────

async def quiet_machines_loop(state: Any) -> None:  # noqa: ANN401
    while True:
        await asyncio.sleep(QUIET_SWEEP_SECONDS)
        try:
            await quiet_machines_once(state)
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - the loop must survive a bad cycle
            log.exception("quiet machine sweep failed")


async def quiet_machines_once(state: Any, at: datetime | None = None) -> int:  # noqa: ANN401
    """Push each machine's owner once when it stops sending heartbeats while
    agents ran there — its sessions (as its last heartbeat counted them) and
    the jobs it held a live lease on then. Its next heartbeat clears the mark
    (machines_api.heartbeat); a machine that ran nothing goes quiet unsaid.
    Returns how many machines were said to have gone quiet."""
    from axor_backend import push_text

    at = at or datetime.now(UTC)
    said = 0
    try:
        for org in await state.store.list_orgs():
            set_current_org(org)
            try:
                machines = [m for m in await state.store.list_machines() if not m["quiet_ts"]]
                leases = await state.store.running_job_leases() if machines else {}
                for m in machines:
                    try:
                        seen = datetime.fromisoformat(m["last_seen"])
                    except ValueError:
                        continue
                    silent = (at - seen).total_seconds()
                    if not QUIET_SECONDS <= silent <= QUIET_MAX_AGE_SECONDS:
                        continue
                    jobs = sum(1 for t in leases.get(m["machine_id"], []) if t >= m["last_seen"])
                    running = (m["running"] or 0) + jobs
                    if not running or not await state.store.mark_machine_quiet(
                            m["machine_id"], at.isoformat(), m["last_seen"]):
                        continue
                    await state.push.to_owner(m["owner"], push_text.machine_quiet(
                        m["host"], m["machine_id"], running))
                    said += 1
            except Exception:  # noqa: BLE001 - one tenant's failure skips no other
                log.exception("quiet machine sweep failed for one tenant")
    finally:
        set_current_org(PUBLIC_ORG)
    return said


# ── EE scheduled corpus CI ────────────────────────────────────────────────────

async def regression_schedule_loop(state: Any) -> None:  # noqa: ANN401
    """Fire each tenant's corpus when its operator-set interval is due.

    The license is checked at fire time, so an expired one pauses the schedule
    (EE read-only) without touching the stored setting.
    """
    sweep = state.config.schedule_sweep_seconds
    while True:
        await asyncio.sleep(sweep)
        try:
            for org in await state.store.orgs_with_setting("regression_schedule"):
                set_current_org(org)
                await run_due_schedule(state, org)
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - the loop must survive a bad cycle
            log.exception("scheduled corpus sweep failed")
        finally:
            set_current_org(PUBLIC_ORG)


async def chaos_schedule_loop(state: Any) -> None:  # noqa: ANN401
    """Arm each tenant's scheduled chaos tests when their interval is due —
    the same sweep, the same license check at fire time, as corpus CI."""
    sweep = state.config.schedule_sweep_seconds
    while True:
        await asyncio.sleep(sweep)
        try:
            for org in await state.store.orgs_with_setting("chaos_schedule"):
                set_current_org(org)
                await run_due_chaos(state, org)
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - the loop must survive a bad cycle
            log.exception("scheduled chaos sweep failed")
        finally:
            set_current_org(PUBLIC_ORG)


async def run_due_chaos(state: Any, org: str) -> None:  # noqa: ANN401
    """One tenant's scheduled chaos: a tool each chosen agent has used, broken
    one of the chosen ways, on its next run. Every agent that has run when the
    schedule names none."""
    from axor_backend import chaos

    try:
        sched = await state.store.get_setting("chaos_schedule")
        if not sched or not sched.get("enabled"):
            return
        if active_license(state, org) is None:
            return
        last = sched.get("last_run_ts")
        interval = timedelta(hours=float(sched.get("interval_hours", 24)))
        now_ts = datetime.now(UTC)
        if last is not None and now_ts - datetime.fromisoformat(last) < interval:
            return
        nodes = sched.get("nodes") or sorted({r["node_id"] for r in await state.store.list_runs()})
        picked, skipped = await chaos.plan(state.store, nodes, None, None, sched.get("modes"))
        armed = []
        for node, fault in picked:
            try:
                armed.append(await chaos.arm(state, node, [fault], "chaos-schedule"))
            except Exception as exc:  # noqa: BLE001 - one agent's refusal is not the run's
                skipped.append({"node_id": node, "reason": str(exc)})

        def stamp(stored: Any) -> dict:  # noqa: ANN401
            return {**(stored or {}), "last_run_ts": now_ts.isoformat(),
                    "last_armed": [{"node_id": a["node_id"], **a["faults"][0]} for a in armed],
                    "last_skipped": skipped}

        await state.store.mutate_setting("chaos_schedule", stamp)
        log.info("scheduled chaos (org %s): armed %d, skipped %d", org, len(armed), len(skipped))
    except asyncio.CancelledError:
        raise
    except Exception:  # noqa: BLE001 - one tenant's bad cycle is not the fleet's
        log.exception("scheduled chaos failed for org %s", org)


async def run_due_schedule(state: Any, org: str) -> None:  # noqa: ANN401
    """One tenant's scheduled run. A failure here must not stop the sweep
    reaching the other organizations."""
    try:
        sched = await state.store.get_setting("regression_schedule")
        if not sched or not sched.get("enabled"):
            return
        if active_license(state, org) is None:
            return
        last = sched.get("last_run_ts")
        interval = timedelta(hours=float(sched.get("interval_hours", 24)))
        now_ts = datetime.now(UTC)
        if last is not None and now_ts - datetime.fromisoformat(last) < interval:
            return
        report = await regression_report(state.store, sched.get("config", {}))
        await record_corpus_run(state, report, "scheduled")
        # Stamp the run time WITHOUT storing back the schedule read above: the
        # regression report between the two takes real time, and an operator who
        # changed the schedule meanwhile would have had it erased by this write.
        def stamp(stored: Any) -> dict:  # noqa: ANN401
            return {**(stored or {}), "last_run_ts": now_ts.isoformat()}

        await state.store.mutate_setting("regression_schedule", stamp)
        log.info(
            "scheduled corpus run (org %s): %d rows, regressed=%d escaped=%d "
            "unanchored=%d",
            org, len(report["rows"]), report["regressed"], report["escaped"],
            report["unanchored"],
        )
    except asyncio.CancelledError:
        raise
    except Exception:  # noqa: BLE001 - one tenant's bad cycle is not the fleet's
        log.exception("scheduled corpus run failed for org %s", org)
