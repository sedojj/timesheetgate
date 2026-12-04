"""timelog CLI — the only interface the skill uses to read and change the data folder (~/Timesheetgate).

Run: python3 timelog.py <subcommand> ...   (see --help)
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from dataclasses import asdict, replace
from datetime import date, datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import timelog_plan as tp  # noqa: E402
import timelog_store as s  # noqa: E402

LINE_FIELDS = ("project", "task", "time_type")


def _print(data) -> None:
    print(json.dumps(data, ensure_ascii=False, indent=2))


def _path(p: str) -> str:
    return os.path.normpath(os.path.expanduser(p))


def resolve(mapping: dict, alias: str | None, project: str | None, task: str | None, time_type: str | None) -> dict:
    base = {}
    if alias:
        base = mapping["aliases"].get(alias.lower())
        if base is None:
            raise ValueError(f"unknown alias: {alias}")
    given = {"project": project, "task": task, "time_type": time_type}
    return {k: given[k] if given[k] is not None else base.get(k) for k in LINE_FIELDS}


def check_catalog(catalog: dict, project: str | None, task: str | None, time_type: str | None) -> None:
    """Names must match SPP exactly. Checked only when projects.json has projects."""
    projects = {p["name"]: p for p in catalog.get("projects", [])}
    if not projects or not project:
        return
    p = projects.get(project)
    if p is None:
        raise ValueError(f"unknown project: {project} (run `projects` for the list)")
    t = next((t for t in p.get("tasks", []) if t["name"] == task), None)
    if task and t is None:
        raise ValueError(f"unknown task for {project}: {task} (run `projects` for the list)")
    if time_type and t is not None and "time_types" in t:  # each task allows its own time types
        if time_type not in t["time_types"]:
            raise ValueError(f"time type {time_type} is not allowed for task {task}")
    elif time_type and time_type not in p.get("time_types", []):
        raise ValueError(f"time type {time_type} is not allowed for {project}")


def check_step(hours: float, config: dict) -> None:
    """SPP rounds hours to its step (0.5 h measured); a value off the step would not be kept."""
    step = config["hour_step"]
    if abs(hours / step - round(hours / step)) > 1e-9:
        raise ValueError(f"hours must be a multiple of {step:g} (SPP rounds to it)")


def _find(entries: list[s.Entry], eid: str) -> int:
    for i, e in enumerate(entries):
        if e.id == eid:
            return i
    raise ValueError(f"no entry with id {eid}")


# ── commands ──────────────────────────────────────────────
def cmd_add(a) -> None:
    line = resolve(s.read_mapping(), a.alias, a.project, a.task, a.time_type)
    e = s.Entry(
        id=s.new_id(),
        date=s.parse_date(a.date).isoformat(),
        project=line["project"] or "",
        task=line["task"] or "",
        time_type=line["time_type"] or "",
        hours=a.hours,
        description=a.description,
        note=a.note,
    )
    s.validate_entry(e)
    check_step(e.hours, s.read_config())
    check_catalog(s.read_projects(), e.project, e.task, e.time_type)
    entries = s.read_entries()
    if a.meeting:  # an entry from a meeting: check it exists, then mark it used like the panel does
        day = date.fromisoformat(e.date)
        found = [m for m in s.meetings_of(s.read_calendar(day), s.read_used(), entries, s.read_config()["hour_step"])
                 if m["id"] == a.meeting and m["date"] == e.date]
        if not found:
            raise ValueError(f"no meeting {a.meeting} on {e.date} in calendar/ (see `timelog meetings --date {e.date}`)")
        if found[0]["used"]:  # a retry or a stale list would log its hours twice
            u = found[0]["used"]
            raise ValueError(f"meeting {a.meeting} on {e.date} is already logged on {u['project']} / {u['task']}")
    s.write_entries(entries + [e])
    if a.meeting:
        s.record_used(a.meeting, e.date, e.project, e.task, e.time_type)
    _print(asdict(e))


def cmd_meetings(a) -> None:
    """Meetings of one day or one SPP week, with `used` (and its line) by the same rule as the panel."""
    if a.week:
        start, _ = s.week_range(s.parse_date(a.week))
        days = [(start + timedelta(days=i)).isoformat() for i in range(7)]
    else:
        days = [s.parse_date(a.date or "today").isoformat()]
    day = date.fromisoformat(days[0])
    found = s.meetings_of(s.read_calendar(day), s.read_used(), s.read_entries(), s.read_config()["hour_step"])
    _print([m for m in found if m["date"] in days])


def cmd_entries(a) -> None:
    entries = s.read_entries()
    if a.date:
        d = s.parse_date(a.date).isoformat()
        picked = [e for e in entries if e.date == d]
    else:
        start, end = s.week_range(s.parse_date(a.week or "today"))
        picked = [e for e in entries if start.isoformat() <= e.date <= end.isoformat()]
    _print([asdict(e) for e in sorted(picked, key=lambda e: (e.date, e.project))])


def cmd_edit(a) -> None:
    entries = s.read_entries()
    i = _find(entries, a.id)
    changes = {k: getattr(a, k) for k in ("hours", "description", "note") if getattr(a, k) is not None}
    if a.alias or a.project or a.task or a.time_type:
        line = resolve(s.read_mapping(), a.alias, a.project, a.task, a.time_type)
        changes.update({k: v for k, v in line.items() if v is not None})
    if a.date is not None:
        changes["date"] = s.parse_date(a.date).isoformat()
    e = replace(entries[i], **changes)
    s.validate_entry(e)
    check_step(e.hours, s.read_config())
    check_catalog(s.read_projects(), e.project, e.task, e.time_type)
    entries[i] = e
    s.write_entries(entries)
    _print(asdict(e))


def cmd_delete(a) -> None:
    entries = s.read_entries()
    del entries[_find(entries, a.id)]
    s.write_entries(entries)


def cmd_alias_set(a) -> None:
    m = s.read_mapping()
    value = {"project": a.project}
    if a.task:
        value["task"] = a.task
    if a.time_type:
        value["time_type"] = a.time_type
    check_catalog(s.read_projects(), a.project, a.task, a.time_type)
    m["aliases"][a.name.lower()] = value
    s.write_mapping(m)


def cmd_alias_list(a) -> None:
    _print(s.read_mapping()["aliases"])


def cmd_projects(a) -> None:
    _print(s.read_projects())


WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]


def _num(x: float) -> str:
    return f"{x:g}"


def week_table(entries: list[s.Entry], start: date, config: dict) -> str:
    days = [start + timedelta(days=i) for i in range(7)]
    iso = [d.isoformat() for d in days]
    rows: dict[str, list[float]] = {}
    for e in entries:
        if e.date in iso:
            label = f"{e.project} / {e.task} / {e.time_type}"
            rows.setdefault(label, [0.0] * 7)[iso.index(e.date)] += e.hours
    totals = [sum(r[i] for r in rows.values()) for i in range(7)]
    width = max([len(label) for label in rows] + [7])

    def line(label: str, cells: list[str]) -> str:
        return f"{label:<{width}}  " + " ".join(f"{c:>5}" for c in cells)

    out = [f"Week {iso[0]} – {iso[6]}", line("", WEEKDAYS + ["Total"])]
    for label, hours in sorted(rows.items()):
        out.append(line(label, [_num(h) if h else "." for h in hours] + [_num(sum(hours))]))
    out.append(line("Total", [_num(t) if t else "." for t in totals] + [_num(sum(totals))]))
    missing = [
        _num(max(0.0, config["hours_per_day"] - totals[i])) if d.weekday() in config["workdays"] else "-"
        for i, d in enumerate(days)
    ]
    out.append(line("Missing", missing))
    return "\n".join(out)

def cmd_week(a) -> None:
    d = s.parse_date(a.date)
    print(week_table(s.read_entries(), s.week_range(d)[0], s.read_config()))


# ── spp / resolve: what SPP holds, and settling conflicts ──
def _week_plans(snapshot: dict, resolved: dict | None = None) -> list[dict]:
    """The week's cells with their states, as the panel computes them."""
    base = s.read_state().get(str(snapshot["timesheet_id"]), {}).get("cells")
    if resolved is None:
        resolved = s.read_resolved().get(snapshot["week_start"], {})
    return tp.plan(snapshot, s.read_entries(), base, resolved, s.read_projects())


