"""Data model and all file IO for Timesheetgate's data folder. Standard library only.

Every file lives in home(): $TIMELOG_HOME, or ~/Timesheetgate (the folder the extension's
panel suggests). Data from the old default ~/.timelog moves there once.
"""

from __future__ import annotations

import csv
import io
import json
import math
import os
import secrets
from dataclasses import asdict, dataclass
from datetime import date, datetime, timedelta
from pathlib import Path

ENTRY_FIELDS = ["id", "date", "project", "task", "time_type", "hours", "description", "note"]
NOTE_REQUIRED = "description and note are required (SPP rejects the save otherwise)"
DEFAULT_CONFIG = {"hours_per_day": 8, "workdays": [0, 1, 2, 3, 4], "hour_step": 0.5}  # SPP rounds to half hours


@dataclass
class Entry:
    id: str
    date: str
    project: str
    task: str
    time_type: str
    hours: float
    description: str
    note: str


def home() -> Path:
    if os.environ.get("TIMELOG_HOME"):
        p = Path(os.environ["TIMELOG_HOME"])
    else:
        p, old = Path.home() / "Timesheetgate", Path.home() / ".timelog"
        if old.is_dir() and not p.exists():
            old.rename(p)
    p.mkdir(parents=True, exist_ok=True)
    return p


def _write_atomic(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def _read_json(path: Path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return default


def _write_json(path: Path, data) -> None:
    _write_atomic(path, json.dumps(data, ensure_ascii=False, indent=2) + "\n")


# ── entries.csv ───────────────────────────────────────────
def read_entries() -> list[Entry]:
    path = home() / "entries.csv"
    if not path.exists():
        return []
    with path.open(encoding="utf-8", newline="") as f:
        return [Entry(**{**row, "hours": float(row["hours"])}) for row in csv.DictReader(f)]


def write_entries(entries: list[Entry]) -> None:
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=ENTRY_FIELDS)
    w.writeheader()
    for e in entries:
        w.writerow(asdict(e))
    _write_atomic(home() / "entries.csv", buf.getvalue())
    _prune_used(entries)


def _prune_used(entries: list[Entry]) -> None:
    """A meeting record goes when its cell has no hours left (same rule as the panel's store)."""
    used = _read_json(home() / "calendar" / "used.json", None)
    if not used:
        return
    filled = {(e.date, e.project, e.task, e.time_type) for e in entries if e.hours > 0}
    kept = {k: v for k, v in used.items() if (k.rsplit("|", 1)[1], v["project"], v["task"], v["time_type"]) in filled}
    if len(kept) != len(used):
        _write_json(home() / "calendar" / "used.json", kept)


# ── mapping and config ────────────────────────────────────
def read_mapping() -> dict:
    """Aliases only; keys of the old shared layout (client_roots, folders) are dropped on write."""
    return {"aliases": _read_json(home() / "mapping.json", {}).get("aliases", {})}


def write_mapping(m: dict) -> None:
    _write_json(home() / "mapping.json", m)


def read_config() -> dict:
    return {**DEFAULT_CONFIG, **_read_json(home() / "config.json", {})}


# ── projects.json (copy of the SPP project / task list) ──
def read_projects() -> dict:
    return {"updated": None, "source": None, "projects": [], **_read_json(home() / "projects.json", {})}


def write_projects(catalog: dict) -> None:
    _write_json(home() / "projects.json", catalog)


# ── spp-state.json (per timesheet: SPP cells at the last sync) ──
def read_state() -> dict:
    return _read_json(home() / "spp-state.json", {})


def write_state(state: dict) -> None:
    _write_json(home() / "spp-state.json", state)


# ── spp/<week start>.json (what SPP held when the panel last read it) and resolved.json ──
def read_snapshot(start: date) -> dict | None:
    return _read_json(home() / "spp" / f"{start.isoformat()}.json", None)


def list_snapshots() -> list[dict]:
    folder = home() / "spp"
    return [json.loads(f.read_text(encoding="utf-8")) for f in sorted(folder.glob("*.json"))] if folder.is_dir() else []


def read_resolved() -> dict:
    """Per week start, per cell key: SPP's cell the user has seen (timelog resolve). The panel
    folds a record into spp-state.json when it next loads that week."""
    return _read_json(home() / "resolved.json", {})


def write_resolved(d: dict) -> None:
    _write_json(home() / "resolved.json", {w: cells for w, cells in d.items() if cells})


# ── calendar/ (written by the extension) and calendar/used.json ──
def read_calendar(day: date) -> dict | None:
    """The calendar file of the SPP week (Sunday to Saturday) that holds `day`."""
    return _read_json(home() / "calendar" / f"{week_range(day)[0].isoformat()}.json", None)


def read_used() -> dict:
    return _read_json(home() / "calendar" / "used.json", {})


def record_used(event_id: str, day: str, project: str, task: str, time_type: str) -> None:
    """A meeting counts as used while its cell has hours (see meetings_of); write_entries drops
    the record when the cell has none left."""
    used = read_used()
    used[f"{event_id}|{day}"] = {"project": project, "task": task, "time_type": time_type}
    _write_json(home() / "calendar" / "used.json", used)


def _iso(s: str) -> datetime:
    """The calendar script writes a trailing Z, which Python before 3.11 does not parse."""
    return datetime.fromisoformat(s[:-1] + "+00:00" if s.endswith("Z") else s)


def round_up(hours: float, step: float) -> float:
    return math.ceil(hours / step - 1e-9) * step


def _status(e: dict) -> str:
    """OWNER for an event someone else created (hidden guest list, group invitation) is not yours."""
    if e.get("my_status") == "OWNER" and e.get("created_by_me") is False:
        return "INVITED"
    return e.get("my_status") or "INVITED"


def meetings_of(calendar: dict | None, used: dict, entries: list[Entry], step: float) -> list[dict]:
    """Real meetings (not declined, not all-day, not holidays), each on the local day it starts."""
    out = []
    for e in (calendar or {}).get("events", []):
        if e.get("holiday") or e.get("all_day") or e.get("my_status") == "NO":
            continue
        start, end = _iso(e["start"]), _iso(e["end"])
        day = start.astimezone().date().isoformat()
        line = used.get(f"{e['id']}|{day}")
        if line and not any((x.date, x.project, x.task, x.time_type) == (day, line["project"], line["task"], line["time_type"])
                            and x.hours > 0 for x in entries):
            line = None
        out.append({"id": e["id"], "date": day, "start": e["start"], "end": e["end"], "title": e.get("title", ""),
                    "hours": round_up((end - start).total_seconds() / 3600, step),
                    "attendees": len(e.get("attendees", [])), "recurring": bool(e.get("recurring")),
                    "status": _status(e), "used": line})
    return sorted(out, key=lambda m: m["start"])


# ── helpers ───────────────────────────────────────────────
def new_id() -> str:
    return secrets.token_hex(4)


def parse_date(s: str, today: date | None = None) -> date:
    today = today or date.today()
    if s == "today":
        return today
    if s == "yesterday":
        return today - timedelta(days=1)
    return date.fromisoformat(s)


def week_range(d: date) -> tuple[date, date]:
    start = d - timedelta(days=(d.weekday() + 1) % 7)  # Sunday
    return start, start + timedelta(days=6)


def validate_entry(e: Entry) -> None:
    for name in ("project", "task", "time_type"):
        if not str(getattr(e, name) or "").strip():
            raise ValueError(f"{name} is required")
    if not e.description.strip() or not e.note.strip():
        raise ValueError(NOTE_REQUIRED)
    if not 0 < e.hours <= 24:
        raise ValueError("hours must be more than 0 and at most 24")
