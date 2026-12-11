"""The model catalog: which models each provider offers, at what price.

Prices are a curated table in the repository (``model_prices.json``): per
model, USD per 1M tokens for fresh input, output, cache reads and cache
writes, its context size, the day it was checked and the vendor's page it was
read on. A number not on that page is ``null`` — never guessed — and a cost
that needs it is "price unknown". OpenRouter's public model list carries
prices too, so the plane may refresh those from it once a day; no other
vendor is called from here.

Usage comes from Claude Code's transcripts and reports, in the field names of
whichever API the provider speaks; :func:`normalise` is the one place they
become the four counts a price applies to:

- Anthropic: ``input_tokens`` (fresh), ``cache_creation_input_tokens`` (or its
  ``cache_creation.ephemeral_*`` parts), ``cache_read_input_tokens``,
  ``output_tokens``;
- DeepSeek: ``prompt_cache_hit_tokens`` / ``prompt_cache_miss_tokens``,
  ``completion_tokens``;
- OpenAI: ``prompt_tokens`` / ``input_tokens`` with ``…_details.cached_tokens``
  among them, ``completion_tokens`` / ``output_tokens``.
"""
from __future__ import annotations

import json
import re
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from pathlib import Path
from typing import Any

FIELDS = ("input", "output", "cache_read", "cache_write")
ANTHROPIC = "anthropic"
OPENROUTER = "openrouter"
# OpenAI's own API (Codex on an OpenAI key): priced at OpenRouter's rows for
# "openai/<model>" — OpenRouter passes the provider's list price on
OPENAI = "openai"
OPENROUTER_URL = "https://openrouter.ai/api/v1/models"
OPENROUTER_SETTING = "model_prices_openrouter"
REFRESH = timedelta(days=1)
_DATED = re.compile(r"-\d{8}$")


@lru_cache(maxsize=1)
def table() -> dict[str, Any]:
    return json.loads((Path(__file__).with_name("model_prices.json")).read_text(encoding="utf-8"))


def model_key(model: str) -> str:
    """A model id as the table knows it: lower case, without Claude Code's
    ``[1m]`` context suffix or a dated snapshot's ``-20251001``."""
    key = (model or "").strip().lower()
    key = re.sub(r"\[[^\]]*\]$", "", key)
    return _DATED.sub("", key)


def _flat(usage: Any) -> dict[str, int]:  # noqa: ANN401 - JSON
    out: dict[str, int] = {}
    if not isinstance(usage, dict):
        return out
    for k, v in usage.items():
        if isinstance(v, dict):
            for k2, v2 in _flat(v).items():
                out[f"{k}.{k2}"] = v2
        elif isinstance(v, int | float) and not isinstance(v, bool) and v >= 0:
            out[str(k)] = int(v)
    return out


def normalise(usage: Any) -> dict[str, int]:  # noqa: ANN401 - JSON
    """``{input, output, cache_read, cache_write}`` from a usage in any of
    the APIs' shapes (the module docstring); ``input`` is fresh input only."""
    u = _flat(usage)
    if "prompt_cache_hit_tokens" in u or "prompt_cache_miss_tokens" in u:     # DeepSeek
        return {"input": u.get("prompt_cache_miss_tokens", 0),
                "output": u.get("completion_tokens", u.get("output_tokens", 0)),
                "cache_read": u.get("prompt_cache_hit_tokens", 0), "cache_write": 0}
    cached = u.get("prompt_tokens_details.cached_tokens",
                   u.get("input_tokens_details.cached_tokens"))
    if "prompt_tokens" in u or cached is not None:                          # OpenAI
        prompt = u.get("prompt_tokens", u.get("input_tokens", 0))
        return {"input": max(0, prompt - (cached or 0)),
                "output": u.get("completion_tokens", u.get("output_tokens", 0)),
                "cache_read": cached or 0, "cache_write": 0}
    write = u.get("cache_creation_input_tokens")                            # Anthropic
    if write is None:
        write = sum(v for k, v in u.items() if k.startswith("cache_creation."))
    return {"input": u.get("input_tokens", 0), "output": u.get("output_tokens", 0),
            "cache_read": u.get("cache_read_input_tokens", 0), "cache_write": write}