def _with_keys(plans: list[dict]) -> list[dict]:
    ids: dict[str, list[str]] = {}
    for e in s.read_entries():
        ids.setdefault(tp.cell_key(e.project, e.task, e.time_type, e.date), []).append(e.id)
    return [{**p, "short": tp.short_key(p["key"]), "ids": ids.get(p["key"], [])} for p in plans]


def _cell_text(c: dict | None) -> str:
    return f'{_num(c["hours"])} h "{c["description"]} / {c["note"]}"' if c else "none"


def cmd_spp(a) -> None:
    start = s.week_range(s.parse_date(a.week or a.date or "today"))[0]
    snapshot = s.read_snapshot(start)
    if snapshot is None:
        raise ValueError(f"no SPP copy of the week of {start}: open that week in SPP with the Timesheetgate panel")
    cells = [p for p in _with_keys(_week_plans(snapshot)) if p["state"] != "same"]
    if a.json:
        return _print(cells)
    read_at = snapshot["read_at"]
    age = datetime.now(timezone.utc) - s._iso(read_at)
    print(f"SPP as read at {read_at}" + (" — older than an hour: open this week in SPP with the panel to refresh"
                                         if age > timedelta(hours=1) else ""))
    if not cells:
        return print("Nothing to do: SPP and the timelog match.")
    for p in cells:
        print(f'{p["short"]}  {p["state"]:<10} {p["date"]}  {p["project"]} / {p["task"]} / {p["time_type"]}'
              + (f'  ({p["reason"]})' if p["reason"] else ""))
        print(f'        SPP {_cell_text(p["spp"])} · timelog {_cell_text(p["local"])} · last Sync {_cell_text(p["base"])}'
              + (f' · ids {", ".join(p["ids"])}' if p["ids"] else ""))


