"""What a workspace's plan lets the plane show and operate for coding agents.

The free rung covers up to three developers and one agent family. Coding sessions past
that are still stored — upgrading shows them with their history — but they are
*locked*: the Agents list names the reason, and an operator command to one is
refused with 402 ``plan_required``. A tree run that mixes agent families (one
writing, another reviewing) is locked the same way.

A production agent past the free rung's one governed node is kept and shown,
its activity included, but takes no command (``locked_nodes``): the first to
report is the one operated.

Who are "the" developers and which family is "the" family: the first to report,
in the order the plane first saw them — unless the workspace picked its family
(``PUT /v1/license/agent-family``), which then wins. The example sessions the demo seeds are
never counted — they exist to show the product, not to use up the free plan.

Protection is not here and never will be: the hooks deny locally whatever the
plan. This only decides what the plane shows and lets you operate.
"""
from __future__ import annotations

from typing import Any

from axor_backend.ee.license import FREE_AGENT_FAMILIES, FREE_DEVELOPERS, FREE_GOVERNED_NODES

EXAMPLE_DEVELOPER_PREFIX = "dev-example-"
REASONS = {
    "developer": "a fourth developer in this workspace — the free plan covers three; "
                 "past that each needs a seat",
    "agent_family": "a second agent family — mixing Claude Code, Codex and Qwen Code "
                    "is on the paid plan",
    "seat_cap": "past the workspace's seat limit this month",
    "governed_node": "a second governed node — the free plan operates one",
}


def workspace_tier(license_: Any | None) -> str:  # noqa: ANN401 - License | None
    return license_.workspace_tier if license_ is not None else "community"


# How long a workspace's runs are kept on the hosted plane, by plan: one rung
# up keeps more history. None keeps them as long as the workspace chooses
# (Enterprise). A self-hosted plane keeps its own AXOR_RETENTION_DAYS instead:
# what it stores is the operator's, on the operator's disk.
RETENTION_DAYS: dict[str, int | None] = {
    "community": 7, "coding": 30, "business": 30, "team": 90, "security": 365,
    "enterprise": None,
}


def plan_retention_days(license_: Any | None) -> int | None:  # noqa: ANN401 - License | None
    """The plan's window for a license held — expired or not: a renewal that
    slips by a day must not cut a year of history down to a week."""
    return RETENTION_DAYS.get(workspace_tier(license_), RETENTION_DAYS["community"])


FAMILY_SETTING = "coding_agent_family"
KNOWN_FAMILIES = ("claude-code", "codex", "qwen-code")


async def coding_entitlements(store: Any, tier: str) -> dict[str, Any]:  # noqa: ANN401
    free = tier == "community"
    if not free:
        return await _paid_entitlements(store, tier)
    allowed_devs: list[str] = []
    # the family the workspace picked, if it did; else the first to report
    chosen = await store.get_setting(FAMILY_SETTING) if free else None
    allowed_agents: list[str] = [chosen] if isinstance(chosen, str) and chosen else []
    locked: dict[str, list[str]] = {}
    for row in await store.coding_profiles():
        dev, agent = row["developer"], row["agent"]
        if dev.startswith(EXAMPLE_DEVELOPER_PREFIX):
            continue
        if dev.startswith("runner:"):
            # a team runner's job: it takes no developer seat (runners are not
            # billed); the free plan's limit is its runner count
            continue
        reasons = []
        if dev not in allowed_devs:
            if not free or len(allowed_devs) < FREE_DEVELOPERS:
                allowed_devs.append(dev)
            else:
                reasons.append("developer")
        if agent and agent not in allowed_agents:
            if not free or len(allowed_agents) < FREE_AGENT_FAMILIES:
                allowed_agents.append(agent)
            else:
                reasons.append("agent_family")
        if reasons:
            locked[row["node_id"]] = reasons
    locked_trees: dict[str, list[str]] = {}
    if free:
        for tree in await store.list_tree_runs(limit=200):
            reasons = []
            if len(tree.get("agent_families") or []) > FREE_AGENT_FAMILIES:
                reasons.append("agent_family")
            if any(m in locked for m in tree.get("members") or []):
                reasons += [r for m in tree["members"] for r in locked.get(m, [])
                            if r not in reasons]
            if reasons and not tree["tree_run"].startswith("tree-example"):
                locked_trees[tree["tree_run"]] = reasons
    return {
        "tier": tier,
        "free": free,
        "governed_nodes": FREE_GOVERNED_NODES,
        "locked_nodes": await _locked_nodes(store),
        "developers": FREE_DEVELOPERS if free else None,
        "agent_families": FREE_AGENT_FAMILIES if free else None,
        "agent_family": allowed_agents[0] if free and allowed_agents else None,
        "agent_family_chosen": bool(free and isinstance(chosen, str) and chosen),
        "locked": locked,
        "locked_trees": locked_trees,
        "reasons": REASONS,
    }


async def _locked_nodes(store: Any) -> dict[str, list[str]]:  # noqa: ANN401
    """The free rung's governed nodes past the first to report: the
    workspace's production agents (not coding sessions or tree runs, metered
    by developer; not the demo nodes or examples), oldest first."""
    from axor_backend.examples import is_real_node
    from axor_backend.storage import NON_FLEET_KINDS

    kinds = await store.node_kinds()
    first = await store.first_active_days()
    nodes = sorted((n for n in await store.all_reported()
                    if is_real_node(n) and (kinds.get(n) or {}).get("kind") not in NON_FLEET_KINDS),
                   key=lambda n: (first.get(n, "9999-12-31"), n))
    return {n: ["governed_node"] for n in nodes[FREE_GOVERNED_NODES:]}


def mixes_families(agents: list[str]) -> bool:
    return len({a for a in agents if a}) > FREE_AGENT_FAMILIES


async def _paid_entitlements(store: Any, tier: str) -> dict[str, Any]:  # noqa: ANN401
    """A paid plan locks nothing — unless an admin capped the seats: then the
    sessions of a developer past the cap this month are kept but locked."""
    from axor_backend.clock import today
    from axor_backend.ee.seats import month_seats

    seats = await month_seats(store, today()[:7], tier)
    over = {d["developer"] for d in seats["over"]}
    locked = {row["node_id"]: ["seat_cap"] for row in await store.coding_profiles()
              if row["developer"] in over} if over else {}
    return {
        "tier": tier, "free": False, "developers": None, "agent_families": None,
        "agent_family": None, "agent_family_chosen": False,
        "seat_cap": seats["cap"], "seats_used": len(seats["seated"]),
        "locked": locked, "locked_trees": {}, "governed_nodes": None, "locked_nodes": {},
        "reasons": REASONS,
    }


async def joins_past_cap(store: Any, tier: str, developer: str) -> bool:  # noqa: ANN401
    """Whether a developer reporting now takes no seat: the cap is reached by
    others this month. Asked when a session first says who it is — before it
    has reported anything that would count it."""
    if tier == "community" or not developer:
        return False
    from axor_backend.clock import today
    from axor_backend.ee.seats import month_seats

    seats = await month_seats(store, today()[:7], tier)
    if seats["cap"] is None:
        return False
    if any(d["developer"] == developer for d in seats["seated"]):
        return False
    return len(seats["seated"]) >= seats["cap"]
