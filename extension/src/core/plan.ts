// Sync plan, one direction: the local timelog goes to SPP. A cell SPP changed since the last
// Sync (the base) is "sppChanged" and blocks Sync until the agent resolves it (timelog resolve).
// cli/timelog_plan.py mirrors these rules; tests/fixtures/plan-cases.json keeps them equal.
import type { BaseWeek, Catalog, Cell, CellPlan, LocalEntry, Problem, Resolved, SppWeek, Write } from "./types";

const SEP = "\u001f";

export function cellKey(project: string, task: string, timeType: string, date: string): string {
  return [project, task, timeType, date].join(SEP);
}

type Meta = { project: string; task: string; timeType: string; date: string };
const metaOf = (key: string): Meta => {
  const [project, task, timeType, date] = key.split(SEP);
  return { project, task, timeType, date };
};
const lineOf = (m: Meta) => [m.project, m.task, m.timeType].join(SEP);

/** SPP keeps hours with 2 decimals; so do we, to avoid 0.30000000000000004. */
export const round2 = (h: number) => Math.round(h * 100) / 100;

function equal(a: Cell | null, b: Cell | null): boolean {
  if (!a || !b) return a === b;
  return Math.abs(a.hours - b.hours) < 0.005 && a.description.trim() === b.description.trim() && a.note.trim() === b.note.trim();
}

function joinUnique(parts: string[]): string {
  return [...new Set(parts.map((p) => p.trim()).filter(Boolean))].join("; ");
}

function merge(cells: Cell[]): Cell {
  return {
    hours: round2(cells.reduce((s, c) => s + c.hours, 0)),
    description: joinUnique(cells.map((c) => c.description)),
    note: joinUnique(cells.map((c) => c.note)),
  };
}

function group<T>(items: [string, T][]): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const [k, v] of items) m.set(k, [...(m.get(k) ?? []), v]);
  return m;
}

/** Only for cells Sync would write: names that are not in projects.json (when it has projects). */
function catalogProblem(catalog: Catalog | null | undefined, m: Meta): [Problem, string] | null {
  if (!catalog?.projects?.length) return null;
  const project = catalog.projects.find((p) => p.name === m.project);
  const task = project?.tasks.find((t) => t.name === m.task);
  if (!task) return ["unknown_line", "not in your project list"];
  // An older projects.json has no time types per task: the project's then.
  if (!(task.time_types ?? project!.time_types ?? []).includes(m.timeType))
    return ["time_type", `time type ${m.timeType} is not allowed for task ${m.task}`];
  return null;
}

export function plan(
  spp: SppWeek,
  local: LocalEntry[],
  base: BaseWeek | null,
  extra: { resolved?: Resolved; catalog?: Catalog | null } = {},
): CellPlan[] {
  const days = new Set(spp.days);
  // Identical lines count as duplicates only if more than one holds hours: an empty copy has
  // nothing that could be lost or mixed up, so its key works like a single line.
  const withHours = spp.lines.filter((l) => Object.keys(l.cells).length);
  const lineCount = group(withHours.map((l) => [[l.project, l.task, l.timeType].join(SEP), l] as [string, unknown]));
  const dupLines = new Set([...lineCount].filter(([, ls]) => ls.length > 1).map(([k]) => k));

  const sppCells = group(
    spp.lines.flatMap((l) =>
      Object.entries(l.cells).map(([d, c]) => [cellKey(l.project, l.task, l.timeType, d), { hours: c.hours, description: c.description, note: c.note }] as [string, Cell]),
    ),
  );
  const localCells = group(
    local.filter((e) => days.has(e.date)).map((e) => [cellKey(e.project, e.task, e.time_type, e.date), { hours: e.hours, description: e.description, note: e.note }] as [string, Cell]),
  );
  const baseCells = base?.cells ?? {};
  const resolved = extra.resolved ?? {};

  const keys = new Set([...sppCells.keys(), ...localCells.keys(), ...Object.keys(baseCells).filter((k) => days.has(metaOf(k).date))]);
  const plans: CellPlan[] = [...keys].map((key) => {
    const meta = metaOf(key);
    const s = sppCells.has(key) ? merge(sppCells.get(key)!) : null;
    const l = localCells.has(key) ? merge(localCells.get(key)!) : null;
    // A resolve record the user made while SPP still holds that value: it is the new base.
    const b = key in resolved && equal(resolved[key], s) ? resolved[key] : baseCells[key] ?? null;
    let state: CellPlan["state"] = "invalid";
    let problem: [Problem, string] | null = null;
    if (dupLines.has(lineOf(meta))) problem = ["duplicate", "duplicate SPP lines"];
    else if (equal(s, l)) state = "same";
    else if (equal(s, b)) state = "toSpp";
    else state = "sppChanged";
    if (!problem && state === "toSpp" && l) {
      if (!l.description.trim() || !l.note.trim()) problem = ["notes", "description and note are required"];
      else problem = catalogProblem(extra.catalog, meta);
    }
    if (problem) return { key, ...meta, state: "invalid", problem: problem[0], reason: problem[1], spp: s, local: l, base: b };
    return { key, ...meta, state, spp: s, local: l, base: b };
  });
  return plans.sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
}

/** Sync writes exactly the cells going to SPP, with the timelog's value (null clears the cell). */
export function writesOf(plans: CellPlan[]): Write[] {
  return plans
    .filter((p) => p.state === "toSpp")
    .map((p) => ({ project: p.project, task: p.task, timeType: p.timeType, date: p.date, value: p.local }));
}

/** The base after a load: where SPP and the timelog agree, that value is what a Sync would
 *  record; elsewhere the effective base (resolve records included). null = nothing changed. */
export function settle(plans: CellPlan[], base: BaseWeek | null, weekStart: string, now: string): BaseWeek | null {
  const cells: Record<string, Cell> = {};
  for (const p of plans) {
    const c = p.state === "same" ? p.spp : p.base;
    if (c) cells[p.key] = c;
  }
  const old = base?.cells ?? {};
  const keys = new Set([...Object.keys(cells), ...Object.keys(old)]);
  if ([...keys].every((k) => equal(cells[k] ?? null, old[k] ?? null))) return null;
  return { week_start: weekStart, synced_at: base?.synced_at ?? now, cells };
}

/** The SPP side of a week as the base for the next plan. */
export function baseOf(spp: SppWeek, now: string): BaseWeek {
  const cells: Record<string, Cell> = {};
  for (const l of spp.lines)
    for (const [d, c] of Object.entries(l.cells))
      cells[cellKey(l.project, l.task, l.timeType, d)] = { hours: c.hours, description: c.description, note: c.note };
  return { week_start: spp.days[0], synced_at: now, cells };
}
