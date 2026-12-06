"""Provider accounts: Claude Code on another provider (DeepSeek, Kimi, …), per machine.

Claude Code talks to any Anthropic-compatible endpoint; which one is its
environment. axor-wrap keeps the one table of providers it can start a
session on (axor_wrap.remote.providers: base URL per region, which variable
takes the key, default model per slot) and reports it in the machine's
heartbeat (`providers`); the console offers exactly that machine's list. The
table lives in axor-wrap, not here, because the laptop is what turns a preset
into an environment: a plane that named a provider the laptop's axor-wrap
does not know would queue sessions that cannot start.

An account is a provider, a key and the models chosen, for one machine:

    UI (operate)   POST   /v1/machine-accounts/{machine}/providers
                          {"id", "provider", "endpoint"?, "base_url"? (custom),
                           "sealed", "sealed_to"}
                   PUT    /v1/machine-accounts/{machine}/providers/{id}  {"models": {slot: id}}
                   DELETE /v1/machine-accounts/{machine}/providers/{id}
    machine        GET    /v1/machines/{machine}/provider-accounts
                   POST   /v1/machines/{machine}/provider-accounts/{id}/models
                          {"models": [...], "source": "provider" | "preset", "error"?}

The key is typed once, in the console, and sealed in the browser to the
machine's host key (`seal_key` in its heartbeat; the runner-secret sealing,
axor-runner-secret-v1, bound to the machine id and the account id): the
plane keeps only that ciphertext, in the credentials vault (tool `provider`,
SEALED_ONLY: plaintext refused on every route), scoped to that machine, and
hands it back still sealed to that machine alone. It is never shown, logged
or audited — the audit names the provider.

A new account waits for its model list (`state: "listing"`): the heartbeat's
answer carries `provider_rev`, the laptop sees it changed, fetches its
accounts, opens the new key in memory, asks the provider's /models (or takes
the preset's list where the provider has none) and posts the ids. The console
shows them; the person picks (no typing) and the account is `ready`: the
laptop's New session, trees and jobs may start with it.
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import json
import re
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from axor_backend import audit
from axor_backend.clock import now

router = APIRouter(tags=["providers"])

VAULT_TOOL = "provider"
ACCOUNTS = "provider-accounts"          # {machine: {account id: record}}
PRESETS = "machine-providers"           # {machine: the preset table its heartbeat reported}
SLOTS = ("model", "opus", "sonnet", "haiku", "fast")
REGIONS = ("global", "cn", "local")
AUTH_VARS = ("ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY")
MAX_PRESETS = 40
MAX_ENDPOINTS = 8
MAX_MODELS = 500
MAX_ACCOUNTS = 20
_PRESET_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,31}$")
_ACCOUNT_ID = re.compile(r"^claude-code:provider-[a-z0-9-]{1,32}-[0-9a-f]{6,12}$")
_MODEL = re.compile(r"^[A-Za-z0-9._:/~@+\[\]-]{1,128}$")
_SEALED_MIN, _SEALED_MAX = 65 + 12 + 16 + 1, 4096


def _url(value: Any) -> str | None:  # noqa: ANN401
    """An endpoint's base URL: https, or http to this machine (a local server)."""
    if not isinstance(value, str) or not 0 < len(value) <= 300 \
            or any(ord(c) < 33 for c in value):
        return None
    if value.startswith("https://") or re.match(r"^http://(localhost|127\.0\.0\.1)(:\d+)?(/|$)",
                                                value):
        return value.rstrip("/")
    return None


def _models(value: Any) -> dict[str, str]:  # noqa: ANN401
    if not isinstance(value, dict):
        return {}
    return {s: value[s] for s in SLOTS if isinstance(value.get(s), str)
            and (value[s] == "" or _MODEL.match(value[s]))}


