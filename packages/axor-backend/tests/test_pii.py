"""What production hands over loses its personal data (pii.py)."""
from __future__ import annotations

import json
from collections import Counter

from axor_backend import pii


def test_personal_fields_go_whatever_their_value_looks_like() -> None:
    found: Counter = Counter()
    out = pii.redact({"firstName": "Ann", "last-name": "Lee", "address": "Lenina 5",
                      "dob": "1990-01-02", "passport_number": "4510 123456", "zip": "10115",
                      "order_id": 81723, "currency": "EUR"}, found)
    assert out["order_id"] == 81723 and out["currency"] == "EUR"
    for k in ("firstName", "last-name", "address", "dob", "passport_number", "zip"):
        assert out[k].startswith("[field#"), k
    assert found["field"] == 6


def test_a_name_goes_when_it_is_a_persons_not_a_tools() -> None:
    out = pii.redact({"name": "Ann Smith", "customer": "Иван Петров",
                      "steps": [{"name": "lookup_customer"}, {"name": "refund"}]})
    assert out["name"].startswith("[person#") and out["customer"].startswith("[person#")
    assert out["steps"] == [{"name": "lookup_customer"}, {"name": "refund"}]


def test_json_in_a_string_stays_json() -> None:
    args = json.dumps({"full_name": "Ivan Petrov", "email": "a@b.io", "amount": 12})
    back = json.loads(pii.redact_text(args))
    assert back["amount"] == 12 and back["full_name"].startswith("[field#")
    assert "a@b.io" not in json.dumps(back)


def test_national_ids_and_what_is_left() -> None:
    text = pii.redact_text("ssn 123-45-6789, snils 112-233-445 95, "
                           "at 2026-12-07T10:00:00 id 1234567")
    assert "123-45-6789" not in text and "112-233-445 95" not in text
    assert "2026-12-07T10:00:00" in text and "1234567" in text


def test_taken_once_is_not_taken_again() -> None:
    once = pii.redact({"email": "a@b.io", "note": "phone: +7 912 345 67 89"})
    assert pii.redact(once) == once
