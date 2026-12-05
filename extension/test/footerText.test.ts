import { describe, expect, test } from "vitest";
import { iconOf, line2 } from "../src/sidepanel/footerText";
import { heartbeatMode } from "../src/sidepanel/Heartbeat";
import type { CellPlan, CellState, Problem, SppLine, SppWeek } from "../src/core/types";

const DAYS = ["2026-10-11", "2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16", "2026-10-17"];
const P = "Acme : Impl", Y = "Billable";
const c = (hours: number) => ({ hours, description: "d", note: "n" });
const p = (state: CellState, task: string, date: string, more: Partial<CellPlan> = {}): CellPlan =>
  ({ key: [P, task, Y, date].join("\u001f"), project: P, task, timeType: Y, date, state, spp: null, local: null, base: null, ...more });
const line = (row: number, task: string, cells: SppLine["cells"] = {}): SppLine =>
  ({ row, projectId: "1:2", project: P, taskId: String(row), task, timeTypeId: "9", timeType: Y, cells });
const week = (lines: SppLine[] = []): SppWeek =>
  ({ timesheetId: 1, days: DAYS, dayCols: {}, lines, emptyRows: [], locked: false, message: null, errors: [] });
const base = { stopped: null, busy: false, activity: null, look: "same" as const, plans: [], removing: [], week: week(), status: null };

describe("line2", () => {
  test.each([
    ["unsaved", { stopped: "unsaved" }, "Nothing syncs until SPP's page has no unsaved edits."],
    ["access", { stopped: "access" }, "Click anywhere to get it back"],
    ["locked", { stopped: "locked" }, "Nothing will be written."],
    ["no timesheet", { stopped: "noSheet", week: null }, "The panel follows the timesheet open in the SPP tab."],
    ["no folder", { stopped: "noFolder", week: null }, "⚙ → Data → Folder → Choose…"],
    ["in sync", {}, "Submit in SPP when the week is complete."],
  ] as const)("%s", (_, more, text) => {
    expect(line2({ ...base, ...more } as any).text).toBe(text);
  });

  test("a stopped state wins over running work", () => {
    expect(line2({ ...base, stopped: "unsaved", activity: "Saving 3 cell(s) to SPP…" }).text).toBe("Nothing syncs until SPP's page has no unsaved edits.");
  });

  test("running work wins over what to do next", () => {
    expect(line2({ ...base, activity: "Reading the SPP timesheet…" })).toEqual({ text: "Reading the SPP timesheet…", kind: "activity" });
  });

  test("ready: the first change, how many more, the rows it removes", () => {
    const plans = [p("toSpp", "9: Kickoff [Mobilize]", "2026-10-15", { local: c(0.5) }), p("toSpp", "9: Kickoff [Mobilize]", "2026-10-16", { local: null }), p("same", "2: x", "2026-10-12")];
    expect(line2({ ...base, look: "ready", plans, removing: [5] }).text).toBe("Thu 15 · Kickoff: 0.5 h; Fri 16 · Kickoff: cleared · removes 1 empty row");
    expect(line2({ ...base, look: "ready", plans: [plans[1]] }).text).toBe("Fri 16 · Kickoff: cleared");
  });

  test("ready with more than two changes: a summary — the table's pills show each one", () => {
    const plans = [1, 2, 0.5].map((h, i) => p("toSpp", "9: Kickoff", `2026-10-1${i + 2}`, { local: c(h) }));
    plans.push(p("toSpp", "9: Kickoff", "2026-10-16", { local: null }));
    expect(line2({ ...base, look: "ready", plans, removing: [7, 8] }).text).toBe("3 entries · 3.5 h → SPP · 1 cleared · removes 2 empty rows");
  });

  test("ready with only rows to remove names them", () => {
    const w = week([line(4, "4: Client Issue/Ticket Support - Non-Billable [Prof. Services]"), line(5, "16: Sales Support")]);
    expect(line2({ ...base, look: "ready", week: w, removing: [4, 5] }).text).toBe("Removes the empty Client Issue/Ticket Support, Sales Support rows");
  });

  test("blocked: the first problem, clickable, and how many more (one line)", () => {
    const bad = [
      p("sppChanged", "16: Sales Support (non-product)", "2026-10-13", { spp: c(1), local: null }),
      ...[1, 2, 3, 4].map((i) => p("invalid", "3: Internal Training", `2026-10-1${i + 3}`, { problem: "notes" as Problem, reason: "description and note are required" })),
    ];
    const l = line2({ ...base, look: "blocked", plans: bad });
    expect(l).toEqual({ text: "Tue 13 · Sales Support: SPP 1 h, timelog none · +4 more", kind: "problem", cell: bad[0].key });
    expect(line2({ ...base, look: "blocked", plans: [bad[1]] }).text).toBe("Wed 14 · Internal Training: description and note are required");
  });

  test("otherwise the last result, else nothing", () => {
    expect(line2({ ...base, look: "neutral", status: "Saved to SPP (not submitted)." })).toEqual({ text: "Saved to SPP (not submitted).", kind: "result" });
    expect(line2({ ...base, look: "neutral" })).toEqual({ text: "", kind: "empty" });
  });
});

