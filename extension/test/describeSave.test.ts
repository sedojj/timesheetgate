// A short account of one save for the Sync log: rows written, and what SPP's answer shows.
import { expect, test } from "vitest";
import model from "./fixtures/model.json";
import formFieldsJson from "./fixtures/form-fields.json";
import { parseModel } from "../src/core/parseModel";
import { saveBody } from "../src/core/saveBody";
import { describeSave } from "../src/core/describeSave";
import { CATALOG } from "./fixtures/catalog";

const week = () => parseModel(JSON.parse(JSON.stringify(model)), true);

test("names the empty rows, what each new row gets, and SPP's answer", () => {
  const w = { ...week(), emptyRows: [5, 7] };
  const acme = { project: "Acme Corp : Acme Impl", timeType: "Billable", date: "2026-10-16", value: { hours: 1, description: "d", note: "n" } };
  const body = saveBody(formFieldsJson as [string, string][], w, [
    { ...acme, task: "15: Testing Support [Validate]" },
    { ...acme, task: "13: Configuration/Data Loads [Model]", value: { hours: 2, description: "d2", note: "" } },
  ], CATALOG);
  const lines = describeSave(body, w, week(), formFieldsJson as [string, string][]);
  expect(lines[0]).toBe("Before: lines in rows 1, 2, 3, 4; empty rows 5, 7; _total_rows=5, sent 7.");
  expect(lines).toContain('Row 5 (new): 1160:11372 / 259870 / 9; c9=1 note="n".');
  expect(lines).toContain('Row 7 (new): 1160:11372 / 259868 / 9; c9=2 note="".');
  expect(lines[lines.length - 1]).toMatch(/^SPP's answer: lines in rows 1, 2, 3, 4; empty rows 5; 0 error\(s\)\.$/);
});

test("a row the save empties and gives to a new line is logged as reused, with its old task", () => {
  const w = week();
  const im = w.lines.find((l) => l.taskId === "6150")!;
  const [date, c] = Object.entries(im.cells)[0];
  const body = saveBody(formFieldsJson as [string, string][], w, [
    { project: im.project, task: im.task, timeType: im.timeType, date, value: null },
    { project: "Acme Corp : Acme Impl", task: "15: Testing Support [Validate]", timeType: "Billable", date, value: { hours: c.hours, description: "d", note: "n" } },
  ], CATALOG);
  expect(describeSave(body, w, null)).toContain(`Row ${im.row} (reused, was task 6150): 1160:11372 / 259870 / 9; c${c.col}=${c.hours} note="n".`);
});

test("an empty line set back to Select… is logged as removed, with its old task", () => {
  const w = week();
  const pto = w.lines.find((l) => l.taskId === "29869")!;
  const wide = { ...w, lines: [...w.lines, { ...pto, row: 5, cells: {} }], emptyRows: [6] };
  const body = saveBody(formFieldsJson as [string, string][], wide,
    [{ project: pto.project, task: pto.task, timeType: pto.timeType, date: "2026-10-15", value: { hours: 3, description: "d", note: "n" } }], CATALOG);
  expect(describeSave(body, wide, null)).toContain("Row 5 (empty line removed, was task 29869).");
});
