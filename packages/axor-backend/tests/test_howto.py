"""What of a recorded shell line is a how-to (howto.py)."""
from __future__ import annotations

import pytest
from axor_backend.howto import SHIPPED, check_in


@pytest.mark.parametrize("line,kind,command", [
    ("uv run pytest -q", "tests", "uv run pytest -q"),
    ("uv run --all-extras --with pytest pytest -q", "tests",
     "uv run --all-extras --with pytest pytest -q"),
    (".venv/bin/python -m pytest -q tests 2>&1 | tail -4", "tests",
     ".venv/bin/python -m pytest -q tests"),
    ("timeout 600 uv run pytest -q > out.txt; tail out.txt", "tests", "uv run pytest -q"),
    ("cd frontend && npx tsc -b && pnpm build", "typecheck", "cd frontend && npx tsc -b"),
    ("CI=1 pnpm --dir frontend test", "tests", "CI=1 pnpm --dir frontend test"),
    ('pytest -q -m "not e2e and not postgres"', "tests", 'pytest -q -m "not e2e and not postgres"'),
    ("git status\nuv run ruff check .\ngit diff", "lint", "uv run ruff check ."),
    ("npm run test:unit", "tests", "npm run test:unit"),
    ("go test ./...", "tests", "go test ./..."),
    ("./gradlew test", "tests", "./gradlew test"),
    ("cargo clippy -- -D warnings", "lint", "cargo clippy -- -D warnings"),
    ("make typecheck", "typecheck", "make typecheck"),
    ("make", "build", "make"),
])
def test_the_checks_own_command(line: str, kind: str, command: str) -> None:
    found = check_in(line, kind)
    assert found is not None and found.command == command
    # and it is its own how-to: learned once, it is never dropped as a line
    again = check_in(command, kind)
    assert again is not None and again.command == command


@pytest.mark.parametrize("line,kind", [
    ('ps -eo args | grep -E "pytest|axor"', "tests"),             # names it
    ("uv pip install pytest", "tests"),
    ('git commit -m "run pytest -q"', "tests"),
    ("python3 - <<'E'\nimport pytest\npytest -q\nE", "tests"),       # a script's text
    ("uv run pytest -q tests/test_a.py", "tests"),                # one file
    ("pytest tests/test_a.py::test_b", "tests"),
    ("pytest -q -k login", "tests"),
    ("pytest --lf", "tests"),
    ("npx eslint src/App.tsx", "lint"),
    ("pytest --version", "tests"),
    ("cd /home/ada/api && pytest -q", "tests"),                   # one machine
    ("cd ..; npx tsc -b", "typecheck"),
    ("/home/ada/.venv/bin/pytest -q", "tests"),
    ("pytest -q $ARGS", "tests"),
    ("", "tests"), ("pytest -q", "other"),
])
def test_nothing_to_hand_on(line: str, kind: str) -> None:
    assert check_in(line, kind) is None


def test_a_line_made_to_be_slow_is_not() -> None:
    import time

    start = time.perf_counter()
    for head, step in (("uv run ", "--with -x "), ("pnpm ", "-C -x "), ("", "a/")):
        check_in(head + step * ((SHIPPED - 10) // len(step)), "tests")
    assert time.perf_counter() - start < 1


def test_a_command_cut_short_is_not_one() -> None:
    line = ("git status; " * 20 + "pytest -q tests")[:SHIPPED]
    assert check_in(line, "tests") is None
    cut = ("echo " + "a" * 170 + "; uv run pytest -q packages/x")[:SHIPPED]
    assert len(cut) == SHIPPED and check_in(cut, "tests") is None
