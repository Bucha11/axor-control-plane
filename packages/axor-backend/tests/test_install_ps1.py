"""site/install.ps1 — the setup block's line on Windows, pasted into PowerShell.

It runs as a script block in the window it was pasted into, so it must never
`exit` (that closes the window), and the key it is given goes to `axor-wrap
connect` and nowhere else. Run by hand against fakes in Windows PowerShell 5.1;
here, what can be read off the script."""
from __future__ import annotations

import re
from pathlib import Path

SCRIPT = (Path(__file__).resolve().parents[3] / "site" / "install.ps1").read_text(encoding="utf-8")
CODE = [line for line in SCRIPT.splitlines() if not line.lstrip().startswith("#")]


def test_it_installs_uv_when_missing_then_axor_wrap_then_connects() -> None:
    text = "\n".join(CODE)
    uv, wrap, connect = (text.index(s) for s in (
        "irm https://astral.sh/uv/install.ps1 | iex",
        "uv tool install --upgrade 'axor-wrap[plane]'",
        "axor-wrap connect $Url --key $Key"))
    assert uv < wrap < connect
    assert "& axor-wrap connect $Url\n" in text            # an open plane: no key


def test_it_never_exits_the_window_it_was_pasted_into() -> None:
    assert not [line for line in CODE if re.search(r"\bexit\b", line, re.I)]


def test_the_key_goes_to_connect_and_is_never_printed() -> None:
    uses = [line.strip() for line in CODE if "$Key" in line]
    assert uses == ["param([string]$Url, [string]$Key)", "if ($Key) {",
                    "& axor-wrap connect $Url --key $Key"]
