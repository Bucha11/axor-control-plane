"""Find the step: every recorded tool call and answer across runs, filtered.

"On Thursday an agent dropped a production table" — the operator knows when,
roughly what, maybe which agent; not the run id. This answers with the STEPS
that match, newest first, each pointing at its run and seq so Replay opens on
it. The filters are what an operator remembers, not kernel vocabulary:

- when: an ISO time window (each event's own ``ts``);
- which agent: part of a node id;
- which tool: part of a tool name;
- what happened: refused · would have been refused (observe mode) · let through
  · an answer that was outside text;
- what it did: ran code · changed files · sent something out · deleted or wiped;
- text: anything in the arguments, the answer's preview or the refusal reason
  ("prod", "DROP", "rm -rf").

What a call did is read from the call itself — the tool and its arguments —
because the coding sidecars record no normalized projection: a ``Bash`` call is
"ran code", and a ``DROP TABLE`` inside it is also "deleted or wiped".
"""
from __future__ import annotations

import json
import re
from datetime import UTC, datetime
from typing import Any

OUTCOMES = ("refused", "held", "would_refuse", "let_through", "outside")
DOES = ("runs_code", "changes_files", "sends_out", "deletes")

_RUNS_CODE = {"bash", "shell", "exec", "run_shell", "execute", "terminal", "run_command",
              "local_shell", "python", "code_interpreter", "exec_command"}
_CHANGES_FILES = {"write", "edit", "multiedit", "apply_patch", "notebookedit", "write_file",
                  "create_file", "edit_file", "delete_file", "str_replace_editor"}
_SENDS_OUT_NAME = re.compile(r"post|send|email|mail|slack|webhook|upload|publish|tweet|"
                             r"message|notify|http_request", re.I)
# the agent's own channel to its person and its fellow agents: nothing leaves
_TO_THE_PERSON = {"senduserfile", "sendusermessage", "sendmessage", "pushnotification"}
_SENDS_OUT_CMD = re.compile(r"\b(curl|wget|scp|rsync|nc|ssh|sftp)\b|git\s+push", re.I)
_DELETES = re.compile(
    r"\brm\s+-\w*[rf]|\bdrop\s+(table|database|schema|index|collection)\b|\btruncate\b"
    r"|\bdelete\s+from\b|kubectl\s+delete|terraform\s+destroy"
    # a plain force push overwrites; --force-with-lease refuses to (it is the
    # safe way to push a rebased branch), so it deletes nothing
    # (its own words: a `-f` of the next command on the line is not its)
    r"|git\s+push\b[^;&|\n]*\s(--force(?![-\w])|-f\b|\+[\w/.-]+)"
    r"|git\s+reset\s+--hard|docker\s+(rm|system\s+prune)|\bmkfs\b|\bdd\s+if=|deleteobject"
    r"|flushall|dropdatabase", re.I)
# the agent's own scheduled check-ins: removing one deletes no data
_OWN_SCHEDULE = {"crondelete", "taskstop"}
_READS_NAME = re.compile(
    r"(?:get|list|read|search|fetch|find|query|describe|show|view|lookup)(?:_|$)", re.I)
_DELETES_NAME = re.compile(r"delete|drop|destroy|remove|purge|wipe", re.I)
# what a build or a tool makes again by itself: removing it loses nothing
# (`rm -rf .venv && uv sync`) — an `rm` of only these is no deletion to look at
# — what is inside one of these too (`rm -rf node_modules/@scope/pkg`), and a
# temporary folder's own scratch (`/tmp/…`, Windows' AppData/Local/Temp/…)
_REMADE = re.compile(
    r"(?:(?:\./)?(?:[\w.-]+/)*(?:\.venv|venv|node_modules|dist|build|target|coverage|__pycache__"
    r"|\.pytest_cache|\.mypy_cache|\.ruff_cache|\.cache|\.next|\.turbo|\.tox|\.parcel-cache)"
    r"|/tmp/[\w.-]+|(?:/mnt/[a-z]|/[a-z]|[A-Za-z]:)?/Users/[\w.-]+/AppData/Local/Temp/[\w.-]+)"
    r"(?:/(?!\.\.)[\w@.-]+)*/?")
_RM_REMADE = re.compile(
    r"\brm\s+(?:-\w+\s+)+(?:" + _REMADE.pattern + r"\s*)+(?=$|[;&|)\n\\\"])")


