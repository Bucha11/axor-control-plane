"""Agent tree runs: a tree of coding agents (axor-wrap `tree run`) as one view.

The tree run posts a snapshot of itself as it goes — stages, each node's agent
and model and the plane node id each run of it is, and the context items that
flowed between them, marked pushed, withheld (untrusted) or cut. Cutting an
item is NOT done here: it is the ordinary signed command door on the tree's own
node (`pending_excision`), which the run takes before its next stage.

Each run of a node is a governed session of its own, reporting under its node
id like any other: what it was asked, what it said on the way, its tool calls
and its answer. `GET /v1/trees/{tree_run}/runs/{node_id}/steps` reads them,
for a run of THIS tree only, as the pair feed shows a session
(pair_api._step) — read-only: a tree's steps run headless.
"""
from __future__ import annotations

import json
import re
from datetime import UTC, datetime

from fastapi import APIRouter, HTTPException, Request

from axor_backend.examples import is_demo_tree

router = APIRouter(prefix="/v1/trees", tags=["trees"])

_ID = re.compile(r"^[A-Za-z0-9_.:-]{1,64}$")
_STATUSES = ("running", "paused", "stopped", "done", "failed")
MAX_DOC_BYTES = 1_000_000
# a run's steps as its page shows them: the newest this many
MAX_STEPS = 500


@router.post("/{tree_run}", status_code=204)
async def put_tree(tree_run: str, body: dict, request: Request) -> None:
    if not _ID.match(tree_run):
        raise HTTPException(400, "tree_run must be a plain id")
    status = body.get("status", "running")
    if status not in _STATUSES:
        raise HTTPException(400, f"status must be one of {list(_STATUSES)}")
    if not isinstance(body.get("nodes", {}), dict) or not isinstance(body.get("items", []), list):
        raise HTTPException(400, "nodes is an object, items a list")
    doc = {k: body[k] for k in ("task", "stages", "nodes", "items", "flow", "excised", "seq")
           if k in body}
    if len(json.dumps(doc)) > MAX_DOC_BYTES:
        raise HTTPException(413, f"a tree snapshot is at most {MAX_DOC_BYTES} bytes")
    await request.app.state.store.put_tree_run(
        tree_run, status, doc, datetime.now(UTC).isoformat())


@router.get("")
async def list_trees(request: Request, limit: int = 50) -> dict:
    from axor_backend.routers.runners_api import hidden_runner_trees

    hidden = await hidden_runner_trees(request)
    trees = [t for t in await request.app.state.store.list_tree_runs(max(1, min(limit, 200)))
             if t["tree_run"] not in hidden]
    # the proxy's demo tree says what it is, beside the workspace's own
    return {"trees": [{**t, "demo": is_demo_tree(t["tree_run"])} for t in trees]}


@router.get("/{tree_run}")
async def get_tree(tree_run: str, request: Request) -> dict:
    found = await request.app.state.store.get_tree_run(tree_run)
    if found is None:
        raise HTTPException(404, f"no tree run {tree_run!r}")
    return {**found, "demo": is_demo_tree(tree_run)}


def _run_ids(doc: dict) -> set[str]:
    """The node ids of every run of the tree — and the earlier runs of a step
    that asked its person (`rounds`)."""
    ids: set[str] = set()
    for node in (doc.get("nodes") or {}).values():
        for run in (node or {}).get("runs") or []:
            if not isinstance(run, dict):
                continue
            ids.add(str(run.get("node_id") or ""))
            ids.update(str(r.get("node_id") or "") for r in run.get("rounds") or []
                       if isinstance(r, dict))
    return ids - {""}


@router.get("/{tree_run}/runs/{node_id}/steps")
async def run_steps(tree_run: str, node_id: str, request: Request) -> dict:
    from axor_backend.routers.pair_api import _step

    store = request.app.state.store
    found = await store.get_tree_run(tree_run)
    if found is None:
        raise HTTPException(404, f"no tree run {tree_run!r}")
    if node_id not in _run_ids(found):
        raise HTTPException(404, f"{node_id!r} is not a run of this tree")
    rows = await store.node_events_after(node_id, 0, MAX_STEPS)
    return {"node_id": node_id,
            "steps": [{**st, "run": run} for i, run, line in rows
                      if (st := _step(i, line)) is not None]}