def presets(value: Any) -> list[dict[str, Any]] | None:  # noqa: ANN401 - heartbeat JSON
    """A heartbeat's provider table, as far as it is plain; None when it did not say."""
    if not isinstance(value, list):
        return None
    out: list[dict[str, Any]] = []
    for p in value[:MAX_PRESETS]:
        if not isinstance(p, dict) or not isinstance(p.get("id"), str) \
                or not _PRESET_ID.match(p["id"]) or p["id"] in {x["id"] for x in out}:
            continue
        endpoints = []
        for e in (p.get("endpoints") or [])[:MAX_ENDPOINTS] if isinstance(p.get("endpoints"),
                                                                          list) else []:
            url = _url(e.get("base_url")) if isinstance(e, dict) else None
            if url and isinstance(e.get("id"), str) and _PRESET_ID.match(e["id"]):
                openai = _url(e.get("openai_base_url"))
                endpoints.append({"id": e["id"], "label": str(e.get("label") or "")[:40],
                                  "base_url": url,
                                  **({"models": _models(e["models"])} if e.get("models") else {}),
                                  # its OpenAI-compatible address: Qwen Code starts on it too
                                  **({"openai_base_url": openai} if openai else {})})
        if not endpoints and p["id"] != "custom":
            continue
        docs = p.get("docs") if isinstance(p.get("docs"), str) \
            and p["docs"].startswith("https://") and len(p["docs"]) <= 300 else ""
        known = p.get("known") if isinstance(p.get("known"), list) else []
        out.append({
            "id": p["id"], "name": str(p.get("name") or p["id"])[:40],
            "region": p.get("region") if p.get("region") in REGIONS else "global",
            "auth": p.get("auth") if p.get("auth") in AUTH_VARS else AUTH_VARS[0],
            "endpoints": endpoints, "models": _models(p.get("models")),
            "known": [m for m in known[:MAX_MODELS] if isinstance(m, str) and _MODEL.match(m)],
            "docs": docs, "key": p.get("key") is not False,
            "unverified": p.get("unverified") is True,
            "lists_models": p.get("lists_models") is True,
        })
    return out


async def _dict(store: Any, key: str) -> dict:  # noqa: ANN401
    held = await store.get_setting(key)
    return held if isinstance(held, dict) else {}


async def note_heartbeat(store: Any, request: Request, machine_id: str, body: dict,  # noqa: ANN401
                         *, team: bool) -> str:
    """Keep the machine's provider table (written only when it changed) and
    its sealing key; the revision of its accounts, for the heartbeat's answer.
    A team runner's key is pinned (runners_api.note_seal_key); a person's own
    machine is reported by its owner's own key, so its key is kept as said."""
    from axor_backend.routers.runners_api import SEAL_KEYS, note_seal_key, seal_key

    if team:
        await note_seal_key(store, request, machine_id, body.get("seal_key"))
    elif key := seal_key(body.get("seal_key")):
        def keep(v: Any) -> dict:  # noqa: ANN401
            v = v if isinstance(v, dict) else {}
            return v if v.get(machine_id) == key else {**v, machine_id: key}
        await store.mutate_setting(SEAL_KEYS, keep)
    table = presets(body.get("providers"))
    if table is not None:
        held = await _dict(store, PRESETS)
        if held.get(machine_id) != table:
            await store.set_setting(PRESETS, {**held, machine_id: table})
    return await revision(store, machine_id)


async def revision(store: Any, machine_id: str) -> str:  # noqa: ANN401
    mine = (await _dict(store, ACCOUNTS)).get(machine_id) or {}
    vault = await _vault(store).held(VAULT_TOOL)
    seen = {aid: {**rec, "v": (vault.get(f"{machine_id}/{aid}") or {}).get("version")}
            for aid, rec in mine.items()}
    return hashlib.sha256(json.dumps(seen, sort_keys=True).encode()).hexdigest()[:16]


def _vault(store: Any) -> Any:  # noqa: ANN401
    from axor_backend.vault_creds import ToolCredentialVault

    return ToolCredentialVault(store)


async def machine_presets(store: Any, machine_id: str) -> list[dict[str, Any]]:  # noqa: ANN401
    return (await _dict(store, PRESETS)).get(machine_id) or []


def label(rec: dict[str, Any]) -> str:
    """"Kimi · kimi-k3[1m]": the provider and the model its sessions start with."""
    model = (rec.get("models") or {}).get("model") or ""
    return f"{rec['provider_name']} · {model}" if model else rec["provider_name"]


