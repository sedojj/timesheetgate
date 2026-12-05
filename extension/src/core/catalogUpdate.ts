// Updating the project list (projects.json) without freezing SPP: which update runs, what is
// known already, and how SPP's answer merges in. Pure; content.ts and the panel use it.
import { buildCatalog } from "./catalog";
import type { Catalog } from "./types";

/** new: only projects the page offers newly (every load, adds only); check: every project's
 *  tasks again (daily); full: everything (first run, ⚙ → Sync now). */
export type Mode = "new" | "check" | "full";
/** Per project ("cust:proj"), per task id: its time type ids. */
export type Known = Record<string, Record<string, string[]>>;
export type PageAnswer = {
  projectOptions: [string, string][]; // [id "cust:proj", name], as the page's select offers them
  tasks: Record<string, [string, string][]>; // looked-up projects: [name, task id]
  timeTypes: Record<string, [string, string][]>; // looked-up tasks: [name, time type id]
};
export type CatalogResult =
  | { catalog: Catalog; added: number; removed: number; changed: boolean; fallback?: string }
  | { skipped: true };

const DAY = 24 * 3600e3;

/** null: no update now — without a list of its own, a "new" would look everything up again,
 *  so after a failed first run nothing runs until the next panel or ⚙ → Sync now. */
export function chooseMode(c: Catalog | null, s: { triedThisPanel: boolean; now: number; forced: boolean }): Mode | null {
  if (s.forced) return "full";
  if (s.triedThisPanel) return c && c.source === "extension" ? "new" : null; // one automatic full/check per panel
  if (!c || c.source !== "extension") return "full";
  if (!c.checked || s.now - Date.parse(c.checked) > DAY) return "check";
  return "new";
}

export function knownOf(c: Catalog): Known {
  return Object.fromEntries(c.projects.map((p) => [p.id,
    Object.fromEntries(p.tasks.map((t) => [t.id, t.time_types.map((n) => c.time_type_ids[n]).filter(Boolean)]))]));
}

/** The same projects, tasks and time types, in any order. */
const sameList = (a: Catalog | null, b: Catalog) => {
  const key = (c: Catalog) => JSON.stringify([[...c.projects].sort((x, y) => (x.id < y.id ? -1 : 1)), Object.entries(c.time_type_ids).sort()]);
  return !!a && key(a) === key(b);
};

export function mergeCatalog(mode: Mode, old: Catalog | null, page: PageAnswer, now: string): { catalog: Catalog; added: number; removed: number; changed: boolean } {
  // SPP answering no tasks for any project (seen with nothing; possible after a logout) must not empty a list that had them.
  const looked = Object.values(page.tasks);
  if (mode !== "new" && looked.length && looked.every((t) => !t.length) && (old?.projects ?? []).some((p) => p.tasks.length))
    throw new Error("SPP answered no tasks for any project; the list is kept");
  const oldIds = new Set((old?.projects ?? []).map((p) => p.id));
  const offered = new Set(page.projectOptions.map(([id]) => id));
  let built: Catalog;
  if (mode === "new" && old) {
    const fresh = page.projectOptions.filter(([id]) => !oldIds.has(id));
    const add = buildCatalog(fresh, page.tasks, page.timeTypes, now);
    built = { ...old, projects: [...old.projects, ...add.projects], time_type_ids: { ...old.time_type_ids, ...add.time_type_ids } };
  } else {
    // check: a kept task's time types come from the old list unless the page looked them up
    const timeTypes = { ...page.timeTypes };
    if (mode === "check" && old)
      for (const p of old.projects) for (const t of p.tasks)
        if (!timeTypes[t.id]) timeTypes[t.id] = t.time_types.map((n) => [n, old.time_type_ids[n]] as [string, string]);
    built = buildCatalog(page.projectOptions, page.tasks, timeTypes, now);
    built.time_type_ids = { ...(old?.time_type_ids ?? {}), ...built.time_type_ids };
  }
  const changed = !sameList(old, built);
  const catalog: Catalog = {
    ...built,
    source: "extension",
    updated: changed || !old ? now : old.updated,
    ...(mode === "new" ? (old?.checked ? { checked: old.checked } : {}) : { checked: now }),
  };
  const added = catalog.projects.filter((p) => !oldIds.has(p.id)).length;
  const removed = mode === "new" ? 0 : [...oldIds].filter((id) => !offered.has(id)).length;
  return { catalog: changed || mode !== "new" ? catalog : old!, added, removed, changed };
}
