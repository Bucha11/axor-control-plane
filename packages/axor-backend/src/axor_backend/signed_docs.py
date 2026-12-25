"""Whether a document an operator posted holds: signed, under a chain that
comes down from its org's root (axor_core.kernel.org).

The plane signs nothing and grants nothing: the client's signer and the hosts
verify every document again, under the root their own machine pins. The plane
verifies so that a document nobody signed never takes a real one's place: a
version only moves forward, and an unsigned one with a high ``seq`` would keep
every real version after it out.

The plane pins no root ahead of time: the first document that holds under the
root it carries pins that root for its swarm or program (``trust``), and from
then on nothing under another root is taken. An owner or admin of the
workspace can reset it (routers/swarms_api, routers/programs_api).

``trust`` is ``{pinned, versions, first_seen, crl}``: the root's fingerprint,
the root documents known since (rotations, recoveries, vetoes), when each was
first seen, and the revocation list. It only moves forward.
"""
from __future__ import annotations

import copy
from typing import Any

from axor_core.federation import org as fo
from axor_core.kernel import org as ko

VERSIONS_MAX = 64        # root documents kept per swarm
SIGS_MAX = 16            # signatures read on one document
CHAIN_MAX = 16
_BAD = (TypeError, KeyError, AttributeError, ValueError, OverflowError, RecursionError)

ANOTHER_ROOT = ("it is signed under another org's root than the one this name belongs to: use "
                "that org's keys, or have an owner or admin of the workspace reset it on its page")
NO_ROOT = "it does not bring its org's root to check it by: update axor-wrap and sign it again"


def _is_doc(doc: Any) -> bool:  # noqa: ANN401 - request JSON
    return isinstance(doc, dict) and isinstance(doc.get("body"), dict) and \
        isinstance(doc.get("sigs"), list) and len(doc["sigs"]) <= SIGS_MAX


def _versions(word: Any) -> list[dict]:  # noqa: ANN401
    offered = word.get("root") if isinstance(word, dict) else None
    return [v for v in offered[:VERSIONS_MAX] if _is_doc(v)] if isinstance(offered, list) else []


def _from_threshold(doc: dict, held: list[dict]) -> bool:
    """Whether a root document comes from one already held: a rotation or a
    recovery of it, or a veto its keys signed. Others are not kept, so junk
    never crowds out a real one."""
    b = doc["body"]
    for h in held:
        p = h["body"]
        if p.get("kind") != "org_root" or p.get("org") != b.get("org"):
            continue
        signed = ko.threshold_met(doc, p["keys"], int(p["threshold"]), fo.verify)
        if b.get("kind") == "root_veto":
            if signed:
                return True
        elif b.get("kind") == "org_root" and b.get("parent") == ko.digest(p) and (
                signed or ko.threshold_met(doc, p["recovery"]["keys"],
                                           int(p["recovery"]["threshold"]), fo.verify)):
            return True
    return False


def learn(trust: dict | None, word: Any, now: int) -> dict | None:  # noqa: ANN401
    """``trust`` with what the org's ``word`` (its bundle) adds to it. With
    no trust yet, the root the word itself brings; None when it brings none."""
    offered = _versions(word)
    out = copy.deepcopy(trust)
    if out is None:
        genesis = next((v for v in offered if v["body"].get("kind") == "org_root"
                        and v["body"].get("parent") is None), None)
        if genesis is None:
            return None
        try:
            out = {"pinned": ko.fingerprint(genesis), "versions": [genesis], "first_seen": {},
                   "crl": None}
        except _BAD:
            return None
    known = set()
    for v in out["versions"]:
        known.add(ko.digest(v["body"]))
    grew = True
    while grew:                       # v2 and v3 may come in one word, in any order
        grew = False
        for doc in offered:
            try:
                d = ko.digest(doc["body"])
                if d in known or len(known) >= VERSIONS_MAX or \
                        not _from_threshold(doc, out["versions"]):
                    continue
            except _BAD:
                continue
            out["versions"].append(doc)
            out["first_seen"][d] = now
            known.add(d)
            grew = True
    crl = word.get("crl") if isinstance(word, dict) else None
    root = root_of(out, now)
    if _is_doc(crl) and not isinstance(root, ko.Refusal):
        try:
            if ko.crl_valid(crl, out["crl"], root, (word.get("crl_chain") or [])[:CHAIN_MAX], now,
                            fo.verify):
                out["crl"] = crl
        except _BAD:
            pass
    return out


def root_of(trust: dict, now: int) -> ko.RootState | ko.Refusal:
    try:
        return ko.root_state(trust["versions"], trust["pinned"], now, fo.verify,
                             trust["first_seen"])
    except _BAD:
        return ko.Refusal("its org's root does not hold")


def another_root(trust: dict, word: Any) -> bool:  # noqa: ANN401
    """Whether the word brings an org root, and none is the pinned one."""
    roots = [v for v in _versions(word) if v["body"].get("parent") is None
             and v["body"].get("kind") == "org_root"]
    try:
        return bool(roots) and all(ko.fingerprint(v) != trust["pinned"] for v in roots)
    except _BAD:
        return True


def holds(trust: dict, env: Any, now: int, *, as_signed: bool = False  # noqa: ANN401
          ) -> ko.Authority | str:
    """Who signed ``{doc, chain}`` under ``trust``, or why it does not hold.
    ``as_signed``: one taken before stands though its signer's certificate
    has expired since."""
    try:
        doc, chain = env["doc"], env["chain"]
    except (TypeError, KeyError):
        return "it is not a signed document {doc, chain}"
    if not _is_doc(doc) or not doc["sigs"] or not isinstance(chain, list) or not chain or \
            len(chain) > CHAIN_MAX or not all(_is_doc(c) for c in chain):
        return "it is not signed"
    root = root_of(trust, now)
    if isinstance(root, ko.Refusal):
        return root.reason
    try:
        got = ko.chain_valid(root, chain, doc, now, trust["crl"], fo.verify, as_signed=as_signed)
    except _BAD:
        return "it is not a signed document"
    return got.reason if isinstance(got, ko.Refusal) else got


def within(namespace: Any, owner: str) -> bool:  # noqa: ANN401
    return isinstance(namespace, str) and bool(owner) and (
        namespace == owner or namespace.startswith(owner + "/"))