async def as_accounts(store: Any, machine_id: str) -> list[dict[str, Any]]:  # noqa: ANN401
    """The machine's provider accounts as agent accounts (machines_api), for
    the console: what it is, its models and its state — never the key."""
    mine = (await _dict(store, ACCOUNTS)).get(machine_id) or {}
    table = {p["id"]: p for p in await machine_presets(store, machine_id)} if mine else {}
    out = []
    for aid, rec in sorted(mine.items(), key=lambda kv: kv[1].get("ts") or ""):
        # an endpoint that also speaks OpenAI's API starts Qwen Code with the same key
        endpoint = next((e for e in (table.get(rec["provider"]) or {}).get("endpoints") or []
                         if e["id"] == rec.get("endpoint")), {})
        agents = ["claude-code", "qwen-code"] if endpoint.get("openai_base_url") \
            else ["claude-code"]
        out.append({"id": aid, "agent": "claude-code", "agents": agents, "name": label(rec),
                    "standard": False,
                    "skills": [],
                    "provider": {"id": rec["provider"], "name": rec["provider_name"],
                                 "region": rec.get("region") or "global",
                                 "endpoint": rec.get("endpoint_label") or "",
                                 "base_url": rec.get("base_url") or ""},
                    "models": rec.get("models") or {}, "state": rec.get("state") or "listing",
                    "available": rec.get("available") or [], "source": rec.get("source") or "",
                    "error": rec.get("error") or "", "ts": rec.get("ts"), "by": rec.get("by")})
    return out


async def account_refusal(store: Any, machine_id: str, account: str | None,  # noqa: ANN401
                          agent: str) -> str | None:
    """Why the team's policy refuses a session of this account (a provider
    account's provider, else the agent's own sign-in: Claude Code's is
    Anthropic, Qwen Code's Qwen); None when it allows it, or the agent is
    Codex (not a provider here)."""
    from axor_backend.routers.coding_api import OWN_SIGN_IN, provider_refusal

    if agent not in OWN_SIGN_IN:
        return None
    rec = (((await _dict(store, ACCOUNTS)).get(machine_id) or {}).get(account or "")
           if account else None)
    if rec is None:
        return await provider_refusal(store, *OWN_SIGN_IN[agent])
    return await provider_refusal(store, rec["provider"], rec.get("region") or "",
                                  rec.get("provider_name") or rec["provider"])


# ── the console's side ───────────────────────────────────────────────────────

async def _settings_machine(request: Request, machine_id: str) -> dict[str, Any]:
    """A machine whose accounts the caller sets: their own, or — an admin —
    a team runner (as Settings → machines' account settings)."""
    from axor_backend import permissions
    from axor_backend.routers.machines_api import _owner, _plain_id, is_team

    machine = await request.app.state.store.get_machine(_plain_id(machine_id, "machine_id"))
    if machine is not None and is_team(machine["owner"]):
        permissions.require_admin(getattr(request.state, "principal", None))
    elif machine is None or machine["owner"] != await _owner(request):
        raise HTTPException(404, "no such machine of yours")
    return machine


