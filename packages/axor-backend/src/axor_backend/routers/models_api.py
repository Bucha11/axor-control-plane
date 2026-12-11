"""The model catalog and what the team's coding sessions cost.

    GET /v1/models/catalog   per provider (each machine's presets, Anthropic's
                             own): its models — the presets' defaults, what
                             the machines listed for their accounts, the
                             price table's — each with its price per 1M
                             tokens and context size, or none (price unknown)
    GET /v1/models/costs     coding sessions' cost (catalog price × the usage
                             their sidecars read from the transcripts), per
                             session and per provider

Prices are axor_backend.catalog's: a curated table, and OpenRouter's public
list refreshed at most once a day (the one vendor the plane calls).
"""
from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, Request

from axor_backend import catalog

router = APIRouter(prefix="/v1/models", tags=["models"])
_PRICE_KEYS = ("input", "output", "cache_read", "cache_write", "context", "checked", "source",
               "note", "unverified")


def _refresh(request: Request) -> None:
    """OpenRouter's prices, in the background, when due (``fetch_prices`` on
    app.state is how — tests set their own; ``False`` turns it off)."""
    fetch = getattr(request.app.state, "fetch_prices", None)
    if fetch is False:
        return
    tasks = request.app.state.__dict__.setdefault("_price_tasks", set())
    task = asyncio.ensure_future(catalog.refresh_openrouter(request.app.state.store, fetch))
    tasks.add(task)
    task.add_done_callback(tasks.discard)


@router.get("/catalog")
async def model_catalog(request: Request) -> dict:
    from axor_backend.routers.coding_api import known_providers
    from axor_backend.routers.provider_accounts_api import ACCOUNTS, PRESETS, _dict

    store = request.app.state.store
    _refresh(request)
    prices = await catalog.catalog(store)
    presets: dict[str, dict] = {}
    for table in (await _dict(store, PRESETS)).values():
        for p in table or []:
            presets.setdefault(p["id"], p)
    listed: dict[str, set[str]] = {}
    for mine in (await _dict(store, ACCOUNTS)).values():
        for rec in (mine or {}).values():
            listed.setdefault(rec.get("provider") or "", set()).update(rec.get("available") or [])
    rows = catalog.table()["models"]
    out = []
    known = await known_providers(store)
    if not any(p["id"] == catalog.OPENAI for p in known):
        # Codex on an OpenAI key (a swarm lane's codex runs there)
        known.append({"id": catalog.OPENAI, "name": "OpenAI", "region": "global"})
    for p in known:
        pid = p["id"]
        preset = presets.get(pid) or {}
        ids = {*preset.get("known", []), *(v for v in (preset.get("models") or {}).values() if v),
               *listed.get(pid, set()), *(r["model"] for r in rows if r["provider"] == pid),
               *(prices.models(pid) if pid == catalog.OPENAI else ())}
        models = []
        for mid in sorted(ids, key=str.lower):
            found = prices.price(pid, mid)
            models.append({"id": mid, "price": {k: found.get(k) for k in _PRICE_KEYS
                                                 if found.get(k) is not None} if found else None})
        out.append({**p, "models": models})
    held = await store.get_setting(catalog.OPENROUTER_SETTING)
    return {"providers": out, "checked": catalog.table()["checked"],
            "unit": catalog.table()["unit"],
            "openrouter_checked": (held or {}).get("checked") if isinstance(held, dict) else None}


@router.get("/costs")
async def costs(request: Request) -> dict:
    """Every coding session with usage, priced; and per provider: sessions,
    tokens, the cost of those priced and how many could not be."""
    from axor_backend.routers.coding_api import known_providers

    store = request.app.state.store
    prices = await catalog.catalog(store)
    names = {p["id"]: p["name"] for p in await known_providers(store)}
    sessions: list[dict[str, Any]] = []
    by: dict[str, dict[str, Any]] = {}
    for node_id, prof in (await store.node_kinds()).items():
        if prof.get("kind") != "coding" or not prof.get("usage"):
            continue
        provider = prof.get("provider") or "anthropic"
        spent = prices.spent(provider, prof["usage"])
        sessions.append({"node_id": node_id, "session": prof.get("session") or "",
                         "provider": provider, "region": prof.get("region") or "",
                         "models": sorted(prof["usage"]), **spent})
        row = by.setdefault(provider, {"provider": provider, "name": names.get(provider, provider),
                                       "region": prof.get("region") or "", "sessions": 0,
                                       "tokens": 0, "usd": 0.0, "unpriced": 0})
        row["sessions"] += 1
        row["tokens"] += spent["tokens"]
        if spent["usd"] is None:
            row["unpriced"] += 1
        else:
            row["usd"] = round(row["usd"] + spent["usd"], 6)
    return {"sessions": sessions,
            "providers": sorted(by.values(), key=lambda r: -r["usd"])}