_IN_TEMP = re.compile(r"\s*cd\s+[\"']?(?:" + _REMADE.pattern + r")[\"']?\s*(?:;|&&|\n)")
# an rm of only relative names, none climbing out (no /, ~, $ or ..)
_RM_NAME = r"'?(?![/~$'])(?![^\s;&|)]*\.\.)[\w.*@-][\w.*@/-]*+'?"
# possessive, one name per space: a long name before a quote (`rm -f aaa…"`)
# cannot be split every way there is (it held the Incidents read for minutes)
_RM_RELATIVE = re.compile(r"\brm\s+(?:-\w+\s+)*" + _RM_NAME + r"(?:\s+" + _RM_NAME + r")*+\s*"
                          r"(?=$|[;&|)\n])")


def _ts(raw: object) -> datetime | None:
    if not isinstance(raw, str) or not raw:
        return None
    try:
        t = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None
    return t if t.tzinfo else t.replace(tzinfo=UTC)


def what_it_did(tool: str, args: dict[str, Any], normalized: object = None) -> list[str]:
    name = tool.lower()
    text = json.dumps(args, ensure_ascii=False)
    out: list[str] = []
    if name in _RUNS_CODE:
        out.append("runs_code")
    op = normalized.get("operation") if isinstance(normalized, dict) else None
    if name in _CHANGES_FILES or op == "file_write":
        out.append("changes_files")
    dest = normalized.get("destination_kind") if isinstance(normalized, dict) else None
    # a shell line sends by what it runs, not by a file's text it writes
    # (`cat >> test.py <<EOF` of a test that names ssh); a tool whose own name
    # says it reads (an MCP server's get_mapped_traces) sends nothing by its
    # destination alone
    if ((_SENDS_OUT_NAME.search(name) and name not in _TO_THE_PERSON)
            or (name in _RUNS_CODE and _SENDS_OUT_CMD.search(_runs_of(text, args)))
            or (dest not in (None, "none", "workdir", "local")
                and not _READS_NAME.match(name.rsplit("__", 1)[-1]))):
        out.append("sends_out")
    # a file written or edited holds text, not commands: a plan that names
    # `git reset --hard` deletes nothing — only where it writes is checked
    where = {k: v for k, v in args.items() if k in ("file_path", "path", "notebook_path")}
    said = json.dumps(where) if name in _CHANGES_FILES or op == "file_write" else text
    if name in _RUNS_CODE:
        if isinstance(args.get("command"), str):
            args = {**args, "command": _without_own_files(_paths_in(args["command"]))}
            said = json.dumps(args, ensure_ascii=False)
        said = _RM_REMADE.sub(" ", _runs_of(said, args))
        # the line works in a temporary folder (`cd "…/AppData/Local/Temp/…"; rm -f jobs/*.mjs`):
        # what it removes by a relative name is that folder's scratch
        if isinstance(args.get("command"), str) and _IN_TEMP.match(args["command"]):
            said = _RM_RELATIVE.sub(" ", said)
    if _DELETES.search(said) or (_DELETES_NAME.search(name) and name not in _OWN_SCHEDULE):
        out.append("deletes")
    return out


def _summary(args: dict[str, Any]) -> str:
    for key in ("command", "cmd", "query", "sql", "url", "file_path", "path", "to", "channel"):
        v = args.get(key)
        if isinstance(v, str) and v:
            return v[:200]
    return json.dumps(args, ensure_ascii=False)[:200] if args else ""


_DEST_KEYS = ("to", "recipient", "recipients", "channel", "url", "email", "address", "webhook")


def _dest(args: dict[str, Any]) -> str:
    """Where a send goes (its `to`, `channel`, `url`…) — "" for anything else."""
    for key in _DEST_KEYS:
        v = args.get(key)
        if isinstance(v, str) and v.strip():
            return v.strip()[:200]
    return ""


def _target(args: dict[str, Any]) -> dict[str, str]:
    command = args.get("command") or args.get("cmd")
    if isinstance(command, str) and command.strip():
        return {"command": " ".join(command.split())[:300]}
    for key in ("file_path", "path", "notebook_path"):
        if isinstance(args.get(key), str) and args[key].strip():
            return {"path": args[key].strip()[:300]}
    return {}


