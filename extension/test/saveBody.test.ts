import { describe, expect, test } from "vitest";
import model from "./fixtures/model.json";
import formFieldsJson from "./fixtures/form-fields.json";
import { parseModel } from "../src/core/parseModel";
import { rowsToDelete, saveBody } from "../src/core/saveBody";
import type { Write } from "../src/core/types";
import { CATALOG } from "./fixtures/catalog";

const week = () => parseModel(JSON.parse(JSON.stringify(model)), true);
const fields = () => formFieldsJson as [string, string][];
const get = (body: [string, string][], k: string) => body.filter(([n]) => n === k).map(([, v]) => v);
const PTO = { project: "Example Co : Time Off", task: "1: PTO [Master Phase]", timeType: "Non-Billable" };

describe("saveBody", () => {
  test("writes into an existing cell", () => {
    const w: Write = { ...PTO, date: "2026-10-15", value: { hours: 3, description: "d", note: "n" } };
    const body = saveBody(fields(), week(), [w], CATALOG);
    expect(get(body, "_c8_r2")).toEqual(["3"]);
    expect(get(body, "_c8_r2_dialog_description")).toEqual(["d"]);
    expect(get(body, "_c8_r2_dialog_notes")).toEqual(["n"]);
    expect(get(body, "_c8_r2_dialog_sri")).toEqual(["undefined"]);
    expect(get(body, "_c6_r2_dialog_description")).toEqual(["desc"]);
    expect(get(body, "_c5_r1_dialog_notes")).toEqual(["note"]);
    expect(get(body, "_form_has_changed")).toEqual(["1"]);
    expect(body[body.length - 1]).toEqual(["_save_grid", "Save"]);
  });

  test("with an empty duplicate of a line, the write goes to the line that has the hours", () => {
    const w = week();
    const pto = w.lines.find((l) => l.task === PTO.task)!;
    const emptyTwin = { ...pto, row: 5, cells: {} };
    const body = saveBody(fields(), { ...w, lines: [...w.lines, emptyTwin], emptyRows: [] }, // the empty copy last
      [{ ...PTO, date: "2026-10-15", value: { hours: 3, description: "d", note: "n" } }], CATALOG);
    expect(get(body, `_c8_r${pto.row}`)).toEqual(["3"]);
    expect(get(body, "_c8_r5")).toEqual([""]);
  });

  test("clears a cell", () => {
    const body = saveBody(fields(), week(), [{ ...PTO, date: "2026-10-15", value: null }], CATALOG);
    expect(get(body, "_c8_r2")).toEqual([""]);
    expect(get(body, "_c8_r2_dialog_description")).toEqual([]);
  });

  test("_total_rows stays as it is when no new row goes past it", () => {
    const body = saveBody(fields(), week(), [{ ...PTO, date: "2026-10-15", value: { hours: 3, description: "d", note: "n" } }], CATALOG);
    expect(get(body, "_total_rows")).toEqual(["5"]);
  });

  test("adds one new line in the empty row", () => {
    const acme = { project: "Acme Corp : Acme Impl", timeType: "Billable", date: "2026-10-16", value: { hours: 1, description: "d", note: "n" } };
    const body = saveBody(fields(), week(), [{ ...acme, task: "15: Testing Support [Validate]" }], CATALOG);
    expect(get(body, "_c1_r5")).toEqual(["1160:11372"]);
    expect(get(body, "_c2_r5")).toEqual(["259870"]);
    expect(get(body, "_c3_r5")).toEqual(["9"]);
    expect(get(body, "_c9_r5")).toEqual(["1"]);
    expect(get(body, "_c9_r5_dialog_notes")).toEqual(["n"]);
  });

  test("several new lines fill the empty rows in order", () => {
    const acme = { project: "Acme Corp : Acme Impl", timeType: "Billable", date: "2026-10-16", value: { hours: 1, description: "d", note: "n" } };
    const w = { ...week(), emptyRows: [5, 7] }; // e.g. after SPP's "Add rows"
    const body = saveBody(fields(), w, [
      { ...acme, task: "15: Testing Support [Validate]" },
      { ...acme, task: "13: Configuration/Data Loads [Model]" },
    ], CATALOG);
    expect([get(body, "_c2_r5"), get(body, "_c2_r7")]).toEqual([["259870"], ["259868"]]);
    expect(get(body, "_c9_r7_dialog_notes")).toEqual(["n"]);
    expect(get(body, "_total_rows")).toEqual(["7"]); // SPP reads rows only up to _total_rows
  });

  test("new lines past the draft row take the next rows, like SPP's page does as you type", () => {
    const acme = { project: "Acme Corp : Acme Impl", timeType: "Billable", date: "2026-10-16", value: { hours: 1, description: "d", note: "n" } };
    const body = saveBody(fields(), week(), [ // the page has one draft row (5)
      { ...acme, task: "15: Testing Support [Validate]" },
      { ...acme, task: "13: Configuration/Data Loads [Model]" },
      { ...PTO, date: "2026-10-16", task: "2: Company Holiday [Master Phase]" as any, value: { hours: 8, description: "d", note: "n" } },
    ], { ...CATALOG, projects: CATALOG.projects.map((p) => p.name === PTO.project
      ? { ...p, tasks: [...p.tasks, { name: "2: Company Holiday [Master Phase]", id: "29870", time_types: ["Non-Billable"] }] } : p) });
    expect([get(body, "_c2_r5"), get(body, "_c2_r6"), get(body, "_c2_r7")]).toEqual([["259870"], ["259868"], ["29870"]]);
    expect(get(body, "_c9_r7_dialog_notes")).toEqual(["n"]);
    expect(get(body, "_total_rows")).toEqual(["7"]);
  });

  // SPP turns a row a save empties into an empty copy of a line that save adds (seen 2026-12-05,
  // experiment 2 in the October test week). So a new line goes into the row the save empties.
  const ACME = { project: "Acme Corp : Acme Impl", task: "15: Testing Support [Validate]", timeType: "Billable" };
  const imRow = () => week().lines.find((l) => l.taskId === "6150")!;
  const moveIm = (): Write[] => {
    const im = imRow();
    const [date, c] = Object.entries(im.cells)[0];
    return [{ project: im.project, task: im.task, timeType: im.timeType, date, value: null },
      { ...ACME, date, value: { hours: c.hours, description: "moved", note: "n" } }];
  };

  test("a new line goes into the row this save empties, not into the draft row", () => {
    const im = imRow();
    const col = Object.values(im.cells)[0].col;
    const body = saveBody(fields(), week(), moveIm(), CATALOG);
    expect([get(body, `_c1_r${im.row}`), get(body, `_c2_r${im.row}`), get(body, `_c3_r${im.row}`)]).toEqual([["1160:11372"], ["259870"], ["9"]]);
    expect(get(body, `_c${col}_r${im.row}`)).toEqual(["1"]);
    expect(get(body, `_c${col}_r${im.row}_dialog_description`)).toEqual(["moved"]);
    expect(get(body, "_c2_r5")).toEqual(["0"]); // the draft row stays empty
    expect(get(body, "_total_rows")).toEqual(get(fields(), "_total_rows"));
  });

  test("a row this save empties, with no new line for it, is deleted: SPP would move the line below into the gap", () => {
    const im = imRow();
    const col = Object.values(im.cells)[0].col;
    const body = saveBody(fields(), week(), [moveIm()[0]], CATALOG);
    expect([get(body, `_deleted_row_${im.row}`), get(body, `_c2_r${im.row}`), get(body, `_c${col}_r${im.row}`)])
      .toEqual([[String(im.row - 1)], [], [""]]); // its hours are cleared too
    expect(get(body, "_total_rows")).toEqual([String(Number(get(fields(), "_total_rows")[0]) - 1)]);
  });

  test("a second new line still takes the draft row", () => {
    const [date] = Object.keys(imRow().cells);
    const other = { ...ACME, task: "13: Configuration/Data Loads [Model]", date, value: { hours: 2, description: "d", note: "n" } };
    const body = saveBody(fields(), week(), [...moveIm(), other], CATALOG);
    expect([get(body, `_c2_r${imRow().row}`), get(body, "_c2_r5")]).toEqual([["259870"], ["259868"]]);
  });

  // Empty lines (no hours, nothing written to them) and blank rows SPP kept are deleted the way
  // SPP's "Delete row" does it (recorded 2026-12-05): _deleted_row_N = N - 1, the row's project,
  // task and time type left out, _total_rows one lower per row.
  const withEmptyLine = () => {
    const w = week();
    const pto = w.lines.find((l) => l.task === PTO.task)!;
    return { w: { ...w, lines: [...w.lines, { ...pto, row: 5, cells: {} }], emptyRows: [6] }, pto };
  };
  const anyWrite: Write = { ...PTO, date: "2026-10-15", value: { hours: 3, description: "d", note: "n" } };
  const total = (n: number) => fields().map(([k, v]): [string, string] => [k, k === "_total_rows" ? String(n) : v]);

  test("an empty line nothing writes to is deleted like SPP's Delete row", () => {
    const { w, pto } = withEmptyLine();
    const body = saveBody(total(6), w, [anyWrite], CATALOG); // the write goes to the PTO line with hours
    expect(get(body, `_c8_r${pto.row}`)).toEqual(["3"]);
    expect(get(body, "_deleted_row_5")).toEqual(["4"]);
    expect([get(body, "_c1_r5"), get(body, "_c2_r5"), get(body, "_c3_r5")]).toEqual([[], [], []]);
    expect(get(body, "_total_rows")).toEqual(["5"]);
  });

  test("a blank row SPP kept (no task) is deleted too; the draft row is not", () => {
    const w = { ...week(), emptyRows: [5, 6], taskless: { 5: ":" } };
    const body = saveBody(total(6), w, [anyWrite], CATALOG);
    expect([get(body, "_deleted_row_5"), get(body, "_deleted_row_6")]).toEqual([["4"], []]);
    expect(get(body, "_total_rows")).toEqual(["5"]);
  });

  test("a new line goes into an empty line before the draft row; nothing is deleted then", () => {
    const { w } = withEmptyLine();
    const acme = { project: "Acme Corp : Acme Impl", task: "15: Testing Support [Validate]", timeType: "Billable" };
    const body = saveBody(total(6), w, [{ ...acme, date: "2026-10-15", value: { hours: 1, description: "d", note: "n" } }], CATALOG);
    expect([get(body, "_c2_r5"), get(body, "_c2_r6"), get(body, "_deleted_row_5")]).toEqual([["259870"], [], []]); // draft row 6 untouched
  });

  test("several empty lines are deleted in one save, _total_rows lowered by that many", () => {
    const { w, pto } = withEmptyLine();
    const two = { ...w, lines: [...w.lines, { ...pto, row: 6, cells: {} }], emptyRows: [7] };
    const body = saveBody(total(7), two, [anyWrite], CATALOG);
    expect([get(body, "_deleted_row_5"), get(body, "_deleted_row_6"), get(body, "_total_rows")]).toEqual([["4"], ["5"], ["5"]]);
  });

  test("an empty line that gets hours keeps its task", () => {
    const w = week();
    const pto = w.lines.find((l) => l.task === PTO.task)!;
    const only = { ...w, lines: [...w.lines.filter((l) => l !== pto), { ...pto, cells: {} }] };
    const body = saveBody(fields(), only, [anyWrite], CATALOG);
    expect([get(body, `_c2_r${pto.row}`), get(body, `_c8_r${pto.row}`)]).toEqual([[pto.taskId], ["3"]]);
  });

  test("a line this save only partly clears is kept", () => {
    const pto = week().lines.find((l) => l.task === PTO.task)!;
    const [first] = Object.keys(pto.cells);
    const body = saveBody(fields(), week(), [{ ...PTO, date: first, value: null }], CATALOG);
    expect([get(body, `_c2_r${pto.row}`), get(body, `_deleted_row_${pto.row}`)]).toEqual([[pto.taskId], []]);
  });

  test("day values come from the model, not from unsaved typing", () => {
    const typed = fields().map(([k, v]): [string, string] =>
      k === "_c5_r1" ? [k, "9"] : k === "_c9_r5" ? [k, "4"] : k === "_c1_r5" ? [k, "915:483"] : [k, v]);
    const body = saveBody(typed, week(), [], CATALOG);
    expect(get(body, "_c5_r1")).toEqual(["1"]);
    expect(get(body, "_c9_r5")).toEqual([""]);
    expect(get(body, "_c1_r5")).toEqual([":"]);
  });

  test("hours are posted with at most 2 decimals", () => {
    const w: Write = { ...PTO, date: "2026-10-15", value: { hours: 0.1 + 0.2, description: "d", note: "n" } };
    expect(get(saveBody(fields(), week(), [w], CATALOG), "_c8_r2")).toEqual(["0.3"]);
  });

  test("a submit field in the form is refused", () => {
    expect(() => saveBody([...fields(), ["_submit_grid", "1"]], week(), [], CATALOG)).toThrow("refusing to send a submit field");
  });

  test("refuses unknown names", () => {
    const w: Write = { project: "Nope", task: "t", timeType: "Billable", date: "2026-10-16", value: { hours: 1, description: "d", note: "n" } };
    expect(() => saveBody(fields(), week(), [w], CATALOG)).toThrow("not in projects list: Nope");
  });
});

