"""How a swarm's state (swarms.py) lies in the database: what grows with its
agents and with time is a row each, the rest is one small document.

In memory it is one document all the same, and nothing in swarms.py knows of
rows. A write stores the rows that changed (storage.put_swarm)."""
from __future__ import annotations

from collections.abc import Callable, Iterable
from typing import Any

TRACE_MAX = 500

# part -> what names an item of it. Slots are a map; the others are lists.
_KEY: dict[str, Callable[[dict[str, Any]], Any]] = {
    "slots": lambda s: s["slot"],
    "orders": lambda o: o["n"],
    "gates": lambda g: g["doc_id"],
    "refusals": lambda r: r["n"],          # an order is refused once
    "trace": lambda t: t["n"],
}
READ = ("slots", "orders", "gates", "refusals")         # the trace is only written


def split(doc: dict[str, Any]) -> tuple[dict[str, Any], dict[str, dict[str, Any]]]:
    """The small document, and each part of ``doc`` as its rows by key. A part
    that was not read is not there, and its rows stay as they are."""
    parts = {}
    for part, key in _KEY.items():
        if part in doc:
            items = doc[part].values() if part == "slots" else doc[part]
            parts[part] = {str(key(i)): i for i in items}
    return {k: v for k, v in doc.items() if k not in _KEY}, parts


def join(doc: dict[str, Any], parts: Iterable[str],
         rows: Iterable[tuple[str, str, dict[str, Any]]]) -> None:
    """Put the ``rows`` of ``parts``, in their order, back where swarms.py has them."""
    for part in parts:
        doc[part] = {} if part == "slots" else []
    for part, key, item in rows:
        if part == "slots":
            doc[part][key] = item
        else:
            doc[part].append(item)
    if tuple(parts) == READ:
        doc["trace"] = []
