"""timelog spp / timelog resolve: the agent sees what SPP holds and settles conflicts."""
import json
from datetime import datetime, timedelta, timezone

import timelog
import timelog_plan as tp
import timelog_store as s

DAYS = ["2026-10-11", "2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16", "2026-10-17"]
P, T, Y, D = "Acme : Impl", "9: Kickoff", "Billable", "2026-10-12"
KEY = tp.cell_key(P, T, Y, D)
SHORT = tp.short_key(KEY)


def run(capsys, *argv):
    code = timelog.main(list(argv))
    out, err = capsys.readouterr()
    return code, out, err


def cell(h, d="d", n="n"):
    return {"hours": h, "description": d, "note": n}


def setup(home, spp_hours, local_hours, base_hours, read_at=None):
    """SPP holds spp_hours on Monday 12 (None: nothing), the timelog local_hours, the last Sync base_hours."""
    read_at = read_at or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    snap = {"timesheet_id": 7, "week_start": DAYS[0], "days": DAYS, "read_at": read_at, "locked": False,
            "lines": [{"project": P, "task": T, "time_type": Y, "cells": {D: cell(spp_hours)} if spp_hours else {}}]}
    (home / "spp").mkdir(parents=True, exist_ok=True)
    (home / "spp" / f"{DAYS[0]}.json").write_text(json.dumps(snap))
    base = {KEY: cell(base_hours)} if base_hours else {}
    s.write_state({"7": {"week_start": DAYS[0], "synced_at": "x", "cells": base}})
    if local_hours:
        s.write_entries([s.Entry("e1", D, P, T, Y, float(local_hours), "d", "n")])


def spp_json(capsys):
    code, out, err = run(capsys, "spp", "--week", D, "--json")
    assert code == 0, err
    return json.loads(out)["cells"]


def test_spp_lists_conflicts_with_keys_and_ids(timelog_home, capsys):
    setup(timelog_home, 3, 2, 2)
    code, out, _ = run(capsys, "spp", "--week", D)
    assert code == 0
    assert "SPP as read at" in out and SHORT in out and "sppChanged" in out and "e1" in out


def test_spp_json(timelog_home, capsys):
    setup(timelog_home, 3, 2, 2)
    [c] = spp_json(capsys)
    assert (c["short"], c["state"], c["ids"], c["spp"]["hours"], c["local"]["hours"]) == (SHORT, "sppChanged", ["e1"], 3, 2)


def test_spp_json_tells_the_read_time_and_age(timelog_home, capsys):
    old = (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat()
    setup(timelog_home, 3, 2, 2, read_at=old)
    out = json.loads(run(capsys, "spp", "--week", D, "--json")[1])
    assert (out["week_start"], out["read_at"], out["stale"], out["locked"]) == (DAYS[0], old, True, False)


def test_spp_says_a_locked_week_writes_nothing(timelog_home, capsys):
    setup(timelog_home, 2, 3, 2)
    snap = json.loads((timelog_home / "spp" / f"{DAYS[0]}.json").read_text())
    (timelog_home / "spp" / f"{DAYS[0]}.json").write_text(json.dumps({**snap, "locked": True}))
    assert "Locked: submitted or approved" in run(capsys, "spp", "--week", D)[1]
    assert json.loads(run(capsys, "spp", "--week", D, "--json")[1])["locked"] is True


def test_spp_in_sync_says_nothing_to_do(timelog_home, capsys):
    setup(timelog_home, 2, 2, 2)
    assert "Nothing to do" in run(capsys, "spp", "--week", D)[1]


def test_spp_without_snapshot_says_open_the_week(capsys):
    code, _, err = run(capsys, "spp", "--week", D)
    assert code == 2 and "open that week in SPP" in err


def test_spp_old_snapshot_says_refresh(timelog_home, capsys):
    old = (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat()
    setup(timelog_home, 3, 2, 2, read_at=old)
    assert "older than an hour" in run(capsys, "spp", "--week", D)[1]


def test_resolve_spp_copies_spp_into_entries(timelog_home, capsys):
    setup(timelog_home, 3, 2, 2)
    code, _, err = run(capsys, "resolve", SHORT, "--spp")
    assert code == 0, err
    [e] = s.read_entries()
    assert (e.hours, e.id != "e1") == (3.0, True)
    assert spp_json(capsys) == []


def test_resolve_spp_with_no_spp_entry_deletes_local(timelog_home, capsys):
    setup(timelog_home, None, 2, 2)
    assert run(capsys, "resolve", SHORT, "--spp")[0] == 0
    assert s.read_entries() == []
    assert spp_json(capsys) == []


def test_resolve_mine_makes_cell_to_spp(timelog_home, capsys):
    setup(timelog_home, 3, 2, 2)
    assert run(capsys, "resolve", SHORT, "--mine")[0] == 0
    assert [c["state"] for c in spp_json(capsys)] == ["toSpp"]
    assert json.loads((timelog_home / "resolved.json").read_text()) == {DAYS[0]: {KEY: cell(3)}}


def test_resolve_mine_refuses_invalid_value(timelog_home, capsys):
    setup(timelog_home, 3, None, 2)
    s.write_entries([s.Entry("e1", D, P, T, Y, 2.0, "d", "")])  # no note: SPP would reject it
    code, _, err = run(capsys, "resolve", SHORT, "--mine")
    assert code == 2 and "description and note are required" in err
    assert not (timelog_home / "resolved.json").exists()


def test_resolve_refuses_non_conflict(timelog_home, capsys):
    setup(timelog_home, 2, 3, 2)
    code, _, err = run(capsys, "resolve", SHORT, "--mine")
    assert code == 2 and "is toSpp, not a conflict" in err


def test_resolve_unknown_key(timelog_home, capsys):
    setup(timelog_home, 3, 2, 2)
    code, _, err = run(capsys, "resolve", "ffffff", "--spp")
    assert code == 2 and "no cell ffffff" in err


def test_resolve_needs_a_side(timelog_home, capsys):
    setup(timelog_home, 3, 2, 2)
    try:
        run(capsys, "resolve", SHORT)
    except SystemExit as e:
        assert e.code == 2
    else:
        raise AssertionError("resolve without --spp or --mine must fail")


def test_resolve_spp_then_edit_is_to_spp(timelog_home, capsys):
    """The panel is closed: the record alone keeps the choice, so a later edit is not a conflict."""
    setup(timelog_home, 3, 2, 2)
    run(capsys, "resolve", SHORT, "--spp")
    [e] = s.read_entries()
    assert run(capsys, "edit", e.id, "--hours", "4")[0] == 0
    assert [c["state"] for c in spp_json(capsys)] == ["toSpp"]