@router.post("/v1/machine-accounts/{machine_id}/providers", status_code=201)
async def add_account(machine_id: str, body: dict, request: Request) -> dict:
    """A provider account: its key only ever sealed to the machine. A field
    carrying the plain key is refused, so it is never sent here at all."""
    from axor_backend.routers.runners_api import SEAL_KEYS
    from axor_backend.vault_creds import EnrollmentInvalid

    store = request.app.state.store
    machine = await _settings_machine(request, machine_id)
    if not isinstance(body, dict) or set(body) - {"id", "provider", "endpoint", "base_url",
                                                  "sealed", "sealed_to"}:
        raise HTTPException(400, "only id, provider, endpoint, base_url, sealed and sealed_to: "
                                 "the plane never takes the key")
    aid = body.get("id")
    if not isinstance(aid, str) or not _ACCOUNT_ID.match(aid):
        raise HTTPException(400, "id is claude-code:provider-<provider>-<hex>")
    table = {p["id"]: p for p in await machine_presets(store, machine_id)}
    preset = table.get(str(body.get("provider") or ""))
    if preset is None:
        raise HTTPException(400, "pick one of the providers this machine's axor-wrap reported")
    if not aid.startswith(f"claude-code:provider-{preset['id']}-"):
        raise HTTPException(400, "the id names its provider")
    mine = (await _dict(store, ACCOUNTS)).get(machine_id) or {}
    if aid in mine:
        raise HTTPException(409, "this account exists — remove it to add it again")
    if len(mine) >= MAX_ACCOUNTS:
        raise HTTPException(400, f"at most {MAX_ACCOUNTS} provider accounts per machine")
    if preset["id"] == "custom":
        base = _url(body.get("base_url"))
        if base is None:
            raise HTTPException(400, "a custom provider's address is https:// (or http://localhost)")
        endpoint = {"id": "default", "label": "", "base_url": base}
    else:
        if body.get("base_url") not in (None, ""):
            raise HTTPException(400, "a preset's address is its own: pick an endpoint")
        want = str(body.get("endpoint") or preset["endpoints"][0]["id"])
        endpoint = next((e for e in preset["endpoints"] if e["id"] == want), None)
        if endpoint is None:
            raise HTTPException(400, f"{preset['name']} has no endpoint {want!r}")
    current = (await _dict(store, SEAL_KEYS)).get(machine_id)
    if not current:
        raise HTTPException(409, "this machine has not reported a key to seal to — update "
                                 "axor-wrap on it and let it connect")
    if body.get("sealed_to") != current:
        raise HTTPException(409, "the machine's key changed — reload and add it again")
    sealed = body.get("sealed")
    try:
        raw = base64.b64decode(sealed, validate=True) if isinstance(sealed, str) else b""
    except (binascii.Error, ValueError):
        raw = b""
    if not _SEALED_MIN <= len(raw) <= _SEALED_MAX or raw[0] != 4:
        raise HTTPException(400, "`sealed` is the key sealed to the machine's key, in base64")
    ts, by = now(), audit.actor(request)["who"]
    try:
        await _vault(store).enroll(VAULT_TOOL, f"{machine_id}/{aid}", "", [machine_id],
                                   sealed_secret=sealed,
                                   meta={"ts": ts, "by": by, "sealed_to": current})
    except EnrollmentInvalid as exc:
        raise HTTPException(400, exc.reason) from exc
    rec = {"provider": preset["id"], "provider_name": preset["name"], "region": preset["region"],
           "endpoint": endpoint["id"], "endpoint_label": endpoint.get("label") or "",
           "base_url": endpoint["base_url"] if preset["id"] == "custom" else "",
           "models": {}, "available": [], "source": "", "error": "", "state": "listing",
           "ts": ts, "by": by}
    held = await _dict(store, ACCOUNTS)
    await store.set_setting(ACCOUNTS, {**held, machine_id: {**(held.get(machine_id) or {}),
                                                             aid: rec}})
    await audit.record(store, request, "provider_account_added", machine["host"] or machine_id,
                       account=aid, provider=preset["id"])
    return next(a for a in await as_accounts(store, machine_id) if a["id"] == aid)


@router.put("/v1/machine-accounts/{machine_id}/providers/{account_id}")
async def choose_models(machine_id: str, account_id: str, body: dict, request: Request) -> dict:
    """The models an account's sessions start with, one per slot, picked from
    the list the machine fetched (or, with none, its preset's)."""
    store = request.app.state.store
    await _settings_machine(request, machine_id)
    held = await _dict(store, ACCOUNTS)
    rec = (held.get(machine_id) or {}).get(account_id)
    if rec is None:
        raise HTTPException(404, "no such provider account on this machine")
    chosen = body.get("models") if isinstance(body, dict) else None
    if not isinstance(chosen, dict) or set(chosen) - set(SLOTS):
        raise HTTPException(400, f"models are by slot: {', '.join(SLOTS)}")
    preset = next((p for p in await machine_presets(store, machine_id)
                   if p["id"] == rec["provider"]), {"known": []})
    offered = set(rec.get("available") or []) | set(preset.get("known") or [])
    models: dict[str, str] = {}
    for slot, mid in chosen.items():
        if mid in (None, ""):
            continue
        if not isinstance(mid, str) or not _MODEL.match(mid) \
                or (offered and mid not in offered and rec["provider"] != "custom"):
            raise HTTPException(400, f"{slot}: pick one of the models the provider listed")
        models[slot] = mid
    if not models.get("model"):
        raise HTTPException(400, "pick the model its sessions start with")
    rec = {**rec, "models": models, "state": "ready"}
    await store.set_setting(ACCOUNTS, {**held, machine_id: {**held[machine_id], account_id: rec}})
    return next(a for a in await as_accounts(store, machine_id) if a["id"] == account_id)