def cmd_resolve(a) -> None:
    found = [(snap, p) for snap in s.list_snapshots() for p in _week_plans(snap) if tp.short_key(p["key"]) == a.key]
    if not found:
        raise ValueError(f"no cell {a.key}; run `timelog spp`")
    if len(found) > 1:
        raise ValueError(f"ambiguous key {a.key}; run `timelog spp --json` and pick by date")
    snap, p = found[0]
    if p["state"] != "sppChanged":
        raise ValueError(f'cell {a.key} is {p["state"]}, not a conflict')
    resolved = s.read_resolved()
    week = {**resolved.get(snap["week_start"], {}), p["key"]: p["spp"]}
    if a.mine:
        after = next(x for x in _week_plans(snap, week) if x["key"] == p["key"])
        if after["state"] == "invalid":
            raise ValueError(f'cannot keep yours: {after["reason"]}')
    else:  # take SPP's: its value replaces the cell's entries
        entries = [e for e in s.read_entries() if tp.cell_key(e.project, e.task, e.time_type, e.date) != p["key"]]
        if p["spp"]:
            c = p["spp"]
            entries.append(s.Entry(s.new_id(), p["date"], p["project"], p["task"], p["time_type"],
                                   c["hours"], c["description"], c["note"]))
        s.write_entries(entries)
    resolved[snap["week_start"]] = week
    s.write_resolved(resolved)
    _print(next(x for x in _with_keys(_week_plans(snap)) if x["key"] == p["key"]))


# ── parser ────────────────────────────────────────────────
def _line_args(p, required: bool) -> None:
    p.add_argument("--alias")
    p.add_argument("--project")
    p.add_argument("--task")
    p.add_argument("--time-type", dest="time_type")
    p.add_argument("--hours", type=float, required=required)
    p.add_argument("--description", required=required)
    p.add_argument("--note", required=required)
    p.add_argument("--date")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="timelog")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("add", help="add an entry to entries.csv")
    p.add_argument("--meeting", help="calendar event id this entry comes from (marks it used)")
    _line_args(p, required=True)
    p.set_defaults(func=cmd_add, date="today")

    p = sub.add_parser("entries", help="list entries of a week (default) or one day")
    p.add_argument("--week")
    p.add_argument("--date")
    p.set_defaults(func=cmd_entries)

    p = sub.add_parser("edit", help="change fields of an entry")
    p.add_argument("id")
    _line_args(p, required=False)
    p.set_defaults(func=cmd_edit)

    p = sub.add_parser("delete", help="delete an entry")
    p.add_argument("id")
    p.set_defaults(func=cmd_delete)

    alias = sub.add_parser("alias", help="manage aliases").add_subparsers(dest="alias_cmd", required=True)
    p = alias.add_parser("set")
    p.add_argument("name")
    p.add_argument("--project", required=True)
    p.add_argument("--task")
    p.add_argument("--time-type", dest="time_type")
    p.set_defaults(func=cmd_alias_set)
    alias.add_parser("list").set_defaults(func=cmd_alias_list)

    p = sub.add_parser("projects", help="SPP projects, tasks and time types (copy kept by the extension)")
    p.set_defaults(func=cmd_projects)

    p = sub.add_parser("meetings", help="meetings of a day (default today) or an SPP week, with used/free")
    p.add_argument("--date")
    p.add_argument("--week")
    p.set_defaults(func=cmd_meetings)

    p = sub.add_parser("week", help="hours per line and day, missing hours")
    p.add_argument("--date", default="today")
    p.set_defaults(func=cmd_week)

    p = sub.add_parser("spp", help="cells where SPP and the timelog differ (from the panel's copy of SPP)")
    p.add_argument("--week")
    p.add_argument("--date")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=cmd_spp)

    p = sub.add_parser("resolve", help="settle a conflict: take SPP's value, or keep the timelog's")
    p.add_argument("key")
    side = p.add_mutually_exclusive_group(required=True)
    side.add_argument("--spp", action="store_true")
    side.add_argument("--mine", action="store_true")
    p.set_defaults(func=cmd_resolve)

    return parser


def main(argv: list[str]) -> int:
    args = build_parser().parse_args(argv)
    try:
        args.func(args)
    except ValueError as e:
        print(str(e), file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
