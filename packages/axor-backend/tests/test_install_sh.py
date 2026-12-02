"""site/install.sh — the one line the console's setup block runs on a laptop.

Run with fake ``uv`` / ``axor-wrap`` / ``curl`` / ``uname`` on a PATH of their
own and a throwaway HOME: what it calls, in order, and that the key it is
given is never printed.
"""
from __future__ import annotations

import os
import shutil
import stat
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[3] / "site" / "install.sh"
KEY = "ak_12345678.secretsecretsecret"


def _tool(bin_dir: Path, name: str, body: str) -> None:
    p = bin_dir / name
    p.write_text(f"#!/bin/sh\n{body}\n")
    p.chmod(p.stat().st_mode | stat.S_IXUSR)


@pytest.fixture
def box(tmp_path: Path) -> dict:
    home, fake, tools = tmp_path / "home", tmp_path / "bin", tmp_path / "tools"
    for d in (home, fake, tools):
        d.mkdir()
    log = tmp_path / "argv.log"
    _tool(fake, "uname", 'echo "${FAKE_UNAME:-Linux}"')
    for name in ("sh", "mkdir", "cp"):   # what uv's installer (here: a fake) runs with
        (fake / name).symlink_to(shutil.which(name))
    # curl: logs its argv and prints uv's "installer", which puts uv in ~/.local/bin
    installer = f'mkdir -p \\"\\$HOME/.local/bin\\"; cp {tools}/uv \\"\\$HOME/.local/bin/uv\\"'
    _tool(fake, "curl", f'echo "curl $*" >> {log}; printf "{installer}\\n"')
    # uv: logs its argv; `tool dir --bin` is where axor-wrap lands
    _tool(tools, "uv", f'echo "uv $*" >> {log}; '
                       f'[ "$*" = "tool dir --bin" ] && echo {tools}; exit 0')
    _tool(tools, "axor-wrap", f'echo "axor-wrap $*" >> {log}')
    return {"home": home, "fake": fake, "tools": tools, "log": log}


def _run(box: dict, *args: str, uv: bool = True, curl: bool = True,
         **env: str) -> tuple[subprocess.CompletedProcess[str], list[str]]:
    path = [str(box["fake"])] + ([str(box["tools"])] if uv else [])
    if not curl:
        (box["fake"] / "curl").unlink()
    env = {"HOME": str(box["home"]), "PATH": os.pathsep.join(path), **env}
    proc = subprocess.run(["/bin/sh", str(SCRIPT), *args], capture_output=True, text=True,
                          timeout=30, env=env)
    calls = box["log"].read_text().splitlines() if box["log"].exists() else []
    return proc, calls


def test_installs_axor_wrap_and_connects_with_one_key(box: dict) -> None:
    proc, calls = _run(box, "https://plane.example", KEY)
    assert proc.returncode == 0, proc.stderr
    assert calls == ["uv tool install --upgrade axor-wrap[plane]", "uv tool dir --bin",
                     f"axor-wrap connect https://plane.example --key {KEY}"]
    assert KEY not in proc.stdout + proc.stderr


def test_an_open_plane_needs_no_key(box: dict) -> None:
    proc, calls = _run(box, "https://plane.example")
    assert proc.returncode == 0, proc.stderr
    assert calls[-1] == "axor-wrap connect https://plane.example"


def test_uv_is_installed_when_missing(box: dict) -> None:
    proc, calls = _run(box, "https://plane.example", KEY, uv=False)
    assert proc.returncode == 0, proc.stderr
    assert calls[0] == "curl -LsSf https://astral.sh/uv/install.sh"
    assert calls[1:] == ["uv tool install --upgrade axor-wrap[plane]", "uv tool dir --bin",
                         f"axor-wrap connect https://plane.example --key {KEY}"]


@pytest.mark.parametrize(("args", "env", "curl", "said"), [
    ((), {}, True, "usage: curl -LsSf https://useaxor.net/install.sh | sh -s -- <plane-url> <key>"),
    (("https://p", KEY), {"FAKE_UNAME": "MINGW64_NT-10.0"}, True, "run this in Ubuntu (WSL)"),
    (("https://p", KEY), {"FAKE_UNAME": "FreeBSD"}, True, "FreeBSD is not supported"),
    (("https://p", KEY), {}, False, "curl is needed"),
])
def test_what_it_cannot_do_is_one_line(box: dict, args: tuple, env: dict, curl: bool,
                                       said: str) -> None:
    proc, calls = _run(box, *args, uv=False, curl=curl, **env)
    assert proc.returncode == 1 and calls == []
    lines = proc.stderr.strip().splitlines()
    assert len(lines) == 1 and said in lines[0] and KEY not in lines[0]
