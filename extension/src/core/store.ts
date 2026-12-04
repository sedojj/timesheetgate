// The data folder: same files and rules as cli/timelog_store.py. The panel sends the messages
// the native host used to answer; handle() answers them over a Dir (the folder the user chose).
// The panel never writes entries.csv: people and agents change it through the CLI or by hand.
import { parseCsv } from "./csv";
import { holidaysOf } from "./holidays";
import { meetingsOf } from "./meetings";
import type { LocalEntry, Resolved } from "./types";

export type Dir = {
  /** null when the file does not exist; stamp changes whenever the file changes. */
  read(name: string): Promise<{ text: string; stamp: string } | null>;
  /** Replaces the whole file (never leaves a partial one). */
  write(name: string, text: string): Promise<void>;
};

const DEFAULT_CONFIG = { hours_per_day: 8, workdays: [0, 1, 2, 3, 4], hour_step: 0.5 };

async function readJson(dir: Dir, name: string, fallback: any): Promise<any> {
  const f = await dir.read(name);
  return f ? JSON.parse(f.text) : fallback;
}
const writeJson = (dir: Dir, name: string, data: unknown) => dir.write(name, JSON.stringify(data, null, 2) + "\n");

async function readEntries(dir: Dir): Promise<LocalEntry[]> {
  const f = await dir.read("entries.csv");
  if (!f) return [];
  const [head, ...rows] = parseCsv(f.text);
  return rows.map((r) => {
    const e: any = Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""]));
    return { ...e, hours: Number(e.hours) };
  });
}

function weekRange(start: string): [string, string] {
  const end = new Date(start + "T00:00:00Z");
  end.setUTCDate(end.getUTCDate() + 6);
  return [start, end.toISOString().slice(0, 10)];
}

const readProjects = async (dir: Dir) => ({ updated: null, source: null, projects: [], ...(await readJson(dir, "projects.json", {})) });

/** Changes when the agent changes entries.csv or resolves a conflict (resolved.json). */
async function stamp(dir: Dir): Promise<string> {
  const [entries, resolved] = [await dir.read("entries.csv"), await dir.read("resolved.json")];
  return resolved ? `${entries?.stamp ?? "none"}|${resolved.stamp}` : entries?.stamp ?? "none";
}

const hourStep = async (dir: Dir): Promise<number> => ({ ...DEFAULT_CONFIG, ...(await readJson(dir, "config.json", {})) }).hour_step;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** After each load and each Sync: SPP's copy of the week for agents (spp/<week start>.json),
 *  the base when it changed, and the resolve records the panel has now used. A record the CLI
 *  wrote or changed meanwhile is not one the panel saw, so it stays. */
async function saveLoad(dir: Dir, msg: any): Promise<any> {
  if (!ISO_DATE.test(msg.week_start)) return { ok: false, error: `bad week start: ${msg.week_start}` };
  await writeJson(dir, `spp/${msg.week_start}.json`, msg.snapshot);
  if (msg.base) {
    const state = await readJson(dir, "spp-state.json", {});
    state[String(msg.timesheet_id)] = msg.base;
    await writeJson(dir, "spp-state.json", state);
  }
  const seen: Resolved = msg.seen ?? {};
  if (Object.keys(seen).length) {
    const all = await readJson(dir, "resolved.json", {});
    const week: Resolved = all[msg.week_start] ?? {};
    const left = Object.fromEntries(Object.entries(week).filter(([k, v]) => !(k in seen && JSON.stringify(seen[k]) === JSON.stringify(v))));
    if (Object.keys(left).length !== Object.keys(week).length) {
      if (Object.keys(left).length) all[msg.week_start] = left;
      else delete all[msg.week_start];
      await writeJson(dir, "resolved.json", all);
    }
  }
  return { ok: true, stamp: await stamp(dir) }; // the panel's own write is not a change to reload for
}

/** The panel's Sync steps (see "Show Sync log"); the last 500 lines, for explaining a run.
 *  Appends run one after another: steps come quickly, and each append rewrites the file. */
let logQueue: Promise<void> = Promise.resolve();
function appendLog(dir: Dir, lines: string[]): Promise<void> {
  const run = logQueue.then(async () => {
    const old = (await dir.read("sync-log.txt"))?.text.split("\n").filter(Boolean) ?? [];
    await dir.write("sync-log.txt", [...old, ...lines].slice(-500).join("\n") + "\n");
  });
  logQueue = run.catch(() => {});
  return run;
}

export async function handle(dir: Dir, msg: any): Promise<any> {
  try {
    switch (msg.cmd) {
      case "week": {
        const [lo, hi] = weekRange(msg.start);
        const all = await readEntries(dir);
        const step = await hourStep(dir);
        const calendar = ISO_DATE.test(msg.start) ? await readJson(dir, `calendar/${msg.start}.json`, null) : null;
        const used = await readJson(dir, "calendar/used.json", {});
        return {
          ok: true,
          entries: all.filter((e) => lo <= e.date && e.date <= hi),
          base: (await readJson(dir, "spp-state.json", {}))[String(msg.timesheet_id)] ?? null,
          projects: await readProjects(dir),
          stamp: await stamp(dir),
          aliases: (await readJson(dir, "mapping.json", {})).aliases ?? {},
          holidays: holidaysOf(calendar),
          meetings: meetingsOf(calendar, used, all, step).filter((m) => lo <= m.date && m.date <= hi),
          resolved: (await readJson(dir, "resolved.json", {}))[msg.start] ?? {},
        };
      }
      case "stamp":
        return { ok: true, stamp: await stamp(dir) };
      case "save_load":
        return await saveLoad(dir, msg);
      case "save_calendar": // one file per SPP week: a fetch replaces only its own week
        if (!ISO_DATE.test(msg.week_start)) return { ok: false, error: `bad week start: ${msg.week_start}` };
        await writeJson(dir, `calendar/${msg.week_start}.json`, msg.calendar);
        return { ok: true };
      case "append_log":
        await appendLog(dir, msg.lines);
        return { ok: true };
      case "save_projects":
        await writeJson(dir, "projects.json", msg.catalog);
        return { ok: true };
      default:
        return { ok: false, error: `unknown command: ${msg.cmd}` };
    }
  } catch (e) {
    return { ok: false, error: String((e as Error).message ?? e) }; // reply with the error instead of failing silently
  }
}
