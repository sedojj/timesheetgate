// What SPP holds now, as the panel writes it to spp/<week start>.json for agents and the CLI.
import type { Cell, SppWeek } from "./types";

export type SnapshotLine = { project: string; task: string; time_type: string; cells: Record<string, Cell> };
export type Snapshot = {
  timesheet_id: number;
  week_start: string;
  days: string[];
  read_at: string; // when the panel last read SPP
  locked: boolean;
  lines: SnapshotLine[];
};

/** Every SPP line in row order, empty ones too. */
export function snapshotOf(week: SppWeek, now: string): Snapshot {
  return {
    timesheet_id: week.timesheetId,
    week_start: week.days[0],
    days: week.days,
    read_at: now,
    locked: week.locked,
    lines: [...week.lines]
      .sort((a, b) => a.row - b.row)
      .map((l) => ({
        project: l.project,
        task: l.task,
        time_type: l.timeType,
        cells: Object.fromEntries(Object.entries(l.cells).map(([d, c]) => [d, { hours: c.hours, description: c.description, note: c.note }])),
      })),
  };
}
