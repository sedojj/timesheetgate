// Builds the POST body for the timesheet's own Save: the form's fields, our writes,
// and the per-cell dialog fields the page adds at submit time. Never a submit.
import { round2 } from "./plan";
import type { Catalog, Cell, SppWeek, Write } from "./types";

type Pair = [string, string];
const SEP = "\u001f";

function ids(catalog: Catalog, w: Write): [string, string, string] {
  const project = catalog.projects.find((p) => p.name === w.project);
  if (!project) throw new Error(`not in projects list: ${w.project}`);
  const task = project.tasks.find((t) => t.name === w.task);
  if (!task) throw new Error(`not in projects list: ${w.task}`);
  const timeType = catalog.time_type_ids[w.timeType];
  if (!timeType) throw new Error(`not in projects list: ${w.timeType}`);
  return [project.id, task.id, timeType];
}


const lineKeyOf = (x: { project: string; task: string; timeType: string }) => [x.project, x.task, x.timeType].join(SEP);

/** Which row each line is written to, the rows this save empties, and the spare rows (empty
 *  lines nothing writes to, blank rows SPP kept). Shared by saveBody and rowsToDelete. */
function rowPlan(week: SppWeek, writes: Write[]) {
  // One row per line; of identical lines, the one with hours (empty copies are left alone).
  const lineRow = new Map<string, number>();
  const filled = new Set<string>();
  for (const l of week.lines) {
    const k = [l.project, l.task, l.timeType].join(SEP);
    const hasHours = Object.keys(l.cells).length > 0;
    if (!lineRow.has(k) || (hasHours && !filled.has(k))) lineRow.set(k, l.row);
    if (hasHours) filled.add(k);
  }
  // Rows this save empties: every hour on a line is written empty. SPP turns such a row into an
  // empty copy of a line the same save adds (seen 2026-12-05), so new lines go into these rows
  // first, as you would change the task of a row in SPP's page.
  const emptied = week.lines
    .filter((l) => Object.keys(l.cells).length && lineRow.get(lineKeyOf(l)) === l.row)
    .filter((l) => {
      const mine = writes.filter((w) => lineKeyOf(w) === lineKeyOf(l));
      const cleared = new Set(mine.filter((w) => !w.value).map((w) => w.date));
      return !mine.some((w) => w.value) && Object.keys(l.cells).every((d) => cleared.has(d));
    })
    .map((l) => l.row)
    .sort((a, b) => a - b);
  // Then empty lines nothing writes to and blank rows SPP kept (no task), then the page's draft
  // row(s), then the rows after the last one, as SPP's page does when you type (it adds a draft row
  // and raises _total_rows; see below). Whatever of the first two is left gets deleted.
  const targeted = new Set(writes.map((w) => lineRow.get(lineKeyOf(w))).filter((r): r is number => r !== undefined));
  const spare = [
    ...week.lines.filter((l) => !Object.keys(l.cells).length && !targeted.has(l.row)).map((l) => l.row),
    ...Object.keys(week.taskless ?? {}).map(Number),
  ].sort((a, b) => a - b);
  return { lineRow, emptied, spare };
}

/** The rows a save of these writes deletes: rows it empties and spare rows that no new line takes
 *  (new lines take the emptied rows first, then the spare rows). The panel shows them. */
export function rowsToDelete(week: SppWeek, writes: Write[]): number[] {
  const { lineRow, emptied, spare } = rowPlan(week, writes);
  const newLines = new Set(writes.map(lineKeyOf).filter((k) => !lineRow.has(k))).size;
  return [...emptied, ...spare].slice(newLines).sort((a, b) => a - b);
}

