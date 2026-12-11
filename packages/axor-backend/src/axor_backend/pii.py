"""Personal data and credentials taken out of what production hands over.

A handoff (handoffs.py) carries a production agent's trace to the team's coding
agents — and through them to a model vendor. What a customer typed (an email,
a phone number, a card) and what the service holds (a token, a key) must not
go with it. The production agent's axor-wrap takes them out before anything
leaves production (axor_wrap/pii.py, kept in step with this file); the plane
takes them out again on arrival, for an older axor-wrap or a handoff a person
starts from a stored run.

Each value is replaced by its kind and a short hash — ``[email#3f2a1c]`` — so
the same customer reads as the same token across the trace (a coding agent
can still see that two calls had one input) without the value. Best-effort
patterns, not a proof: the bundle stays production data, untrusted and held,
whatever this finds.

Besides the patterns, a value under a field named for personal data
(``first_name``, ``address``, ``passport``, ``dob`` — ``DEFAULT_FIELDS``) goes
whole, as do the team's own field names; a plain ``name`` / ``customer`` /
``username`` goes when its value reads as a person's name ("Ann Smith",
"Иван Петров"), so a tool's name stays.
"""
from __future__ import annotations

import hashlib
import re
from collections import Counter
from typing import Any

# kind -> pattern; order matters: a token is taken before its digits read as
# a phone number
_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("private_key", re.compile(
        r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----", re.S)),
    ("jwt", re.compile(r"\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}")),
    ("bearer", re.compile(r"(?i)\bbearer\s+[\w.~+/=-]{16,}")),
    ("api_key", re.compile(
        r"\b(?:sk|pk|rk)[-_](?:live|test|ant|proj)?[-_]?[A-Za-z0-9_-]{16,}"
        r"|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}"
        r"|\bxox[abposr]-[A-Za-z0-9-]{10,}|\bAKIA[0-9A-Z]{16}\b|\bAIza[0-9A-Za-z_-]{35}")),
    ("secret", re.compile(
        r"(?i)(?<=[\"'\s{,])(?:password|passwd|secret|api[_-]?key|access[_-]?token|token)"
        r"[\"']?\s*[:=]\s*[\"']?(?!\[)[^\s\"',}]{6,}")),
    ("email", re.compile(r"\b[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-zA-Z]{2,}\b")),
    ("national_id", re.compile(
        r"\b\d{3}-\d{2}-\d{4}\b"                    # US SSN
        r"|\b\d{3}-\d{3}-\d{3}[ -]\d{2}\b")),      # RU SNILS
    ("iban", re.compile(r"\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,3})?\b")),
    ("card", re.compile(r"\b(?:\d[ -]?){12,18}\d\b")),
    ("ip", re.compile(r"\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b")),
    ("phone", re.compile(r"(?<![\w.])\+?\d[\d ()-]{8,}\d(?![\w.])")),
)


# field names whose value is personal data, whatever it looks like (snake_case;
# camelCase, kebab-case and spaces match too)
DEFAULT_FIELDS: tuple[str, ...] = (
    "first_name", "last_name", "full_name", "surname", "given_name", "family_name",
    "middle_name", "patronymic", "customer_name", "contact_name", "cardholder",
    "cardholder_name", "holder_name", "fio",
    "address", "street_address", "street", "address_line1", "address_line2", "postcode",
    "postal_code", "zip", "zip_code",
    "phone", "phone_number", "mobile", "tel", "telephone",
    "email", "email_address",
    "dob", "date_of_birth", "birth_date", "birthdate", "birthday",
    "passport", "passport_number", "ssn", "national_id", "tax_id", "inn", "snils",
    "driver_license", "drivers_license",
    "iban", "account_number", "card", "card_number", "pan", "cvv", "cvc",
    "password", "secret", "token", "api_key", "access_token", "refresh_token",
)
# names that hold a person's name only sometimes ("name" of a tool, a product)
_MAYBE_PERSON = ("name", "customer", "username", "user_name", "client", "recipient")
_PERSON = re.compile(r"^[A-ZА-ЯЁ][a-zа-яё'’-]+(?:\s+[A-ZА-ЯЁ][a-zа-яё'’.-]*)+$")


def _norm(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.lower())


_DEFAULT_NORM = frozenset(_norm(f) for f in DEFAULT_FIELDS)
_MAYBE_NORM = frozenset(_norm(f) for f in _MAYBE_PERSON)


def _key_pattern(name: str) -> str:
    """``first_name`` as ``first_name``, ``firstName``, ``first-name``, ``first name``."""
    return r"[_\-\s]?".join(re.escape(part) for part in re.split(r"[_\-\s]+", name) if part)


def _luhn(digits: str) -> bool:
    total, odd = 0, True
    for ch in reversed(digits):
        d = int(ch)
        if not odd:
            d *= 2
            d -= 9 if d > 9 else 0
        total += d
        odd = not odd
    return total % 10 == 0


def _token(kind: str, value: str) -> str:
    return f"[{kind}#{hashlib.sha256(value.encode()).hexdigest()[:6]}]"


def _quoted(value: str, token: str) -> str:
    """The token in the value's own quotes: JSON in a string stays JSON."""
    return f"{value[0]}{token}{value[0]}" if value[:1] in "\"'" and len(value) > 1 else token


def redact_text(text: str, found: Counter | None = None,
                fields: tuple[str, ...] = ()) -> str:
    """``text`` with personal data and credentials replaced; ``found`` counts
    what was taken, by kind. ``fields``: the team's own field names whose
    values always go (``"customer_name": "Ann"``)."""
    found = found if found is not None else Counter()

    def sub(kind: str) -> Any:  # noqa: ANN401
        def one(m: re.Match[str]) -> str:
            value = m.group(0)
            if kind == "card" and not _luhn(re.sub(r"\D", "", value)):
                return value
            if kind == "phone" and (len(re.sub(r"\D", "", value)) < 9 or (
                    # a bare run of digits is an id or a timestamp, not a number to call
                    not value.startswith("+") and value.isdigit())):
                return value
            found[kind] += 1
            return _token(kind, value)
        return one

    for kind, pattern in _PATTERNS:
        text = pattern.sub(sub(kind), text)
    value = r"(\"[^\"]*\"|'[^']*'|[^\s,}]+)"
    for name in (*DEFAULT_FIELDS, *fields):
        text = re.sub(rf"(?i)([\"']?\b{_key_pattern(name)}[\"']?\s*[:=]\s*)(?![\"']?\[){value}",
                      lambda m: (found.update(["field"]) or "")
                      + m.group(1) + _quoted(m.group(2), _token("field", m.group(2))), text)
    for name in _MAYBE_PERSON:
        def person(m: re.Match[str]) -> str:
            if not _PERSON.match(m.group(2).strip("\"'")):
                return m.group(0)
            found["person"] += 1
            return m.group(1) + _quoted(m.group(2), _token("person", m.group(2)))
        text = re.sub(rf"(?i)([\"']?\b{_key_pattern(name)}[\"']?\s*[:=]\s*)(?![\"']?\[)"
                      r"(\"[^\"]*\"|'[^']*')", person, text)
    return text


def redact(value: Any, found: Counter | None = None,  # noqa: ANN401
           fields: tuple[str, ...] = ()) -> Any:  # noqa: ANN401
    """Every string in a JSON value, redacted (``redact_text``); a key named
    in ``fields`` has its whole value taken."""
    found = found if found is not None else Counter()
    lowered = _DEFAULT_NORM | {_norm(f) for f in fields}
    if isinstance(value, str):
        return redact_text(value, found, fields)
    if isinstance(value, list):
        return [redact(v, found, fields) for v in value]
    if isinstance(value, dict):
        out = {}
        for k, v in value.items():
            key = _norm(str(k))
            if key in lowered and v not in (None, "") and not _redacted(v):
                found["field"] += 1
                out[k] = _token("field", str(v))
            elif key in _MAYBE_NORM and isinstance(v, str) and _PERSON.match(v.strip()):
                found["person"] += 1
                out[k] = _token("person", v)
            else:
                out[k] = redact(v, found, fields)
        return out
    return value


def _redacted(value: Any) -> bool:  # noqa: ANN401
    """Already a token — taken out by the production agent's axor-wrap."""
    return isinstance(value, str) and bool(re.fullmatch(r"\[[a-z_]+#[0-9a-f]{6}\]", value))
