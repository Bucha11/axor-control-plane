"""The workspace's tool policy — what each of an agent's tools does.

It lived only in the browser that wrote it (the frontend's persisted store).
A second person — the security lead the receipt was sent to, a teammate, the
same person on another machine — opened Policy and got it rebuilt from the
agent's runs instead: a refund tool as "reads", the ticket's outside-text field
and the email's deciding argument gone. The guard enforced the manifests it
was started with while Policy, and "Safe to ship?" checking "the rules from
Policy", showed different rules. Kept here, it is one policy for everyone.

The shape is the frontend's ``ToolClass`` per tool name; validated so a typo
is a 400 naming the field, not a policy that quietly reads as something else.
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response

from axor_backend import audit
from axor_backend.clock import now
from axor_backend.deps import StoreDep

router = APIRouter(prefix="/v1/policy", tags=["policy"])
# what an agent's proxy reads on its own key (auth._AGENT_READS)
node_router = APIRouter(prefix="/v1/plane", tags=["policy"])

SETTING = "tool_policy"
KLASSES = ("READ", "WRITE", "EXPORT", "EXEC")
_STRINGS = ("url", "source", "consequence")
_LISTS = ("outsideFields", "driving")
MAX_TOOLS = 500


def _tool(name: str, raw: object) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise HTTPException(400, f"tools[{name!r}] must be an object")
    if raw.get("klass") not in KLASSES:
        raise HTTPException(400, f"tools[{name!r}].klass must be one of {'|'.join(KLASSES)}")
    out: dict[str, Any] = {"klass": raw["klass"], "outside": bool(raw.get("outside", False))}
    for key in _STRINGS:
        if raw.get(key) is not None:
            if not isinstance(raw[key], str):
                raise HTTPException(400, f"tools[{name!r}].{key} must be a string")
            out[key] = raw[key][:2000]
    for key in _LISTS:
        if raw.get(key) is not None:
            v = raw[key]
            if not isinstance(v, list) or not all(isinstance(x, str) for x in v):
                raise HTTPException(400, f"tools[{name!r}].{key} must be a list of strings")
            out[key] = v[:100]
    if raw.get("trusted") is not None:
        t = raw["trusted"]
        if not isinstance(t, dict) or not all(
                isinstance(k, str) and isinstance(v, list) and all(isinstance(x, str) for x in v)
                for k, v in t.items()):
            raise HTTPException(
                400, f"tools[{name!r}].trusted must map arguments to lists of values")
        out["trusted"] = t
    if isinstance(raw.get("args_schema"), dict):
        out["args_schema"] = raw["args_schema"]
    return out


@router.get("")
async def get_policy(store: StoreDep) -> dict:
    saved = await store.get_setting(SETTING)
    if not isinstance(saved, dict):
        return {"tools": {}, "updated_ts": None, "version": 0}
    return {"tools": saved.get("tools") or {}, "updated_ts": saved.get("updated_ts"),
            "version": int(saved.get("version") or 0)}


# Saved from two browsers, the policy each read went back whole: the one read
# before would put back a tool's rules the other changed (QA-212). The screen
# sends the version it read; a save of a change from an older one is refused
# with the tools changed since. No version (a script, an older screen): as before.
MAX_CHANGED_IN = 2000


HELD = "tool_addresses_held"


@router.get("/addresses")
async def held_addresses(store: StoreDep) -> dict:
    """Tool addresses a running proxy holds back: changed in Policy, not
    signed by an operator yet (axor_proxy.plane_policy). Policy asks for the
    signature; ``version`` is the node's desired-state version the signed
    command goes on top of. Only what still matches the policy is listed."""
    saved = await store.get_setting(SETTING)
    tools = (saved.get("tools") or {}) if isinstance(saved, dict) else {}
    held = await store.get_setting(HELD)
    out = []
    for node, waiting in sorted((held if isinstance(held, dict) else {}).items()):
        for tool, url in sorted(waiting.items()):
            if (tools.get(tool) or {}).get("url") != url:
                continue
            current = await store.get_desired(node)
            out.append({"node_id": node, "tool": tool, "url": url,
                        "version": current[0] if current else 0})
    return {"held": out}


@router.put("")
async def put_policy(body: dict, request: Request, store: StoreDep) -> dict:
    tools = body.get("tools")
    if not isinstance(tools, dict) or len(tools) > MAX_TOOLS:
        raise HTTPException(400, f"tools must be an object of at most {MAX_TOOLS} tools")
    seen = body.get("version")
    if seen is not None and (not isinstance(seen, int) or isinstance(seen, bool)):
        raise HTTPException(400, "version is the policy's version as read (an integer)")
    clean = {str(name)[:200]: _tool(str(name), raw) for name, raw in tools.items()}
    before = await store.get_setting(SETTING)
    before = before if isinstance(before, dict) else {}
    prior = before.get("tools") or {}
    version = int(before.get("version") or 0)
    changed = sorted(n for n in set(prior) | set(clean) if prior.get(n) != clean.get(n))
    if not changed:
        return {"tools": clean, "updated_ts": before.get("updated_ts"), "changed": [],
                "version": version}
    changed_in: dict[str, int] = dict(before.get("changed_in") or {})
    if seen is not None and seen != version:
        since = sorted(n for n, v in changed_in.items() if v > seen)
        words = ", ".join(since[:10]) + (" …" if len(since) > 10 else "")
        raise HTTPException(409, {
            "code": "stale", "changed": since, "version": version,
            "ts": before.get("updated_ts"),
            "detail": f"someone changed the policy since you opened it"
                      f"{f' ({words})' if words else ''} — reload to see it; "
                      "nothing was saved"})
    ts = now()
    version += 1
    changed_in.update({n: version for n in changed})
    if len(changed_in) > MAX_CHANGED_IN:
        changed_in = dict(sorted(changed_in.items(), key=lambda kv: kv[1])[-MAX_CHANGED_IN:])
    await store.set_setting(SETTING, {"tools": clean, "updated_ts": ts, "version": version,
                                      "changed_in": changed_in})
    await audit.record(store, request, "policy_saved", ", ".join(changed)[:300])
    return {"tools": clean, "updated_ts": ts, "changed": changed, "version": version}


@node_router.post("/{node_id}/addresses")
async def report_held(node_id: str, body: dict, store: StoreDep) -> dict:
    """A proxy says which of its tools' new addresses wait for a signature
    (an empty ``held`` once none does). Spoken as the node: a node-bound key
    reports only its own (auth.plane_node_of)."""
    held = body.get("held")
    if not isinstance(held, dict) or len(held) > MAX_TOOLS or not all(
            isinstance(k, str) and isinstance(v, str) for k, v in held.items()):
        raise HTTPException(400, "send {\"held\": {tool: url}}")
    saved = await store.get_setting(HELD)
    saved = dict(saved) if isinstance(saved, dict) else {}
    if held:
        saved[node_id[:200]] = {k[:200]: v[:2000] for k, v in held.items()}
    else:
        saved.pop(node_id, None)
    await store.set_setting(HELD, saved)
    return {"held": len(held)}


def _untrusted_fields(c: dict[str, Any]) -> list[str]:
    """The frontend's policyConfig.untrustedFields, so a proxy that reads its
    rules here decides with what the download would have held."""
    if not c.get("outside"):
        return []
    fields = [f.strip() for f in c.get("outsideFields") or [] if f.strip()]
    return [f if f.startswith("result") else f"result.{f}" for f in fields] or ["result.*"]


@node_router.get("/{node_id}/policy")
async def node_policy(node_id: str, request: Request, response: Response,
                      store: StoreDep) -> Any:  # noqa: ANN401 - a dict, or a 304
    """What an agent's proxy runs with, read on its own key: where each tool
    lives and the tools' manifests, compiled from the workspace's policy as
    the onboarding's download is. The proxy took them as two files someone
    downloaded and put beside it, and again after every change; it reads
    them here instead, and again when ``version`` moves (``If-None-Match``
    answers 304 while it has not).

    A node-bound key reads only under its own node (auth.plane_node_of); the
    store is the key's workspace, so another workspace's policy is not here."""
    from axor_backend.wrap_api import wrap_manifests

    saved = await store.get_setting(SETTING)
    tools: dict[str, Any] = (saved.get("tools") or {}) if isinstance(saved, dict) else {}
    if not tools:
        raise HTTPException(404, "this workspace has no tools in its policy yet — "
                                 "add them on the connect page or in Policy")
    version = int(saved.get("version") or 0)
    etag = f'"{version}"'
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers={"etag": etag})
    bundle = await wrap_manifests({"tools": [
        {"id": name, "source": c.get("source") or c.get("url") or "", "description": "",
         "args_schema": c.get("args_schema") or {"type": "object"},
         "effect": {"default_class": c["klass"], "driving_args": c.get("driving") or [],
                    "untrusted_fields": _untrusted_fields(c)}}
        for name, c in tools.items()]})
    response.headers["etag"] = etag
    return {"node_id": node_id, "version": version,
            "tools": {name: c["url"] for name, c in tools.items() if c.get("url")},
            "manifests": bundle["manifests"]}
