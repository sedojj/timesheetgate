import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cellKey, plan, settle, writesOf } from "../src/core/plan";
import { snapshotOf } from "../src/core/snapshot";
import type { BaseWeek, Catalog, Cell, LocalEntry, SppLine, SppWeek } from "../src/core/types";

const DAYS = ["2026-10-11", "2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16", "2026-10-17"];
const D = "2026-10-12";
const P = "Acme : Impl", T = "9: Kickoff", Y = "Billable";
const KEY = cellKey(P, T, Y, D);

function week(cells: Record<string, Cell> = {}, extra: Partial<SppWeek> = {}, lines?: SppLine[]): SppWeek {
  const line: SppLine = {
    row: 1, projectId: "1:2", project: P, taskId: "9", task: T, timeTypeId: "9", timeType: Y,
    cells: Object.fromEntries(Object.entries(cells).map(([d, c]) => [d, { ...c, col: 5, origId: 1 }])),
  };
  return {
    timesheetId: 1, days: DAYS, dayCols: Object.fromEntries(DAYS.map((d, i) => [d, i + 4])),
    lines: lines ?? (Object.keys(cells).length ? [line] : []), emptyRows: [2], locked: false, message: null, errors: [],
    ...extra,
  };
}
const cell = (hours: number, description = "d", note = "n"): Cell => ({ hours, description, note });
const local = (hours: number, description = "d", note = "n", id = "e1"): LocalEntry =>
  ({ id, date: D, project: P, task: T, time_type: Y, hours, description, note });
const base = (c: Cell | null): BaseWeek => ({ week_start: DAYS[0], synced_at: "x", cells: c ? { [KEY]: c } : {} });
const only = (ps: ReturnType<typeof plan>) => { expect(ps).toHaveLength(1); return ps[0]; };

describe("plan", () => {
  // One direction: the timelog goes to SPP; SPP changes since the last Sync (B) need one decision.
  test.each([
    ["same when SPP equals local", { [D]: cell(2) }, [local(2)], null, "same"],
    ["local change goes to SPP", { [D]: cell(2) }, [local(3)], cell(2), "toSpp"],
    ["SPP change since last Sync is sppChanged", { [D]: cell(3) }, [local(2)], cell(2), "sppChanged"],
    ["both changed is sppChanged", { [D]: cell(3) }, [local(4)], cell(2), "sppChanged"],
    ["a new local entry goes to SPP", {}, [local(2)], null, "toSpp"],
    ["SPP-only hours without base are sppChanged", { [D]: cell(8) }, [], null, "sppChanged"],
  ] as const)("%s", (_, spp, loc, b, state) => {
    expect(only(plan(week(spp), [...loc], b ? base(b) : null)).state).toBe(state);
  });

  test("local change goes to SPP: writesOf writes the timelog's value", () => {
    const p = only(plan(week({ [D]: cell(2) }), [local(3)], base(cell(2))));
    expect(writesOf([p]).map((w) => w.value?.hours)).toEqual([3]);
  });

  test("local duplicates merge", () => {
    const entries = [local(1, "x", "n", "a"), local(0.5, "y", "n", "b")];
    const p = only(plan(week({ [D]: cell(1.5, "x; y", "n") }), entries, null));
    expect(p.state).toBe("same");
    expect(p.local).toEqual(cell(1.5, "x; y", "n"));
    expect(writesOf([p])).toEqual([]);
  });

  test("local delete clears SPP", () => {
    const p = only(plan(week({ [D]: cell(2) }), [], base(cell(2))));
    expect(p.state).toBe("toSpp");
    expect(writesOf([p])).toEqual([{ project: P, task: T, timeType: Y, date: D, value: null }]);
  });

  test("SPP deletion since last Sync is sppChanged", () => {
    expect(only(plan(week(), [local(2)], base(cell(2)))).state).toBe("sppChanged");
  });

  test("writesOf writes exactly the toSpp cells, local value", () => {
    const other = "2026-10-13";
    const w = week({ [D]: cell(3), [other]: cell(1) });
    const ps = plan(w, [local(3), { ...local(5), id: "e2", date: other }, { ...local(2), id: "e3", date: "2026-10-14" }],
      { week_start: DAYS[0], synced_at: "x", cells: { [cellKey(P, T, Y, other)]: cell(1) } });
    expect(writesOf(ps)).toEqual([
      { project: P, task: T, timeType: Y, date: other, value: cell(5) },
      { project: P, task: T, timeType: Y, date: "2026-10-14", value: cell(2) },
    ]);
  });

  test("invalid when note missing", () => {
    const p = only(plan(week(), [local(2, "d", "")], null));
    expect(p.state).toBe("invalid");
    expect(p.reason).toBe("description and note are required");
  });

  test("duplicate SPP lines with hours on more than one are invalid", () => {
    const w = week({ [D]: cell(1) });
    const twin = { ...w.lines[0], row: 2 };
    const p = only(plan({ ...w, lines: [w.lines[0], twin] }, [], null));
    expect(p.state).toBe("invalid");
    expect(p.reason).toBe("duplicate SPP lines");
  });

  test("an empty duplicate of a line does not block: nothing on it can be lost", () => {
    const w = week({ [D]: cell(1) });
    const emptyTwin = { ...w.lines[0], row: 2, cells: {} };
    expect(only(plan({ ...w, lines: [w.lines[0], emptyTwin] }, [local(1)], null)).state).toBe("same");
  });

  test("local entries outside the week are ignored", () => {
    expect(plan(week(), [{ ...local(2), date: "2026-10-20" }], null)).toEqual([]);
  });
});