describe("rowsToDelete (what the panel shows), always the rows saveBody deletes", () => {
  const w0 = () => parseModel(JSON.parse(JSON.stringify(model)), true);
  const fieldsAt = (n: number) => (formFieldsJson as [string, string][]).map(([k, v]): [string, string] => [k, k === "_total_rows" ? String(n) : v]);
  const pto = () => w0().lines.find((l) => l.task === "1: PTO [Master Phase]")!;
  const im = () => w0().lines.find((l) => l.taskId === "6150")!;
  const PTOL = { project: "Example Co : Time Off", task: "1: PTO [Master Phase]", timeType: "Non-Billable" };
  const ACME = { project: "Acme Corp : Acme Impl", task: "15: Testing Support [Validate]", timeType: "Billable" };
  const ptoWrite: Write = { ...PTOL, date: "2026-10-15", value: { hours: 3, description: "d", note: "n" } };
  const clearIm = (): Write[] => Object.keys(im().cells).map((date) => ({ project: im().project, task: im().task, timeType: im().timeType, date, value: null }));
  const cases: [string, () => { week: any; writes: Write[] }, number[]][] = [
    ["an empty line, a write elsewhere", () => ({ week: { ...w0(), lines: [...w0().lines, { ...pto(), row: 5, cells: {} }], emptyRows: [6] }, writes: [ptoWrite] }), [5]],
    ["an empty line, nothing else to save (a clean-up Sync)", () => ({ week: { ...w0(), lines: [...w0().lines, { ...pto(), row: 5, cells: {} }], emptyRows: [6] }, writes: [] }), [5]],
    ["a line the save empties", () => ({ week: w0(), writes: clearIm() }), [im().row]],
    ["a line the save empties, and a new line takes its row", () => ({ week: w0(), writes: [...clearIm(), { ...ACME, date: "2026-10-15", value: { hours: 1, description: "d", note: "n" } }] }), []],
    ["a blank row SPP kept", () => ({ week: { ...w0(), emptyRows: [5, 6], taskless: { 5: ":" } }, writes: [ptoWrite] }), [5]],
    ["nothing to delete", () => ({ week: w0(), writes: [ptoWrite] }), []],
  ];
  test.each(cases)("%s", (_, make, want) => {
    const { week, writes } = make();
    expect(rowsToDelete(week, writes)).toEqual(want);
    const body = saveBody(fieldsAt(7), week, writes, CATALOG);
    expect(body.filter(([k]) => k.startsWith("_deleted_row_")).map(([k]) => Number(k.slice(13)))).toEqual(want);
  });
});