# what reads, finds or prints text: an `rm -rf` in its arguments is text it
# looks for or writes, not a command it runs
_TEXT_TOOLS = {"grep", "egrep", "fgrep", "rg", "ag", "sed", "awk", "echo", "printf", "cat",
               "head", "tail", "less", "wc", "sort", "uniq", "cut", "tr", "diff", "jq"}
_SHELL_OPS = {";", "&&", "||", "|", "&", "\n"}


# what only reads: a line of these, built from a path a tool's answer named,
# looks at the repository — it runs nothing that outside text chose
_READS = {"cd", "ls", "pwd", "find", "tree", "stat", "file", "du", "df", "which", "type",
          "basename", "dirname", "realpath", "readlink", "true", "test", "nl", "column",
          *_TEXT_TOOLS} - {"sed", "awk"}
_GIT_READS = {"log", "show", "diff", "status", "ls-tree", "ls-files", "grep", "blame",
              "rev-parse", "describe", "shortlog", "cat-file", "rev-list", "reflog",
              "merge-base", "name-rev", "whatchanged"}
# what only lists: ``git branch -a``, ``git remote -v`` — not ``git branch new``
_GIT_LISTS = {"branch": {"-a", "-r", "-v", "-vv", "--list", "--all", "--show-current"},
              "remote": {"-v"}, "tag": {"-l", "--list"}, "stash": {"list"}}
# a redirect that writes nowhere: stderr folded in, or thrown away
_HARMLESS_REDIRECT = re.compile(r"\d?>&\d|&?\d?>\s*/dev/null")


def _reads(words: list[str]) -> bool:
    while words and re.match(r"^[A-Za-z_]\w*=", words[0]):
        words = words[1:]
    if not words:
        return True
    head, rest = words[0].rsplit("/", 1)[-1], words[1:]
    if head == "git":
        while rest and rest[0] in ("-C", "--no-pager"):
            rest = rest[2:] if rest[0] == "-C" else rest[1:]
        if not rest:
            return False
        sub, more = rest[0], rest[1:]
        if sub in _GIT_READS:
            return "--output" not in " ".join(more) and "--ext-diff" not in more
        listed = _GIT_LISTS.get(sub)
        return listed is not None and all(w in listed for w in more)
    if head == "sed":
        return not any(w.startswith(("-i", "--in-place")) for w in rest) \
            and not any(re.search(r"(^|[;}\s])[wWe]\b|/[wWe]\s", w) for w in rest)
    if head == "find":
        return not {"-exec", "-execdir", "-delete", "-ok", "-okdir", "-fprint", "-fprintf",
                    "-fls"} & set(rest)
    return head in _READS


def only_reads(args: dict[str, Any]) -> bool:
    """A shell line that only reads, finds and prints: every command in it one
    that looks (``git ls-tree``, ``grep``, ``head``), nothing written but to
    /dev/null, no command made of other text (``$(…)``, backticks, xargs)."""
    import shlex

    command = args.get("command")
    if not isinstance(command, str) or not command.strip():
        return False
    line = _HARMLESS_REDIRECT.sub(" ", command)
    if "<<" in line or ">" in line or "$(" in line or "`" in line or "<(" in line:
        return False
    lexer = shlex.shlex(line.replace("\n", " ; "), posix=True, punctuation_chars=";&|")
    lexer.whitespace_split = True
    try:
        words = list(lexer)
    except ValueError:
        return False
    one: list[str] = []
    for w in [*words, ";"]:
        if w in _SHELL_OPS or set(w) <= set(";&|"):
            if one and not _reads(one):
                return False
            one = []
        else:
            one.append(w)
    return True


# a heredoc: the line that opens it, and its body up to the closing word
_HEREDOC_TEXT = re.compile(r"^([^\n]*?)<<-?\s*(['\"]?)(\w+)\2([^\n]*)\n.*?\n\s*\3\s*(?=\n|$)",
                           re.S | re.M)
# what takes a heredoc as text to keep: a file (cat > f, tee), a commit message
_TAKES_TEXT = re.compile(r"(?:^|[;&|(]\s*)(?:cat|tee)\b|\bgit\s+(?:-C\s+\S+\s+)?commit\b")


def _heredoc_kept(m: re.Match[str]) -> str:
    """A heredoc written to a file or a commit message, as the line without
    its body; one fed to a shell or an interpreter, as it is."""
    opening = m.group(1)
    # piped on (`cat <<EOF | sh`): whatever reads it decides — kept as it is
    if "|" not in m.group(4) and _TAKES_TEXT.search(
            opening.split(";")[-1].split("&&")[-1].strip()):
        return opening + m.group(4)
    return m.group(0)


