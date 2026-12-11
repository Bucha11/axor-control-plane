"""Resume a session from the phone (`resume`, axor-wrap host).

A session that ended, or one in a terminal Axor cannot type into, is
continued in a new pane on the laptop with the agent's own resume. The plane
relays the command for a machine in the clear (a sealed one's is opaque to
it) and refuses it while the session's agent still runs — two agents would
write one history — and on a provider the team's policy turned off, as it
refuses New session there.
"""
from __future__ import annotations

import httpx
import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from test_identity_auth import _bearer, _mint, client, priv  # noqa: F401
from test_machine_jobs import _developer, _machine
from test_remote_sessions import SESSION, _up

pytest.importorskip("jwt")

LIVE = {**SESSION, "status": "done"}
ENDED = {**SESSION, "id": "claude-code:s2", "session_id": "s2", "status": "ended",
         "controllable": False, "terminal": ""}
READ_ONLY_DONE = {**ENDED, "id": "claude-code:s3", "session_id": "s3", "status": "done"}
READ_ONLY_WORKING = {**ENDED, "id": "claude-code:s4", "session_id": "s4", "status": "working"}
ON_DEEPSEEK = {**ENDED, "id": "claude-code:s5", "session_id": "s5", "provider": "DeepSeek",
               "provider_id": "deepseek", "region": "cn"}


async def test_a_resume_reaches_the_laptop_only_for_a_session_no_agent_runs_in(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    me, key = await _developer(client, priv, "ada")
    await _machine(client, key)
    r = await _up(client, key, [{"type": "sessions", "sessions": [
        LIVE, ENDED, READ_ONLY_DONE, READ_ONLY_WORKING]}])
    assert r.status_code == 200, r.text

    async def resume(session: str) -> httpx.Response:
        return await client.post("/v1/remote/hosts/m-laptop/send", headers=me,
                                 json={"type": "resume", "session": session, "extra": "x"})

    ok = await resume("claude-code:s2")
    assert ok.status_code == 202, ok.text
    assert (await resume("claude-code:s3")).status_code == 202
    got = (await client.get("/v1/remote/hosts/m-laptop/inbox?after=0&wait=0",
                            headers=key)).json()["commands"]
    assert [{k: c[k] for k in c if k != "seq"} for c in got] == [
        {"type": "resume", "session": "claude-code:s2"},
        {"type": "resume", "session": "claude-code:s3"}]

    live = await resume("claude-code:s1")
    assert live.status_code == 409 and "still runs in its wezterm pane" in live.json()["detail"]
    working = await resume("claude-code:s4")
    assert working.status_code == 409 and "close it there first" in working.json()["detail"]
    assert (await resume("claude-code:nope")).status_code == 404
    assert (await client.post("/v1/remote/hosts/m-laptop/send", headers=me,
                              json={"type": "resume"})).status_code == 400


async def test_a_resume_on_a_provider_turned_off_is_refused_in_words(
        client: httpx.AsyncClient, priv: Ed25519PrivateKey) -> None:  # noqa: F811
    owner = _bearer(_mint(priv, role="owner"))
    me, key = await _developer(client, priv, "ada")
    await _machine(client, key)
    await _up(client, key, [{"type": "sessions", "sessions": [ENDED, ON_DEEPSEEK]}])

    async def resume(session: str) -> httpx.Response:
        return await client.post("/v1/remote/hosts/m-laptop/send", headers=me,
                                 json={"type": "resume", "session": session})

    assert (await resume("claude-code:s5")).status_code == 202
    r = await client.put("/v1/coding/providers", headers=owner,
                         json={"off": [], "regions_off": ["cn"], "version": 0})
    assert r.status_code == 200, r.text
    refused = await resume("claude-code:s5")
    assert refused.status_code == 409
    assert "DeepSeek is a China (CN) provider" in refused.json()["detail"]
    # a session on Anthropic's own sign-in is not on that provider
    assert (await resume("claude-code:s2")).status_code == 202
