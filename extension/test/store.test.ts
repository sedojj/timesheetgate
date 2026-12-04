// The data-folder store: same files and rules as cli/timelog_store.py and the old native host
// (cases ported from tests/test_host.py).
import { describe, expect, test } from "vitest";
import { parseCsv } from "../src/core/csv";
import { type Dir, handle } from "../src/core/store";

/** In-memory folder; the stamp changes on every write, like mtime + size. */
function memDir(files: Record<string, string> = {}): Dir & { files: Record<string, string> } {
  let n = 0;
  const stamps: Record<string, string> = {};
  return {
    files,
    async read(name) {
      return name in files ? { text: files[name], stamp: stamps[name] ?? "0" } : null;
    },
    async write(name, text) {
      files[name] = text;
      stamps[name] = String(++n);
    },
  };
}

const HEADER = "id,date,project,task,time_type,hours,description,note\r\n";
const row = (id: string, date: string, note = "n") => `${id},${date},P,T,Y,1.0,d,${note}\r\n`;
const entry = (id: string, date: string, more: object = {}) =>
  ({ id, date, project: "P", task: "T", time_type: "Y", hours: 1, description: "d", note: "n", ...more });
const ids = async (dir: Dir) => ((await handle(dir, { cmd: "week", start: "2026-10-04", timesheet_id: 1 })).entries as any[])
  .concat((await handle(dir, { cmd: "week", start: "2026-10-11", timesheet_id: 1 })).entries)
  .concat((await handle(dir, { cmd: "week", start: "2026-10-18", timesheet_id: 1 })).entries)
  .map((e: any) => e.id);

describe("csv", () => {
  test("reads \\n line endings and a missing final newline", () => {
    expect(parseCsv('a,b\n1,"x\r\ny"\n2,z')).toEqual([["a", "b"], ["1", "x\r\ny"], ["2", "z"]]);
  });
});

describe("entries.csv format", () => {
  test("reads Python's file, any number format for hours", async () => {
    const dir = memDir({ "entries.csv": HEADER + "a1,2026-10-12,P,T,Y,2.5,d,n\r\na2,2026-10-13,P,T,Y,3,d,n\r\n" });
    const r = await handle(dir, { cmd: "week", start: "2026-10-11", timesheet_id: 1 });
    expect(r.entries.map((e: any) => e.hours)).toEqual([2.5, 3]);
  });
});

