"""The part of a recorded shell line that is worth remembering.

A sidecar calls a line a check when a runner's name is anywhere in it, so
``ps -eo args | grep pytest`` is "tests", and what it ships is the whole line:
a ``cd`` into one laptop's scratch folder, the check, and the ``tail`` and
``grep`` after it. :func:`check_in` finds the runner's own command in it —
"uv run pytest -q" — or says there is none to hand to another agent.
"""
from __future__ import annotations

import re
from typing import NamedTuple

# what the sidecar ships of a command (axor-wrap agents/checks.py): a line this
# long was cut, and its last command may be half of one
SHIPPED = 200

_TOKEN = re.compile(
    r"(?P<redirect>(?:\d*>>?|&>>?|\d*<(?!<))[ \t]*&?[ \t]*[^\s;|&()<>]+)"
    r"|(?P<end>&&|\|\||[;|&\n()])"
    r"""|(?P<word>(?:\\.|'[^']*'|"(?:\\.|[^"\\])*"|[^\s;|&()<>'"\\])+)"""
    r"|(?P<space>[ \t\r]+|\\\n)", re.S)

_ENV = re.compile(r"[A-Za-z_]\w*=")
# what runs a runner: "uv run --all-extras --with ruff", "npx", "python -m"
# (an option's value never starts with "-", so each line reads one way only)
_JS = r"(?:pnpm|npm|yarn|bun) (?:(?:--dir|--filter|--prefix|-C|-F) [^-\s]\S* |-\S+ )*"
_VIA = (r"(?:(?:uv|poetry|pipenv|pdm|hatch|rye) run "
        r"(?:--(?:with|extra|group|package|python) [^-\s]\S* |-\S+ )*"
        rf"|npx (?:-\S+ )*|bunx |{_JS}(?:exec |dlx |x )(?:-- )?|bundle exec )?"
        r"(?:(?:\S*/)?python\d?(?:\.\d+)? (?:-[A-Z]\S* )*-m )?(?:\S*/)?")
_SCRIPT = rf"{_JS}(?:run )?"
_ANY = r"(?:make|just|task) [\w:-]+|\S*/?(?:gradlew?|mvn)"
_RUNNERS = {
    "tests": re.compile(
        rf"(?:{_VIA}(?:pytest|py\.test|unittest|tox|nox|jest|vitest|mocha|rspec|phpunit)"
        rf"|{_SCRIPT}test[\w:-]*|(?:go|cargo|dotnet|deno|swift) (?:test|nextest)|{_ANY})(?= |$)"),
    "typecheck": re.compile(
        rf"(?:{_VIA}(?:mypy|pyright|tsc|vue-tsc|flow)"
        rf"|{_SCRIPT}(?:typecheck|tsc)[\w:-]*|{_ANY})(?= |$)"),
    "lint": re.compile(
        rf"(?:{_VIA}(?:ruff|flake8|pylint|eslint|biome|golangci-lint|rubocop)"
        rf"|{_SCRIPT}lint[\w:-]*|cargo clippy|{_ANY})(?= |$)"),
    "build": re.compile(
        rf"(?:{_VIA}(?:vite|next) build|{_SCRIPT}build[\w:-]*|(?:cargo|go|docker) build|make"
        rf"|{_ANY})(?= |$)"),
}
# one test, one file, or what failed last time: how this session looked at one
# thing, not how the repository is checked
_NARROW = re.compile(
    r"::| -(?:k|t)[ =]| --(?:lf|ff|last-failed|failed-first|testNamePattern|grep|version|help)\b"
    r"|\.(?:pyi?|[cm]?[jt]sx?|go|rs|rb|java|kt|php|cs|swift|vue|svelte)(?::\d+)?['\"]?(?= |$)")
# a path of one machine, or a value only that shell had
_LOCAL = re.compile(r"(?:^|[ =:'\"])(?:/(?!dev/null)|~|\.\.(?:/| |$)|[A-Za-z]:\\)|[$`*]")


class Found(NamedTuple):
    command: str      # the runner's own command, as another agent would type it
    passed_if: bool   # the line passing means it passed: nothing after it hides how it ended
    alone: bool       # the line failing means it failed: nothing else ran


def _commands(line: str) -> list[tuple[list[str], str]]:
    """The line's commands, each as its words and what ends it — up to the
    first thing that is not a plain command: a heredoc, a subshell, a quote
    left open where the line was cut."""
    out: list[tuple[list[str], str]] = []
    words: list[str] = []
    at = 0
    while at < len(line):
        m = _TOKEN.match(line, at)
        if m is None or m["end"] in ("(", ")"):
            return out
        at = m.end()
        if m["word"]:
            words.append(m["word"])
        elif m["end"]:
            if words:
                out.append((words, m["end"]))
            words = []
    if words and len(line) < SHIPPED - 1:     # (a cut line may have lost a space)
        out.append((words, ""))
    return out


def check_in(line: str, kind: str) -> Found | None:
    """The command in ``line`` that ran the check, or None: nothing in it runs
    one, or it is about one file, one test or one machine."""
    runner = _RUNNERS.get(kind)
    commands = _commands(line.strip())
    if runner is None or not commands:
        return None
    folders: list[str] = []
    found: Found | None = None
    for words, end in commands:
        if words[0] == "cd":
            folders.append(" ".join(words))
            continue
        if words[0] == "timeout" and len(words) > 2:
            words = words[2:]
        bare = list(words)
        while bare and _ENV.match(bare[0]):
            bare.pop(0)
        if not runner.match(" ".join(bare)):
            continue
        command = " && ".join([*folders, " ".join(words)])
        if _NARROW.search(command) or _LOCAL.search(command):
            continue
        # "&&" goes on only if it passed
        found = Found(command, end in ("", "&&"),
                      end == "" and len(commands) == len(folders) + 1)
    return found