export function saveBody(formFields: Pair[], week: SppWeek, writes: Write[], catalog: Catalog): Pair[] {
  if (formFields.some(([k]) => /submit/i.test(k))) throw new Error("refusing to send a submit field");
  const body: Pair[] = formFields.filter(([k]) => !/^_c\d+_r\d+_dialog_/.test(k)).map(([k, v]) => [k, v]);

  // Grid values come from the page model (what SPP holds), never from inputs the user
  // may have typed into without saving.
  const byRow = new Map(week.lines.map((l) => [l.row, l]));
  const dayCol = new Set(Object.values(week.dayCols));
  for (const pair of body) {
    const m = /^_c(\d+)_r(\d+)$/.exec(pair[0]);
    if (!m) continue;
    const [col, row] = [Number(m[1]), Number(m[2])];
    const line = byRow.get(row);
    if (line) {
      if (col === 1) pair[1] = line.projectId;
      else if (col === 2) pair[1] = line.taskId;
      else if (col === 3) pair[1] = line.timeTypeId;
      else if (dayCol.has(col)) {
        const c = Object.values(line.cells).find((x) => x.col === col);
        pair[1] = c ? String(round2(c.hours)) : "";
      }
    } else if (dayCol.has(col)) pair[1] = "";
    else if (col === 1) pair[1] = ":";
    else if (col === 2) pair[1] = "0";
  }
  const set = (k: string, v: string) => {
    const hit = body.filter((p) => p[0] === k);
    if (hit.length) hit.forEach((p) => (p[1] = v));
    else body.push([k, v]);
  };

  // Final cell values per row/column, starting from what SPP holds.
  const cells = new Map<string, Cell | null>(); // "row,col" → value
  for (const line of week.lines) for (const c of Object.values(line.cells)) cells.set(`${line.row},${c.col}`, c);

  const { lineRow, emptied, spare } = rowPlan(week, writes);
  const keyOf = lineKeyOf;
  const free = [...spare, ...week.emptyRows.filter((r) => !spare.includes(r))];
  let next = Math.max(0, ...week.lines.map((l) => l.row), ...week.emptyRows) + 1;
  // Emptying writes first, so a new line's hours in a reused row are not cleared after them.
  const ordered = [...writes.filter((w) => !w.value), ...writes.filter((w) => w.value)];
  for (const w of ordered) {
    const lineKey = keyOf(w);
    let row = lineRow.get(lineKey);
    if (row === undefined) {
      const [projectId, taskId, timeTypeId] = ids(catalog, w);
      row = emptied.length ? emptied.shift()! : free.length ? free.shift()! : next++;
      lineRow.set(lineKey, row);
      set(`_c1_r${row}`, projectId);
      set(`_c2_r${row}`, taskId);
      set(`_c3_r${row}`, timeTypeId);
      for (const col of Object.values(week.dayCols)) set(`_c${col}_r${row}`, "");
    }
    const col = week.dayCols[w.date];
    if (col === undefined) throw new Error(`date not in this timesheet: ${w.date}`);
    set(`_c${col}_r${row}`, w.value ? String(round2(w.value.hours)) : "");
    cells.set(`${row},${col}`, w.value);
  }
  // Spare rows no new line took are deleted as SPP's "Delete row" does (recorded 2026-12-05):
  // _deleted_row_N = N - 1, without the row's project / task / time type, and _total_rows one lower
  // each. New lines take spare rows first, so a save never both deletes and adds rows past the
  // page's count.
  // Rows this save empties are deleted too, unless a new line took them: left empty, SPP would
  // move the next line with hours up into them and leave an empty copy of it behind.
  const deleted = rowsToDelete(week, writes);
  for (const r of deleted) {
    for (let i = body.length - 1; i >= 0; i--) if (new RegExp(`^_c[123]_r${r}$`).test(body[i][0])) body.splice(i, 1);
    body.push([`_deleted_row_${r}`, String(r - 1)]);
  }

  for (const [pos, c] of cells) {
    if (!c) continue;
    const [row, col] = pos.split(",");
    body.push([`_c${col}_r${row}_dialog_description`, c.description]);
    body.push([`_c${col}_r${row}_dialog_notes`, c.note]);
    // Read-only "time off request" field; the page sends "undefined" for cells it has no value for.
    body.push([`_c${col}_r${row}_dialog_sri`, "undefined"]);
  }
  // SPP reads rows only up to _total_rows; its page raises the count as you type into new rows,
  // so the save must too, or rows past it are ignored (seen 2026-11-27).
  const lastRow = Math.max(0, ...[...lineRow.values()]);
  const total = Number(body.find(([k]) => k === "_total_rows")?.[1] ?? 0);
  if (lastRow > total) set("_total_rows", String(lastRow));
  else if (deleted.length) set("_total_rows", String(total - deleted.length));
  set("_form_has_changed", "1");
  body.push(["_save_grid", "Save"]);
  return body;
}