@router.delete("/v1/machine-accounts/{machine_id}/providers/{account_id}")
async def remove_account(machine_id: str, account_id: str, request: Request) -> dict:
    store = request.app.state.store
    machine = await _settings_machine(request, machine_id)
    if not await drop(store, machine_id, account_id):
        raise HTTPException(404, "no such provider account on this machine")
    await audit.record(store, request, "provider_account_removed", machine["host"] or machine_id,
                       account=account_id)
    return {"machine_id": machine_id, "id": account_id, "removed": True}


async def drop(store: Any, machine_id: str, account_id: str) -> bool:  # noqa: ANN401
    """An account gone: its key from the vault, its record, and the defaults
    and folders that named it."""
    held = await _dict(store, ACCOUNTS)
    mine = dict(held.get(machine_id) or {})
    if mine.pop(account_id, None) is None:
        return False
    await _vault(store).remove(VAULT_TOOL, f"{machine_id}/{account_id}")
    await store.set_setting(ACCOUNTS, {**held, machine_id: mine})
    machine = await store.get_machine(machine_id)
    settings = (machine or {}).get("account_settings") or {}
    if settings:
        kept = {"accounts": {k: v for k, v in (settings.get("accounts") or {}).items()
                             if k != account_id},
                "defaults": {k: v for k, v in (settings.get("defaults") or {}).items()
                             if v != account_id},
                "folders": [f for f in settings.get("folders") or []
                            if f.get("account") != account_id]}
        if kept != settings:
            await store.set_machine_account_settings(machine_id, kept)
    return True


# ── the machine's side ───────────────────────────────────────────────────────

@router.get("/v1/machines/{machine_id}/provider-accounts")
async def machine_accounts(machine_id: str, request: Request) -> dict:
    """The machine's provider accounts, each key still sealed to it — the only
    machine its vault scope lets it go to."""
    from axor_backend.routers.machines_api import _own_machine
    from axor_backend.vault_creds import DispenseDenied

    await _own_machine(request, machine_id)
    store = request.app.state.store
    mine = (await _dict(store, ACCOUNTS)).get(machine_id) or {}
    vault = _vault(store)
    out = []
    for aid, rec in mine.items():
        try:
            got = await vault.dispense(machine_id, VAULT_TOOL, f"{machine_id}/{aid}")
        except DispenseDenied:
            continue
        out.append({"id": aid, "provider": rec["provider"], "endpoint": rec.get("endpoint") or "",
                    **({"base_url": rec["base_url"]} if rec.get("base_url") else {}),
                    "models": rec.get("models") or {}, "state": rec.get("state") or "listing",
                    "name": label(rec), "sealed": got.get("sealed_secret") or ""})
    return {"accounts": out, "rev": await revision(store, machine_id)}


@router.post("/v1/machines/{machine_id}/provider-accounts/{account_id}/models")
async def machine_models(machine_id: str, account_id: str, body: dict, request: Request) -> dict:
    """What the provider listed for this key, as the machine asked it."""
    from axor_backend.routers.machines_api import _own_machine

    await _own_machine(request, machine_id)
    store = request.app.state.store
    held = await _dict(store, ACCOUNTS)
    rec = (held.get(machine_id) or {}).get(account_id)
    if rec is None:
        raise HTTPException(404, "no such provider account on this machine")
    ids = body.get("models") if isinstance(body, dict) else None
    if not isinstance(ids, list):
        raise HTTPException(400, "models is a list of model ids")
    available = sorted({m for m in ids[:MAX_MODELS] if isinstance(m, str) and _MODEL.match(m)})
    source = body.get("source") if body.get("source") in ("provider", "preset") else "preset"
    error = "".join(c for c in str(body.get("error") or "") if c.isprintable())[:200]
    rec = {**rec, "available": available, "source": source, "error": error}
    await store.set_setting(ACCOUNTS, {**held, machine_id: {**held[machine_id], account_id: rec}})
    return {"id": account_id, "models": len(available)}
