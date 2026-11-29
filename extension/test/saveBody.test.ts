import { describe, expect, test } from "vitest";
import model from "./fixtures/model.json";
import formFieldsJson from "./fixtures/form-fields.json";
import { parseModel } from "../src/core/parseModel";
import { saveBody } from "../src/core/saveBody";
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
