"""HTTP surface, one module per domain.

``ALL_ROUTERS`` is the single registration point: :func:`axor_backend.app.create_app`
includes exactly this list, in this order. Two of the routers do not live here —
``plane`` and ``wrap_api`` are domain modules that own their own router, and
moving them would rename the "plane service" every document in the repo calls
``axor_backend.plane``. They are still registered from here, so there remains
one list of everything this backend serves.

Order matters only where paths could shadow one another; it otherwise follows
the request's own journey — a trace arrives, is analysed, is proved against the
corpus, and is published.
"""
from __future__ import annotations

from fastapi import APIRouter

from axor_backend import plane, wrap_api
from axor_backend.routers import (
    analysis,
    asks_api,
    audit_api,
    chaos_api,
    coding_api,
    corpus_api,
    demo,
    factory_api,
    funnel_api,
    github_api,
    handoffs_api,
    health,
    identities_api,
    inbox_api,
    incidents_api,
    keys,
    lab,
    license_api,
    machines_api,
    mcp_api,
    memory_api,
    models_api,
    neighbours_api,
    notifications_api,
    operators_api,
    pair_api,
    permissions_api,
    policy_api,
    programs_api,
    provenance_api,
    provider_accounts_api,
    push_api,
    recipes_api,
    relay_api,
    remote_api,
    runners_api,
    runs,
    search_api,
    setup_health_api,
    share_api,
    skill_evals_api,
    swarm_settings_api,
    swarms_api,
    tools_api,
    trees_api,
    vault,
    version,
    workspace_api,
)

ALL_ROUTERS: tuple[APIRouter, ...] = (
    plane.router,
    wrap_api.router,
    runs.router,
    demo.router,
    funnel_api.router,
    swarms_api.router,
    swarm_settings_api.router,
    programs_api.router,
    factory_api.router,
    trees_api.router,
    skill_evals_api.router,
    machines_api.router,
    tools_api.router,
    runners_api.router,
    provider_accounts_api.router,
    models_api.router,
    github_api.router,
    recipes_api.router,
    mcp_api.router,
    remote_api.router,
    relay_api.router,
    neighbours_api.router,
    inbox_api.router,
    push_api.router,
    search_api.router,
    setup_health_api.router,
    coding_api.router,
    handoffs_api.router,
    pair_api.router,
    asks_api.router,
    memory_api.router,
    workspace_api.router,
    analysis.router,
    vault.router,
    lab.router,
    corpus_api.router,
    policy_api.router,
    policy_api.node_router,
    incidents_api.router,
    chaos_api.router,
    provenance_api.router,
    notifications_api.router,
    share_api.router,
    license_api.router,
    keys.router,
    identities_api.router,
    operators_api.router,
    audit_api.router,
    permissions_api.router,
    health.router,
    version.router,
)

__all__ = ["ALL_ROUTERS"]
