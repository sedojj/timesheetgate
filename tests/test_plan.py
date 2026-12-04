"""The CLI's plan rules: the same cases as the panel's (extension/test/plan.test.ts)."""
import hashlib
import json
from pathlib import Path

import pytest

import timelog_plan as tp
import timelog_store as s

CASES = json.loads((Path(__file__).parent / "fixtures" / "plan-cases.json").read_text(encoding="utf-8"))


def _unbar(d):
    return d and {k.replace("|", "\x1f"): v for k, v in d.items()}


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_shared_case(case):
    snapshot = {"days": case["days"], "lines": case["spp"]}
    entries = [s.Entry(**{**e, "hours": float(e["hours"])}) for e in case["local"]]
    plans = tp.plan(snapshot, entries, _unbar(case["base"]), _unbar(case["resolved"]), case["catalog"])
    got = {p["key"]: [p["state"], p["problem"], p["reason"]] for p in plans}
    assert got == _unbar(case["expect"])


def test_short_key_is_stable():
    key = "a\x1fb\x1fc\x1f2026-10-12"
    assert tp.short_key(key) == hashlib.sha1(key.encode("utf-8")).hexdigest()[:6]
    assert tp.cell_key("a", "b", "c", "2026-10-12") == key
