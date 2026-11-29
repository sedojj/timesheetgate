// Turns the page's embedded `oa_model_timesheet` JSON into an SppWeek.
import type { SppCell, SppLine, SppWeek } from "./types";

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'" };

function decode(s: string): string {
  return s.replace(/&(#\d+|#x[0-9a-f]+|\w+);/gi, (m, e: string) => {
    if (ENTITIES[e]) return ENTITIES[e];
    if (e[0] === "#") return String.fromCodePoint(e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return m;
  });
}

function selected(html: string): { id: string; name: string } {
  const m = /<option[^>]*selected="selected"[^>]*value="([^"]*)"[^>]*>([^<]*)/.exec(html);
  return m ? { id: m[1], name: decode(m[2]).trim() } : { id: "", name: "" };
}

function cellPos(name: string): { col: number; row: number } {
  const m = /^_c(\d+)_r(\d+)$/.exec(name);
  if (!m) throw new Error(`unexpected field name: ${name}`);
  return { col: Number(m[1]), row: Number(m[2]) };
}

export function parseModel(model: any, hasSaveButton: boolean): SppWeek {
  const rows: any[] = model.rows ?? [];
  const firstFields: any[] = (rows[0] ?? model.empty_rows?.[0])?.fields ?? [];
  const dayCols: Record<string, number> = {};
  for (const f of firstFields) if (f.type === "day") dayCols[f.date] = cellPos(f.name).col;

  const all: SppLine[] = rows.map((r) => {
    const popups = r.fields.filter((f: any) => f.type === "popup");
    const [project, task, timeType] = popups.map((f: any) => selected(f.html));
    const cells: Record<string, SppCell> = {};
    let row = 0;
    for (const f of r.fields) {
      if (f.type !== "day") continue;
      const pos = cellPos(f.name);
      row = pos.row;
      if (f.value === "" || f.value === null || f.value === undefined || Number(f.value) === 0) continue;
      const data = f.details?.data ?? {};
      cells[f.date] = {
        hours: Number(f.value),
        // SPP sends a text that is only a number (e.g. "2") as a number; everything after expects text.
        description: String(data.description ?? ""),
        note: String(data.notes ?? ""),
        col: pos.col,
        origId: f.orig_id ?? null,
      };
    }
    return {
      row,
      projectId: project.id,
      project: project.name,
      taskId: task.id,
      task: task.name,
      timeTypeId: timeType.id,
      timeType: timeType.name,
      cells,
    };
  });

  // A saved row without a task ("Select...", id 0) is a leftover, not a line: an empty row whose
  // saved project is kept, so the unsaved check does not take it for typing.
  const hasTask = (l: SppLine) => !!l.taskId && l.taskId !== "0";
  const lines = all.filter(hasTask);
  const taskless = Object.fromEntries(all.filter((l) => !hasTask(l)).map((l) => [l.row, l.projectId]));
  const emptyRows: number[] = [...new Set([
    ...all.filter((l) => !hasTask(l)).map((l) => l.row),
    ...(model.empty_rows ?? [])
      .map((r: any) => /_r(\d+)$/.exec(r?.fields?.[0]?.name ?? "")?.[1])
      .filter(Boolean)
      .map(Number),
  ])].sort((a, b) => a - b);
  return {
    timesheetId: model.timesheet_id,
    days: Object.keys(dayCols).sort(),
    dayCols,
    lines,
    emptyRows,
    taskless,
    locked: !hasSaveButton,
    message: model.message?.text ? decode(String(model.message.text).replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "")) : null,
    errors: model.errors ?? [],
  };
}