describe("week, stamp, save_projects", () => {
  test("the week reply has everything the panel needs", async () => {
    const dir = memDir();
    expect((await handle(dir, { cmd: "week", start: "2026-10-11", timesheet_id: 1 })).base).toBeNull();
    dir.files["entries.csv"] = HEADER + row("a", "2026-10-10") + row("b", "2026-10-12") + row("c", "2026-10-18");
    const base = { week_start: "2026-10-11", synced_at: "x", cells: {} };
    dir.files["spp-state.json"] = JSON.stringify({ "126795": base });
    dir.files["mapping.json"] = JSON.stringify({ aliases: { pto: { project: "Co : Time Off" } }, client_roots: [] });
    const cat = { updated: "2026-11-11T20:00:00Z", source: "extension", projects: [], time_type_ids: {} };
    expect(await handle(dir, { cmd: "save_projects", catalog: cat })).toEqual({ ok: true });
    expect(dir.files["projects.json"]).toBe(JSON.stringify(cat, null, 2) + "\n");
    const r = await handle(dir, { cmd: "week", start: "2026-10-11", timesheet_id: 126795 });
    expect(r.entries.map((e: any) => e.id)).toEqual(["b"]);
    expect([r.base, r.projects, r.aliases.pto.project]).toEqual([base, cat, "Co : Time Off"]);
    expect(r.stamp).toBe((await handle(dir, { cmd: "stamp" })).stamp);
  });

  test("the week reply carries that week's public holidays from calendar/<week start>.json", async () => {
    const dir = memDir();
    expect((await handle(dir, { cmd: "week", start: "2026-11-15", timesheet_id: 1 })).holidays).toEqual([]);
    dir.files["calendar/2026-11-15.json"] = JSON.stringify({ events: [{ id: "h", holiday: true, date: "2026-11-17",
      title: "Struggle for Freedom and Democracy Day", description: "Public holiday", calendar: "Holidays in Czechia",
      calendar_id: "en.czech#holiday@group.v.calendar.google.com" }] });
    const r = await handle(dir, { cmd: "week", start: "2026-11-15", timesheet_id: 1 });
    expect(r.holidays.map((h: any) => [h.date, h.country])).toEqual([["2026-11-17", "CZ"]]);
  });

  test("the week reply carries the week's meetings, rounded to the hour step", async () => {
    const dir = memDir({
      "entries.csv": HEADER + "a,2026-10-05,P,T,Y,1.0,d,old\r\n" + "b,2026-11-10,P,T,Y,1.0,d,newest\r\n" + "c,2026-11-11,P,T,Y,1.0,d,\r\n",
      "config.json": JSON.stringify({ hour_step: 0.25 }),
      "calendar/2026-11-15.json": JSON.stringify({ events: [{ id: "m1", start: "2026-11-17T08:00:00.000Z",
        end: "2026-11-17T08:20:00.000Z", title: "Standup", attendees: [], my_status: "YES", all_day: false }] }),
    });
    const r = await handle(dir, { cmd: "week", start: "2026-11-15", timesheet_id: 1 });
    expect(r.meetings.map((m: any) => [m.id, m.hours])).toEqual([["m1", 0.5]]);
    expect([r.last_notes, r.hour_step]).toEqual([undefined, undefined]); // only the drop box used them
  });

  test("the stamp changes when entries change", async () => {
    const dir = memDir();
    expect(await handle(dir, { cmd: "stamp" })).toEqual({ ok: true, stamp: "none" });
    await dir.write("entries.csv", HEADER + row("a", "2026-10-12")); // the CLI writes it
    const second = (await handle(dir, { cmd: "stamp" })).stamp;
    expect(second).not.toBe("none");
    await dir.write("entries.csv", HEADER + row("a", "2026-10-12") + row("b", "2026-10-13"));
    expect((await handle(dir, { cmd: "stamp" })).stamp).not.toBe(second);
  });

  test("the stamp also changes when the agent resolves a conflict (resolved.json)", async () => {
    const dir = memDir({ "entries.csv": HEADER + row("a", "2026-10-12") });
    const first = (await handle(dir, { cmd: "stamp" })).stamp;
    await dir.write("resolved.json", JSON.stringify({ "2026-10-11": { k: null } })); // timelog resolve --mine
    expect((await handle(dir, { cmd: "stamp" })).stamp).not.toBe(first);
  });

  test("save_calendar writes calendar/<week start>.json and only that week", async () => {
    const dir = memDir({ "calendar/2026-11-01.json": "old week" });
    const cal = { generated: "x", start: "a", end: "b", events: [{ id: "e1", title: "čeština" }] };
    expect(await handle(dir, { cmd: "save_calendar", week_start: "2026-11-08", calendar: cal })).toEqual({ ok: true });
    expect(dir.files["calendar/2026-11-08.json"]).toBe(JSON.stringify(cal, null, 2) + "\n");
    expect(dir.files["calendar/2026-11-01.json"]).toBe("old week");
    const bad = await handle(dir, { cmd: "save_calendar", week_start: "../entries", calendar: cal });
    expect(bad.ok).toBe(false);
  });

  test("append_log adds lines to sync-log.txt and keeps the last 500", async () => {
    const dir = memDir({ "sync-log.txt": Array.from({ length: 499 }, (_, i) => `old ${i}`).join("\n") + "\n" });
    expect(await handle(dir, { cmd: "append_log", lines: ["a", "b"] })).toEqual({ ok: true });
    const lines = dir.files["sync-log.txt"].trimEnd().split("\n");
    expect([lines.length, lines[0], lines[lines.length - 1]]).toEqual([500, "old 1", "b"]);
  });

  test("appends that arrive at once all reach the log (written one after another)", async () => {
    const files: Record<string, string> = {};
    const slow: Dir = { // a real folder takes time to read and write; concurrent appends must not overwrite each other
      async read(name) { await new Promise((r) => setTimeout(r, 5)); return name in files ? { text: files[name], stamp: "1" } : null; },
      async write(name, text) { await new Promise((r) => setTimeout(r, 5)); files[name] = text; },
    };
    await Promise.all(["a", "b", "c"].map((l) => handle(slow, { cmd: "append_log", lines: [l] })));
    expect(files["sync-log.txt"].trimEnd().split("\n").sort()).toEqual(["a", "b", "c"]);
  });

  test("an unknown command is an error reply, not a throw", async () => {
    expect(await handle(memDir(), { cmd: "nope" })).toEqual({ ok: false, error: "unknown command: nope" });
  });
});

const KEY = { date: "2026-10-12", project: "P", task: "T", time_type: "Y" };
const W = "2026-10-11";
const C = (hours: number) => ({ hours, description: "d", note: "n" });
const K1 = ["P", "T", "Y", "2026-10-12"].join("\u001f"), K2 = ["P", "T", "Y", "2026-10-13"].join("\u001f");
const snapshot = { timesheet_id: 7, week_start: W, days: ["2026-10-11", "2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16", "2026-10-17"],
  read_at: "2026-10-12T10:00:00Z", locked: false, lines: [{ project: "P", task: "T", time_type: "Y", cells: { "2026-10-12": C(3) } }] };