describe("iconOf", () => {
  test.each([
    ["ready", {}, "SYNC"], ["blocked", {}, "⚠"], ["same", {}, "✓"], ["neutral", {}, "…"],
    ["blocked", { locked: true }, "🔒"], ["neutral", { busy: true }, "SYNC"], ["neutral", { setup: true }, "⚙"],
  ] as const)("%s %o → %s", (look, more, icon) => {
    expect(iconOf(look, { locked: false, busy: false, setup: false, ...more })).toBe(icon);
  });
});

describe("heartbeatMode", () => {
  test("stopped is a flatline, even while busy; busy beats fast; else calm", () => {
    expect([heartbeatMode({ stopped: "unsaved", busy: true }), heartbeatMode({ stopped: null, busy: true }), heartbeatMode({ stopped: null, busy: false })])
      .toEqual(["flat", "fast", "calm"]);
  });
});

describe("line2: names and notices", () => {
  test("a task name is cut only at ' -', ' [' or ' (' — not inside a hyphenated word", () => {
    const plans = [p("toSpp", "12: Pre-Sales Support - Non-Billable [Prof. Services]", "2026-10-15", { local: c(2) })];
    expect(line2({ ...base, look: "ready", plans }).text).toBe("Thu 15 · Pre-Sales Support: 2 h");
    expect(line2({ ...base, look: "ready", plans: [p("toSpp", "3: E-invoicing(Build)", "2026-10-15", { local: c(1) })] }).text)
      .toBe("Thu 15 · E-invoicing(Build): 1 h");
  });

  test("a notice (SPP's page message, or SPP saved and waits for a click) wins over everything", () => {
    expect(line2({ ...base, stopped: "access", notice: "Saved to SPP. Click anywhere to finish the Sync record in your folder." }).text)
      .toBe("Saved to SPP. Click anywhere to finish the Sync record in your folder.");
    expect(line2({ ...base, look: "ready", notice: "The timesheet was saved." })).toEqual({ text: "The timesheet was saved.", kind: "result" });
  });
});

describe("line2: the project list update", () => {
  test("Sync waits for it on a week with something to sync; else it just updates", () => {
    expect(line2({ ...base, look: "ready", catalog: { done: 5, total: 15 } }).text).toBe("Sync waits for the project list update · 5 / 15");
    expect(line2({ ...base, look: "same", catalog: { done: 2, total: 3 } })).toEqual({ text: "Updating project list · 2 / 3", kind: "activity" });
  });
  test("a stopped state still wins", () => {
    expect(line2({ ...base, stopped: "unsaved", catalog: { done: 1, total: 2 } }).text).toBe("Nothing syncs until SPP's page has no unsaved edits.");
  });
});

describe("line2: small cases", () => {
  test("a blocked week keeps showing its problem while the list updates", () => {
    const bad = [p("sppChanged", "16: Sales Support", "2026-10-13", { spp: c(1), local: null })];
    expect(line2({ ...base, look: "blocked", plans: bad, catalog: { done: 1, total: 4 } }).kind).toBe("problem");
  });
  test("removing rows without names (blank rows) counts them", () => {
    const w = week([line(4, "16: Sales Support")]);
    expect(line2({ ...base, look: "ready", week: w, removing: [4, 6] }).text).toBe("Removes 2 empty rows");
    expect(line2({ ...base, look: "ready", week: w, removing: [4] }).text).toBe("Removes the empty Sales Support row");
  });
});
