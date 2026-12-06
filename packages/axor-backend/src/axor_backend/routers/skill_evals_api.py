"""Skill evals: which coding-agent skills help, and what they cost.

`python -m axor_eval.skills run SPEC --plane` posts its report here (the same
JSON it writes with --out): per skill, what it does alone and on top of the
others, whether the agent opened it, and its token cost; per arm, solved k/n,
tokens and cost. The plane stores it as written and serves it back — it
re-judges nothing. Each trial's agent answer and check output are cut short:
the report is the evidence, not a log store.
"""
from __future__ import annotations

import json
import re
import uuid
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Request

router = APIRouter(prefix="/v1/skill-evals", tags=["skill-evals"])

_ID = re.compile(r"^[A-Za-z0-9_.:-]{1,64}$")
MAX_REPORT_BYTES = 2_000_000
_CUT = 600


def _validated(body: dict) -> dict:
    skills = body.get("skills")
    if not isinstance(skills, list) or not skills or not all(isinstance(s, str) for s in skills):
        raise HTTPException(400, "skills must be a non-empty list of names")
    for key in ("per_skill", "per_task", "trials", "arms"):
        if not isinstance(body.get(key, []), list):
            raise HTTPException(400, f"{key} must be a list")
    if not isinstance(body.get("overall", {}), dict):
        raise HTTPException(400, "overall must be an object")
    doc = {k: body[k] for k in ("agent", "model", "skills", "arms", "per_skill", "overall",
                                "per_task", "trials") if k in body}
    # run on another provider than Anthropic: Claude Code's own cost figures are
    # Anthropic's prices, so the laptop sent none — said, never guessed
    if body.get("price") == "unknown":
        doc["price"] = "unknown"
    pricing = body.get("pricing")
    if isinstance(pricing, dict) and isinstance(pricing.get("provider"), str) \
            and isinstance(pricing.get("model"), str):
        doc["pricing"] = {"provider": pricing["provider"][:40], "model": pricing["model"][:128]}
    doc["example"] = False   # only the plane's own example says it is one
    doc["trials"] = [
        {**t, "answer": str(t.get("answer", ""))[:_CUT],
         "check_output": str(t.get("check_output", ""))[-_CUT:]}
        for t in doc.get("trials", []) if isinstance(t, dict)
    ]
    if len(json.dumps(doc)) > MAX_REPORT_BYTES:
        raise HTTPException(413, f"a skill eval report is at most {MAX_REPORT_BYTES} bytes")
    return doc


def _mean(xs: list[float]) -> float | None:
    return round(sum(xs) / len(xs), 4) if xs else None


def priced(doc: dict, prices: Any) -> dict:  # noqa: ANN401 - catalog.Catalog
    """A report run on another provider (Claude Code's own costs taken out,
    ``price: "unknown"``) priced from the catalog: each trial's tokens × its
    model's price, and each arm's mean and per-solved cost from those. A
    trial's input counts its cache writes (axor-eval adds them up), priced as
    input. Left as it is when the catalog has no price for every count."""
    p = doc.get("pricing") or {}
    if doc.get("price") != "unknown" or not p:
        return doc
    trials = doc.get("trials") or []
    costs: list[float | None] = [
        prices.cost(p["provider"], p["model"], {
            "input_tokens": int(t.get("input_tokens") or 0),
            "cache_read_input_tokens": int(t.get("cache_read_tokens") or 0),
            "output_tokens": int(t.get("output_tokens") or 0)}) for t in trials]
    if not trials or any(c is None for c in costs):
        return doc
    trials = [{**t, "cost_usd": round(c or 0.0, 6)} for t, c in zip(trials, costs, strict=True)]

    def summary(s: dict, task: str | None) -> dict:
        def rows(arm: str) -> list[dict]:
            return [t for t in trials if t.get("arm") == arm
                    and (task is None or t.get("task") == task)]

        arms = []
        for a in s.get("arms") or []:
            mine = rows(a.get("arm"))
            c = [t["cost_usd"] for t in mine]
            solved = sum(bool(t.get("solved")) for t in mine)
            arms.append({**a, "mean_cost_usd": _mean(c),
                         "cost_per_solved_usd": round(sum(c) / solved, 4) if solved else None})
        vs = [{**v, "cost_delta_usd": round(a - b, 4)
               if (a := _mean([t["cost_usd"] for t in rows(v.get("arm"))])) is not None
               and (b := _mean([t["cost_usd"] for t in rows(v.get("base"))])) is not None
               else None} for v in s.get("vs_none") or []]
        return {**s, "arms": arms, "vs_none": vs}

    entry = prices.price(p["provider"], p["model"]) or {}
    return {**doc, "trials": trials, "price": "catalog",
            "overall": summary(doc.get("overall") or {}, None),
            "per_task": [summary(t, t.get("task")) for t in doc.get("per_task") or []],
            "pricing": {**p, "checked": entry.get("checked") or "",
                        "source": entry.get("source") or ""}}


@router.post("", status_code=201)
async def post_eval(body: dict, request: Request) -> dict:
    eval_id = body.get("eval_id") or f"se-{uuid.uuid4().hex[:10]}"
    if not isinstance(eval_id, str) or not _ID.match(eval_id):
        raise HTTPException(400, "eval_id must be a plain id")
    from axor_backend import catalog

    store = request.app.state.store
    doc = priced(_validated(body), await catalog.catalog(store))
    await store.put_skill_eval(eval_id, doc, datetime.now(UTC).isoformat())
    return {"eval_id": eval_id}


@router.get("")
async def list_evals(request: Request, limit: int = 50) -> dict:
    return {"evals": await request.app.state.store.list_skill_evals(max(1, min(limit, 200)))}


@router.get("/{eval_id}")
async def get_eval(eval_id: str, request: Request) -> dict:
    found = await request.app.state.store.get_skill_eval(eval_id)
    if found is None:
        raise HTTPException(404, f"no skill eval {eval_id!r}")
    return found