describe("baseOf", () => {
  test("keys every SPP cell of the week", async () => {
    const { baseOf } = await import("../src/core/plan");
    const b = baseOf(week({ [D]: cell(2, "x", "y") }), "2026-11-11T20:00:00Z");
    expect(b).toEqual({ week_start: DAYS[0], synced_at: "2026-11-11T20:00:00Z", cells: { [KEY]: cell(2, "x", "y") } });
  });
});

describe("review fixes: plan", () => {
  test("float sums are rounded to 2 decimals", () => {
    const entries = [local(0.1, "d", "n", "a"), local(0.2, "d", "n", "b")];
    const p = only(plan(week({ [D]: cell(0.3) }), entries, null));
    expect(p.local!.hours).toBe(0.3);
    expect(p.state).toBe("same");
  });
  test("hours equal within half a hundredth", () => {
    expect(only(plan(week({ [D]: cell(1.33) }), [local(1.333)], null)).state).toBe("same");
  });
});

type Case = {
  name: string; days: string[];
  spp: { project: string; task: string; time_type: string; cells: Record<string, Cell> }[];
  local: LocalEntry[]; base: Record<string, Cell> | null; resolved: Record<string, Cell | null> | null;
  catalog: Catalog | null; expect: Record<string, [string, string | null, string | null]>;
};
const CASES: Case[] = JSON.parse(readFileSync(join(__dirname, "..", "..", "tests", "fixtures", "plan-cases.json"), "utf8"));
const unbar = <T,>(o: Record<string, T> | null) => o && Object.fromEntries(Object.entries(o).map(([k, v]) => [k.split("|").join("\u001f"), v]));

describe("shared cases (same file as tests/test_plan.py)", () => {
  test.each(CASES.map((c) => [c.name, c] as const))("%s", (_, c) => {
    const w: SppWeek = {
      timesheetId: 1, days: c.days, dayCols: Object.fromEntries(c.days.map((d, i) => [d, i + 4])),
      lines: c.spp.map((l, i) => ({
        row: i + 1, projectId: "1:2", project: l.project, taskId: "1", task: l.task, timeTypeId: "9", timeType: l.time_type,
        cells: Object.fromEntries(Object.entries(l.cells).map(([d, x]) => [d, { ...x, col: 5, origId: 1 }])),
      })),
      emptyRows: [], locked: false, message: null, errors: [],
    };
    const b = c.base ? { week_start: c.days[0], synced_at: "x", cells: unbar(c.base)! } : null;
    const ps = plan(w, c.local, b, { resolved: unbar(c.resolved) ?? undefined, catalog: c.catalog });
    expect(Object.fromEntries(ps.map((p) => [p.key, [p.state, p.problem ?? null, p.reason ?? null]]))).toEqual(unbar(c.expect));
  });
});

describe("settle", () => {
  test("settle copies SPP into the base for same cells", () => {
    const ps = plan(week({ [D]: cell(3) }), [local(3)], base(cell(2)));
    expect(settle(ps, base(cell(2)), DAYS[0], "now")).toEqual({ week_start: DAYS[0], synced_at: "x", cells: { [KEY]: cell(3) } });
  });
  test("settle creates a base for a never-synced week", () => {
    const ps = plan(week({ [D]: cell(2) }), [local(2)], null);
    expect(settle(ps, null, DAYS[0], "now")).toEqual({ week_start: DAYS[0], synced_at: "now", cells: { [KEY]: cell(2) } });
  });
  test("settle returns null when nothing changes", () => {
    const ps = plan(week({ [D]: cell(3) }), [local(2)], base(cell(2)));
    expect(settle(ps, base(cell(2)), DAYS[0], "now")).toBeNull();
  });
  test("settle drops a base cell when SPP and local are both empty", () => {
    const ps = plan(week(), [], base(cell(2)));
    expect(settle(ps, base(cell(2)), DAYS[0], "now")).toEqual({ week_start: DAYS[0], synced_at: "x", cells: {} });
  });
  test("settle keeps a matching resolved record as the base", () => {
    const ps = plan(week({ [D]: cell(3) }), [local(2)], base(cell(2)), { resolved: { [KEY]: cell(3) } });
    expect(settle(ps, base(cell(2)), DAYS[0], "now")!.cells).toEqual({ [KEY]: cell(3) });
  });
});

describe("snapshotOf", () => {
  test("snapshotOf keeps empty lines in row order", () => {
    const w = week({ [D]: cell(2) });
    const empty = { ...w.lines[0], row: 0, task: "1: Empty", cells: {} };
    const s = snapshotOf({ ...w, lines: [w.lines[0], empty] }, "2026-10-12T10:00:00Z");
    expect(s).toEqual({
      timesheet_id: 1, week_start: DAYS[0], days: DAYS, read_at: "2026-10-12T10:00:00Z", locked: false,
      lines: [
        { project: P, task: "1: Empty", time_type: Y, cells: {} },
        { project: P, task: T, time_type: Y, cells: { [D]: cell(2) } },
      ],
    });
  });
});