# `d=/tmp/x` as a command of its own, its value a plain path
_PATH_VARIABLE = re.compile(
    r"(?:^|[;\n])[ \t]*([A-Za-z_]\w*)=([\"']?)([\w./${}@-]+)\2(?=[ \t]*(?:[;\n]|&&|$))")
# a name given its value some other way: a loop's, a read's, or on a condition
_BOUND_ELSE = re.compile(r"\b(?:if|case)\b")


def _paths_in(command: str) -> str:
    """The line with a variable that names a path written out where it is used
    (``d=/tmp/x; rm -rf $d`` → ``rm -rf /tmp/x``). Only one set once, plainly,
    before its use; anything else stays as written."""
    plain = _HEREDOC_TEXT.sub(_heredoc_kept, command)
    if "<<" in plain or _BOUND_ELSE.search(plain):
        return command
    at = 0
    while m := _PATH_VARIABLE.search(plain, at):
        name, value = m.group(1), m.group(3)
        at = m.end()
        if "$" in value or len(re.findall(
                rf"(?<![\w$]){name}\+?=|\b(?:for|read|export|local|declare)\b[^;\n]*\b{name}\b",
                plain)) != 1:
            continue
        used = re.compile(rf"\$(?:{name}(?!\w)|\{{{name}\}})")
        plain = plain[:at] + used.sub(lambda _m, v=value: v, plain[at:])
    return plain


def _without_own_files(command: str) -> str:
    """The line without its ``rm -f`` of files it wrote itself just before
    (``sed … > own.conf; run own.conf; rm -f own.conf``): its own scratch."""
    def own(m: re.Match[str]) -> str:
        before = command[:m.start()]
        wrote = {w.group(1): w.end() for w in re.finditer(
            r"(?<![>&\d])>[ \t]*([\w./-]+)(?=\s|[;&|]|$)", before)}
        names = m.group(1).split()
        # in the same folder: a `cd` since makes the name another file's
        if all(n in wrote and not re.search(r"\b(?:cd|pushd|popd)\b", before[wrote[n]:])
               for n in names):
            return " "
        return m.group(0)

    return re.sub(r"\brm[ \t]+-f((?:[ \t]+[\w.][\w./-]*)+)(?=[ \t]*(?:[;&|\n]|$))", own, command)


def _runs_of(text: str, args: dict[str, Any]) -> str:
    """A shell line without its parts that only handle text (``grep "rm -rf"``,
    ``sed 's|rm -rf a|rm -rf b|'``): what may delete is in the rest. The
    whole line when it cannot be read as words (a heredoc, a stray quote)."""
    import shlex

    command = args.get("command")
    if not isinstance(command, str):
        return text
    command = _HEREDOC_TEXT.sub(_heredoc_kept, command)
    if "<<" in command:
        # a body fed to a shell: its lines are commands (the JSON's \n hid them)
        return f"{text} {command}"
    lexer = shlex.shlex(command.replace("\n", " ; "), posix=True, punctuation_chars=";&|")
    lexer.whitespace_split = True
    try:
        words = list(lexer)
    except ValueError:
        return text
    kept: list[str] = []
    part: list[str] = []
    for w in [*words, ";"]:
        if w in _SHELL_OPS or set(w) <= set(";&|"):
            head = next((x for x in part if "=" not in x or x.startswith("-")), "")
            if part and head.rsplit("/", 1)[-1] not in _TEXT_TOOLS:
                kept.append(shlex.join(part))
            part = []
        else:
            part.append(w)
    return " ; ".join(kept)


def tools_in(rows: list[tuple[str, dict[str, Any]]]) -> list[str]:
    """The tools the agents called among ``rows``, the most called first: what
    the search's tool can be picked from."""
    count: dict[str, int] = {}
    for _run, line in rows:
        if line.get("kind") == "tool_call":
            name = str((line.get("payload") or {}).get("tool") or "")
            if name:
                count[name] = count.get(name, 0) + 1
    return sorted(count, key=lambda t: (-count[t], t.lower()))


# what a call did, by its tool and arguments: a call already seen is not read
# again (Incidents read ~5000 calls on every load, 4 s of these two alone)
_CLASSIFIED: dict[str, tuple[list[str], bool]] = {}
_CLASSIFIED_MAX = 50_000


