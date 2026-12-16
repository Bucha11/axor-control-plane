"""One search box for the app's header: steps of runs, the team's skills, its
memory and the caller's own sessions — only what the caller already reads on
those screens, and stricter where a person is concerned: a teammate's coding
session (its steps too) is not found unless it is a pair the caller is in.
Sessions on a laptop are end-to-end sealed: the plane cannot search them; the
app searches their titles itself (components/GlobalSearch).
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Request

from axor_backend.deps import PrincipalDep, StoreDep

router = APIRouter(tags=["search"])

PER_KIND = 10
MIN_QUERY, MAX_QUERY = 2, 200


def _hit(needle: str, *texts: object) -> bool:
    return any(needle in str(t or "").lower() for t in texts)


@router.get("/v1/search")
async def search(q: str, request: Request, store: StoreDep, principal: PrincipalDep) -> dict:
    from axor_backend.routers.pair_api import _mine, _now, _opened_by_developer, _visible
    from axor_backend.routers.runners_api import hidden_runner_nodes
    from axor_backend.routers.runs import search_steps

    needle = q.strip().lower()
    if not MIN_QUERY <= len(needle) <= MAX_QUERY:
        raise HTTPException(422, f"search for {MIN_QUERY} to {MAX_QUERY} characters")
    kinds = await store.node_kinds()
    # a runner's job sessions, for whom they do not concern (as every list hides them)
    hidden = await hidden_runner_nodes(request, kinds)

    def theirs(node_id: str) -> bool:
        """A coding session of someone else: not the caller's to find."""
        prof = kinds.get(node_id) or {}
        return prof.get("kind") == "coding" and not _mine(principal, prof)

    pairs = [p for p in await store.list_pairs(_now().isoformat())
             if p["node_id"] not in hidden and _visible(p, principal)
             and _opened_by_developer(p, kinds.get(p["node_id"], {}))]
    in_pairs = {p["node_id"] for p in pairs}

    found = await search_steps(store, request, text=needle, limit=500)
    steps = [s for s in found["steps"] if not theirs(s["node_id"]) or s["node_id"] in in_pairs]

    sessions: list[dict[str, Any]] = []
    for node_id, prof in kinds.items():
        if prof.get("kind") != "coding" or node_id in hidden \
                or not _hit(needle, node_id, prof.get("title"), prof.get("repo_label"),
                            prof.get("repo")):
            continue
        if not theirs(node_id):
            sessions.append({"node_id": node_id, "title": prof.get("title", ""),
                             "repo": prof.get("repo_label") or prof.get("repo", ""), "pair": None})
    for p in pairs:
        prof = kinds.get(p["node_id"], {})
        if _hit(needle, p["node_id"], prof.get("title"), prof.get("developer")) \
                and not any(s["node_id"] == p["node_id"] for s in sessions):
            sessions.append({"node_id": p["node_id"], "title": prof.get("title", ""),
                             "repo": prof.get("repo_label") or prof.get("repo", ""),
                             "pair": p["token"]})

    skills = [{"name": t["name"], "description": t["latest"].get("description", "")}
              for t in await store.team_skills()
              if _hit(needle, t["name"], t["latest"].get("description"))]
    memory = [{"repo": m["repo"], "key": m["key"], "text": str(m["doc"].get("text", ""))[:200]}
              for m in await store.memory_items_of()
              if _hit(needle, m["key"], m["repo"], m["doc"].get("text"))]

    return {"q": q, "steps": steps[:PER_KIND], "sessions": sessions[:PER_KIND],
            "skills": skills[:PER_KIND], "memory": memory[:PER_KIND]}