const saveLoad = (dir: Dir, more: object = {}) =>
  handle(dir, { cmd: "save_load", week_start: W, timesheet_id: 7, snapshot, base: null, seen: {}, ...more });

describe("resolve records and SPP's copy", () => {
  test("week reply carries the week's resolved records", async () => {
    const dir = memDir({ "resolved.json": JSON.stringify({ [W]: { [K1]: C(3) }, "2026-10-18": { x: null } }) });
    expect((await handle(dir, { cmd: "week", start: W, timesheet_id: 7 })).resolved).toEqual({ [K1]: C(3) });
    expect((await handle(dir, { cmd: "week", start: "2026-10-04", timesheet_id: 7 })).resolved).toEqual({});
  });

  test("save_load writes spp/<week>.json and the base", async () => {
    const dir = memDir({ "spp-state.json": JSON.stringify({ "1": { week_start: "x", synced_at: "x", cells: {} } }) });
    const base = { week_start: W, synced_at: "x", cells: { [K1]: C(3) } };
    expect(await saveLoad(dir, { base })).toEqual({ ok: true, stamp: "none" }); // no entries.csv, no resolved.json
    expect(JSON.parse(dir.files[`spp/${W}.json`])).toEqual(snapshot);
    expect(Object.keys(JSON.parse(dir.files["spp-state.json"]))).toEqual(["1", "7"]);
    expect(JSON.parse(dir.files["spp-state.json"])["7"]).toEqual(base);
  });

  test("save_load without a base leaves spp-state.json alone", async () => {
    const dir = memDir();
    await saveLoad(dir);
    expect(dir.files["spp-state.json"]).toBeUndefined();
  });

  test("save_load removes only the records it saw", async () => {
    // The CLI may add K2 between the panel's week read and its save_load: K2 must survive.
    const dir = memDir({ "resolved.json": JSON.stringify({ [W]: { [K1]: C(3), [K2]: null }, "2026-10-18": { x: null } }) });
    await saveLoad(dir, { seen: { [K1]: C(3) } });
    expect(JSON.parse(dir.files["resolved.json"])).toEqual({ [W]: { [K2]: null }, "2026-10-18": { x: null } });
    await saveLoad(dir, { seen: { [K2]: null } });
    expect(JSON.parse(dir.files["resolved.json"])).toEqual({ "2026-10-18": { x: null } });
  });

  test("save_load keeps a record the CLI changed meanwhile", async () => {
    const dir = memDir({ "resolved.json": JSON.stringify({ [W]: { [K1]: C(4) } }) });
    await saveLoad(dir, { seen: { [K1]: C(3) } });
    expect(JSON.parse(dir.files["resolved.json"])).toEqual({ [W]: { [K1]: C(4) } });
  });

  test("save_load refuses a bad week start", async () => {
    const dir = memDir();
    expect((await saveLoad(dir, { week_start: "../entries" })).ok).toBe(false);
    expect(Object.keys(dir.files)).toEqual([]);
  });

  test("the store has no command that writes entries.csv", async () => {
    const dir = memDir({ "entries.csv": HEADER + row("a", "2026-10-12") });
    for (const cmd of ["set_cell", "save_week"])
      expect(await handle(dir, { cmd, ...KEY, hours: 1, description: "d", note: "n", expected_ids: [], entries: [], loaded_ids: [] }))
        .toEqual({ ok: false, error: `unknown command: ${cmd}` });
    expect(dir.files["entries.csv"]).toBe(HEADER + row("a", "2026-10-12"));
  });
});

describe("same files as the Python side", () => {
  test("timelog spp reads what save_load writes", async () => {
    const { execFileSync } = await import("node:child_process");
    const { mkdirSync, mkdtempSync, writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const home = mkdtempSync(join(tmpdir(), "timelog-"));
    const dir = memDir({ "entries.csv": HEADER + "e1,2026-10-12,P,T,Y,2.0,d,n\r\n" });
    await saveLoad(dir, { base: { week_start: W, synced_at: "x", cells: { [K1]: C(2) } } });
    mkdirSync(join(home, "spp"));
    for (const name of ["entries.csv", "spp-state.json", `spp/${W}.json`]) writeFileSync(join(home, name), dir.files[name]);
    const out = execFileSync("python3", ["-I", join(__dirname, "..", "..", "cli", "timelog.py"), "spp", "--week", W, "--json"],
      { env: { ...process.env, TIMELOG_HOME: home } }).toString();
    expect(JSON.parse(out).cells.map((c: any) => [c.state, c.ids])).toEqual([["sppChanged", ["e1"]]]);
  });
});
