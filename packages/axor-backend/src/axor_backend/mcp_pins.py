"""The MCP tool fingerprint, the backend's copy (the proxy's is
`axor_proxy.pins`; the backend does not import the proxy). Both are held to
`test-vectors/mcp-fingerprint.json`.

    tool_hash   = sha256(JCS({name, title, description, inputSchema,
                              outputSchema, annotations}))   missing -> null
    server_hash = sha256(JCS([[name, tool_hash], ...] sorted by name))

A float is canonicalized as {"$float": repr(f)}: axor-core's JCS refuses
floats, and JSON Schemas carry them.
"""
from __future__ import annotations

import hashlib
from typing import Any

from axor_core.kernel.jcs import canonicalize

FIELDS = ("name", "title", "description", "inputSchema", "outputSchema", "annotations")


def _floats_tagged(value: Any) -> Any:  # noqa: ANN401 - arbitrary JSON
    if isinstance(value, bool) or value is None:
        return value
    if isinstance(value, float):
        return {"$float": repr(value)}
    if isinstance(value, dict):
        return {str(k): _floats_tagged(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_floats_tagged(v) for v in value]
    return value


def _sha(value: Any) -> str:  # noqa: ANN401 - arbitrary JSON
    return hashlib.sha256(canonicalize(_floats_tagged(value))).hexdigest()


def fingerprint(tools: list[dict[str, Any]]) -> tuple[str, dict[str, str]]:
    hashes = {str(t.get("name", "")): _sha({f: t.get(f) for f in FIELDS}) for t in tools}
    return _sha(sorted([n, h] for n, h in hashes.items())), hashes


def changes(old: dict[str, Any] | None, new: dict[str, Any]) -> list[dict[str, Any]]:
    """Per tool: added, removed, or changed and in which fields."""
    old_tools = (old or {}).get("tools", {})
    out: list[dict[str, Any]] = []
    for name in sorted(set(old_tools) | set(new["tools"])):
        if name not in old_tools:
            out.append({"tool": name, "change": "added"})
        elif name not in new["tools"]:
            out.append({"tool": name, "change": "removed"})
        else:
            fields = [f for f in FIELDS
                      if _sha(old_tools[name].get(f)) != _sha(new["tools"][name].get(f))]
            if fields:
                out.append({"tool": name, "change": "changed", "fields": fields})
    return out
