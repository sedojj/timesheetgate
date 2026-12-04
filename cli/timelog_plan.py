"""Sync states of a week, the same rules as the panel's extension/src/core/plan.ts.

tests/fixtures/plan-cases.json runs through both, so they stay equal. Standard library only.
"""

from __future__ import annotations

import hashlib

SEP = "\x1f"


def cell_key(project: str, task: str, time_type: str, day: str) -> str:
    return SEP.join([project, task, time_type, day])


def short_key(key: str) -> str:
    """Six hex characters an agent can type: `timelog resolve <short>`."""
    return hashlib.sha1(key.encode("utf-8")).hexdigest()[:6]


def _equal(a: dict | None, b: dict | None) -> bool:
    if not a or not b:
        return a is None and b is None
    return (abs(a["hours"] - b["hours"]) < 0.005 and a["description"].strip() == b["description"].strip()
            and a["note"].strip() == b["note"].strip())


def _join_unique(parts: list[str]) -> str:
    seen: list[str] = []
    for p in (x.strip() for x in parts):
        if p and p not in seen:
            seen.append(p)
    return "; ".join(seen)


def _merge(cells: list[dict]) -> dict:
    return {
        "hours": round(sum(c["hours"] for c in cells) * 100) / 100,
        "description": _join_unique([c["description"] for c in cells]),
        "note": _join_unique([c["note"] for c in cells]),
    }


def _cell(c: dict) -> dict:
    return {"hours": float(c["hours"]), "description": c["description"], "note": c["note"]}


def _catalog_problem(catalog: dict | None, project: str, task: str, time_type: str) -> tuple[str, str] | None:
    """Only for cells Sync would write: names that are not in projects.json (when it has projects)."""
    if not catalog or not catalog.get("projects"):
        return None
    p = next((p for p in catalog["projects"] if p["name"] == project), None)
    t = next((t for t in (p or {}).get("tasks", []) if t["name"] == task), None)
    if t is None:
        return ("unknown_line", "not in your project list")
    # An older projects.json has no time types per task: the project's then.
    if time_type not in t.get("time_types", p.get("time_types", [])):
        return ("time_type", f"time type {time_type} is not allowed for task {task}")
    return None


def plan(snapshot: dict, entries: list, base_cells: dict | None, resolved: dict | None, catalog: dict | None) -> list[dict]:
    """snapshot: spp/<week start>.json (days, lines). entries: timelog_store.Entry list (any weeks)."""
    days = set(snapshot["days"])
    line_key = lambda l: SEP.join([l["project"], l["task"], l["time_type"]])  # noqa: E731
    with_hours: dict[str, int] = {}
    for l in snapshot["lines"]:
        if l["cells"]:
            with_hours[line_key(l)] = with_hours.get(line_key(l), 0) + 1
    dup_lines = {k for k, n in with_hours.items() if n > 1}

    spp: dict[str, list[dict]] = {}
    for l in snapshot["lines"]:
        for d, c in l["cells"].items():
            spp.setdefault(cell_key(l["project"], l["task"], l["time_type"], d), []).append(_cell(c))
    local: dict[str, list[dict]] = {}
    for e in entries:
        if e.date in days:
            local.setdefault(cell_key(e.project, e.task, e.time_type, e.date), []).append(
                {"hours": e.hours, "description": e.description, "note": e.note})
    base_cells = base_cells or {}
    resolved = resolved or {}

    keys = set(spp) | set(local) | {k for k in base_cells if k.split(SEP)[3] in days}
    out = []
    for key in sorted(keys):
        project, task, time_type, day = key.split(SEP)
        s = _merge(spp[key]) if key in spp else None
        l = _merge(local[key]) if key in local else None
        record = _cell(resolved[key]) if resolved.get(key) else None
        # A resolve record the user made while SPP still holds that value: it is the new base.
        if key in resolved and _equal(record, s):
            b = record
        else:
            b = _cell(base_cells[key]) if base_cells.get(key) else None
        state, problem = "invalid", None
        if SEP.join([project, task, time_type]) in dup_lines:
            problem = ("duplicate", "duplicate SPP lines")
        elif _equal(s, l):
            state = "same"
        elif _equal(s, b):
            state = "toSpp"
        else:
            state = "sppChanged"
        if not problem and state == "toSpp" and l:
            if not l["description"].strip() or not l["note"].strip():
                problem = ("notes", "description and note are required")
            else:
                problem = _catalog_problem(catalog, project, task, time_type)
        if problem:
            state = "invalid"
        out.append({
            "key": key, "project": project, "task": task, "time_type": time_type, "date": day,
            "state": state, "problem": problem[0] if problem else None, "reason": problem[1] if problem else None,
            "spp": s, "local": l, "base": b,
        })
    return out