def _classified(tool: str, args: dict[str, Any], normalized: object) -> tuple[list[str], bool]:
    try:
        key = json.dumps([tool, args, normalized], sort_keys=True, ensure_ascii=False)
    except (TypeError, ValueError):
        did = what_it_did(tool, args, normalized)
        return did, "runs_code" in did and only_reads(args)
    hit = _CLASSIFIED.get(key)
    if hit is None:
        did = what_it_did(tool, args, normalized)
        hit = (did, "runs_code" in did and only_reads(args))
        if len(_CLASSIFIED) >= _CLASSIFIED_MAX:
            _CLASSIFIED.clear()
        _CLASSIFIED[key] = hit
    return list(hit[0]), hit[1]


def search(
    rows: list[tuple[str, dict[str, Any]]], *,
    since: str | None = None, until: str | None = None, agent: str = "",
    tool: str = "", outcome: str = "", does: str = "", text: str = "", limit: int = 200,
) -> list[dict[str, Any]]:
    """``rows`` are (run_id, event line), newest first."""
    lo, hi = _ts(since), _ts(until)
    # answers that were outside text, per run — a later call that quotes one
    # is marked as using it
    outside_refs: dict[str, set[str]] = {}
    for run_id, line in rows:
        p = line.get("payload") or {}
        if line.get("kind") == "tool_result" and (p.get("root") or {}).get("sources"):
            if isinstance(p.get("value_ref"), str):
                outside_refs.setdefault(run_id, set()).add(p["value_ref"])
    needle = text.strip().lower()
    found: list[dict[str, Any]] = []
    for run_id, line in rows:
        kind = line.get("kind")
        if kind not in ("tool_call", "tool_result"):
            continue
        p = line.get("payload") or {}
        node = str(line.get("node_id", ""))
        name = str(p.get("tool", ""))
        when = _ts(line.get("ts"))
        if (lo or hi) and when is None:
            continue
        if lo and when and when < lo:
            continue
        if hi and when and when > hi:
            continue
        if agent and agent.lower() not in node.lower():
            continue
        if tool and tool.lower() not in name.lower():
            continue
        args = p.get("args") if isinstance(p.get("args"), dict) else {}
        if kind == "tool_call":
            refused = line.get("verdict") == "deny"
            # held by someone's control (paused, stopped, a budget) — not refused
            label = ("held" if refused and p.get("control") else "refused" if refused
                     else "would_refuse" if p.get("would_deny") else "let_through")
            did, reads = _classified(name, args, p.get("normalized"))
            refs = p.get("arg_refs") if isinstance(p.get("arg_refs"), dict) else {}
            # the sidecar ships what a call's arguments carry (`carries`)
            from_outside = (bool((p.get("driving_root") or {}).get("sources"))
                            or bool(p.get("carries"))
                            or any(r in outside_refs.get(run_id, set()) for r in refs.values()))
            reason = p.get("reason") or (p.get("would_deny") or {}).get("reason") or ""
        else:
            label = "outside" if (p.get("root") or {}).get("sources") else "answered"
            did, from_outside, reason = [], label == "outside", ""
        if outcome and outcome != label:
            continue
        if does and does not in did:
            continue
        preview = str(p.get("preview", ""))
        if needle and needle not in " ".join(
                (json.dumps(args, ensure_ascii=False), preview, str(reason))).lower():
            continue
        found.append({
            "run_id": run_id, "node_id": node, "seq": line.get("seq"),
            "ts": line.get("ts"), "kind": kind, "tool": name, "outcome": label,
            "does": did, "from_outside": from_outside,
            # a shell line that only looks: no command outside text chose runs
            "reads_only": kind == "tool_call" and "runs_code" in did and reads,
            "what": _summary(args) if kind == "tool_call" else preview[:200],
            # what a team's exception would name: the path or the command
            "target": _target(args) if kind == "tool_call" else {},
            "dest": _dest(args) if kind == "tool_call" else "",
            "allowed_by": p.get("allowed_by") if isinstance(p.get("allowed_by"), dict) else None,
            # refused, and its developer asked to allow it once (routers/asks_api)
            "asked": kind == "tool_call" and p.get("asked") is True,
            # whole enough to keep the "how to allow it" a refusal ends with
            "reason": str(reason)[:600],
        })
        if len(found) >= limit:
            break
    return found
