export type Cell = { hours: number; description: string; note: string };
export type SppCell = Cell & { col: number; origId: number | null };
export type SppLine = {
  row: number;
  projectId: string;
  project: string;
  taskId: string;
  task: string;
  timeTypeId: string;
  timeType: string;
  cells: Record<string, SppCell>; // by ISO date
};
export type SppWeek = {
  timesheetId: number;
  days: string[]; // 7 ISO dates, Sun..Sat
  dayCols: Record<string, number>;
  lines: SppLine[];
  emptyRows: number[]; // rows free for new lines: SPP's draft row, and saved rows without a task
  taskless?: Record<number, string>; // saved rows without a task → their saved project id
  locked: boolean;
  message: string | null;
  errors: string[];
};
export type LocalEntry = {
  id: string;
  date: string;
  project: string;
  task: string;
  time_type: string;
  hours: number;
  description: string;
  note: string;
};
export type BaseWeek = { week_start: string; synced_at: string; cells: Record<string, Cell> };
export type CellState = "same" | "toSpp" | "sppChanged" | "invalid";
/** Why a cell is invalid; the panel turns it into the fix to tell the agent. */
export type Problem = "duplicate" | "notes" | "time_type" | "unknown_line";
/** One week's resolve records (resolved.json): SPP cells the user has seen, by cell key. */
export type Resolved = Record<string, Cell | null>;
export type CellPlan = {
  key: string;
  project: string;
  task: string;
  timeType: string;
  date: string;
  state: CellState;
  problem?: Problem; // set whenever state is "invalid"
  reason?: string;
  spp: Cell | null;
  local: Cell | null;
  base: Cell | null;
};
export type Write = { project: string; task: string; timeType: string; date: string; value: Cell | null };
export type Catalog = {
  updated: string;
  source: "extension";
  projects: {
    name: string;
    id: string;
    time_types: string[];
    tasks: { name: string; id: string; time_types: string[] }[];
  }[];
  time_type_ids: Record<string, string>;
  checked?: string; // ISO time of the last full look-up or daily check (a cheap update leaves it)
};
export type SaveResult = { errors: string[]; message: string | null; week: SppWeek | null; debug?: string[] }; // debug: for the Sync log
