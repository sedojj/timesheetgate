// A short account of one save, for the Sync log: which rows the page had, what each new row
// gets (project / task / time type ids, hours and notes per day column), and what SPP's answer
// shows. Ids and texts the user typed only; no session data.
import type { SppWeek } from "./types";

type Pair = [string, string];

/** pageFields: the form as the page had it, to show its _total_rows next to the one sent. */
export function describeSave(body: Pair[], before: SppWeek, after: SppWeek | null, pageFields: Pair[] = body): string[] {
  const value = (k: string) => body.find(([n]) => n === k)?.[1];
  const lineRows = new Set(before.lines.map((l) => l.row));
  const pageTotal = pageFields.find(([n]) => n === "_total_rows")?.[1] ?? "?";
  const sentTotal = value("_total_rows") ?? "?";
  const out = [
    `Before: lines in rows ${[...lineRows].join(", ") || "none"}; empty rows ${before.emptyRows.join(", ") || "none"}; ` +
      `_total_rows=${pageTotal}${sentTotal !== pageTotal ? `, sent ${sentTotal}` : ""}.`,
  ];
  const rows = new Set<number>();
  for (const [k, v] of body) {
    const m = /^_c1_r(\d+)$/.exec(k);
    if (m && !lineRows.has(Number(m[1])) && v && v !== ":") rows.add(Number(m[1]));
  }
  // Rows that had a line and get another task: a new line in a row this save empties.
  const reused = new Map(before.lines.filter((l) => value(`_c2_r${l.row}`) !== undefined && value(`_c2_r${l.row}`) !== l.taskId)
    .map((l) => [l.row, l.taskId]));
  // Rows the save deletes (SPP's "Delete row"): their project / task fields are left out.
  const removed = new Map(before.lines.filter((l) => value(`_deleted_row_${l.row}`) !== undefined).map((l) => [l.row, `task ${l.taskId}`]));
  for (const r of Object.keys(before.taskless ?? {}).map(Number)) if (value(`_deleted_row_${r}`) !== undefined) removed.set(r, "a blank row");
  for (const row of removed.keys()) reused.delete(row);
  for (const row of [...rows, ...reused.keys(), ...removed.keys()].sort((a, b) => a - b)) {
    if (removed.has(row)) {
      out.push(`Row ${row} (deleted, was ${removed.get(row)}).`);
      continue;
    }
    const days = Object.values(before.dayCols)
      .map((col) => [col, value(`_c${col}_r${row}`)] as const)
      .filter(([, h]) => h)
      .map(([col, h]) => `c${col}=${h} note="${value(`_c${col}_r${row}_dialog_notes`) ?? ""}"`);
    const what = reused.has(row) ? `reused, was task ${reused.get(row)}` : "new";
    out.push(`Row ${row} (${what}): ${value(`_c1_r${row}`)} / ${value(`_c2_r${row}`)} / ${value(`_c3_r${row}`)}; ${days.join(", ") || "no hours"}.`);
  }
  out.push(after
    ? `SPP's answer: lines in rows ${after.lines.map((l) => l.row).join(", ") || "none"}; empty rows ${after.emptyRows.join(", ") || "none"}; ${after.errors.length} error(s).`
    : "SPP's answer: no timesheet.");
  return out;
}