class Catalog:
    """The table, with OpenRouter's refreshed prices when the plane has them."""

    def __init__(self, openrouter: dict[str, Any] | None = None) -> None:
        self.by: dict[tuple[str, str], dict[str, Any]] = {}
        for m in table()["models"]:
            for mid in (m["model"], *m.get("aliases", [])):
                self.by[(m["provider"], model_key(mid))] = m
        for mid, m in ((openrouter or {}).get("models") or {}).items():
            self.by.setdefault((OPENROUTER, model_key(mid)), m)
            if mid.startswith(f"{OPENAI}/"):
                own = mid.split("/", 1)[1]
                self.by.setdefault((OPENAI, model_key(own)), {
                    **m, "provider": OPENAI, "model": own,
                    "note": f"OpenRouter's price for {mid}"})

    def models(self, provider: str) -> list[str]:
        """The ids it prices for ``provider``."""
        return [m["model"] for (p, _k), m in self.by.items() if p == provider]

    def price(self, provider: str, model: str) -> dict[str, Any] | None:
        key = model_key(model)
        found = self.by.get((provider, key))
        if found is None and provider == OPENROUTER:
            # OpenRouter's own ids: "anthropic/claude-opus-5.5"
            found = self.by.get((provider, key.lstrip("~")))
        return found

    def cost(self, provider: str, model: str, usage: Any) -> float | None:  # noqa: ANN401
        """USD for ``usage`` of ``model`` on ``provider``; None when a count
        it has has no price (unknown, never guessed)."""
        p = self.price(provider, model)
        if p is None:
            return None
        n = normalise(usage)
        total = 0.0
        for f in FIELDS:
            if n[f]:
                if p.get(f) is None:
                    return None
                total += n[f] * float(p[f]) / 1_000_000
        return total

    def spent(self, provider: str, usage_by_model: Any) -> dict[str, Any]:  # noqa: ANN401
        """A session's ``{model: usage}`` priced: ``usd`` None when any of its
        models' price is unknown (``unknown`` names them), its tokens."""
        usd: float | None = 0.0
        unknown: list[str] = []
        tokens = 0
        for model, usage in (usage_by_model or {}).items() if isinstance(usage_by_model,
                                                                         dict) else []:
            n = normalise(usage)
            tokens += sum(n.values())
            c = self.cost(provider, str(model), usage)
            if c is None:
                unknown.append(str(model))
            elif usd is not None:
                usd += c
        return {"usd": None if unknown else round(usd or 0.0, 6), "unknown": unknown,
                "tokens": tokens}


async def catalog(store: Any) -> Catalog:  # noqa: ANN401
    held = await store.get_setting(OPENROUTER_SETTING)
    return Catalog(held if isinstance(held, dict) else None)


def _per_million(value: Any) -> float | None:  # noqa: ANN401 - OpenRouter's "0.000003"
    try:
        x = float(value)
    except (TypeError, ValueError):
        return None
    return round(x * 1_000_000, 6) if x >= 0 else None


def openrouter_prices(body: Any) -> dict[str, dict[str, Any]]:  # noqa: ANN401
    """OpenRouter's /api/v1/models as the table's rows (per token → per 1M)."""
    out: dict[str, dict[str, Any]] = {}
    for m in (body or {}).get("data") or [] if isinstance(body, dict) else []:
        if not isinstance(m, dict) or not isinstance(m.get("id"), str) \
                or not isinstance(m.get("pricing"), dict) or len(m["id"]) > 128:
            continue
        p = m["pricing"]
        row = {"provider": OPENROUTER, "model": m["id"], "input": _per_million(p.get("prompt")),
               "output": _per_million(p.get("completion")),
               "cache_read": _per_million(p.get("input_cache_read")),
               "cache_write": _per_million(p.get("input_cache_write")),
               "context": m["context_length"] if isinstance(m.get("context_length"), int)
               else None, "source": OPENROUTER_URL}
        if row["input"] is None or row["output"] is None:
            continue
        out[m["id"]] = row
    return dict(list(out.items())[:2000])


async def _fetch_openrouter() -> Any:  # noqa: ANN401 - JSON
    import httpx

    async with httpx.AsyncClient(timeout=20.0) as client:
        r = await client.get(OPENROUTER_URL, headers={"User-Agent": "axor-control-plane"})
        r.raise_for_status()
        return r.json()


async def refresh_openrouter(store: Any, fetch: Any = None) -> bool:  # noqa: ANN401
    """OpenRouter's public prices, asked at most once a day (``fetch`` is
    how; tests pass their own). False when not due or it did not answer."""
    held = await store.get_setting(OPENROUTER_SETTING)
    held = held if isinstance(held, dict) else {}
    now = datetime.now(UTC)
    try:
        last = datetime.fromisoformat(str(held.get("asked") or ""))
    except ValueError:
        last = None
    if last is not None and now - last < REFRESH:
        return False
    # asked now, whatever comes of it: a failing source is not asked every read
    await store.set_setting(OPENROUTER_SETTING, {**held, "asked": now.isoformat()})
    try:
        models = openrouter_prices(await (fetch or _fetch_openrouter)())
    except Exception:  # noqa: BLE001 - the table's own prices stand
        return False
    if not models:
        return False
    await store.set_setting(OPENROUTER_SETTING, {"asked": now.isoformat(),
                                                 "checked": now.date().isoformat(),
                                                 "models": models})
    return True
