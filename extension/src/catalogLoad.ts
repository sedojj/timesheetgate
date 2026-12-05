// The project list update on the SPP page. First our own async requests to find.pl (the same two
// read-only lookups SPP's page makes, recorded 2026-12-05) — no freezing, at most 4 at a time;
// on anything unexpected, SPP's own synchronous functions through page.ts.
import type { Known, Mode, PageAnswer } from "./core/catalogUpdate";
import { pageIds, parseProjectTasks, parseTimeTypes, projectTasksBody, timeTypesBody } from "./core/findpl";

type Pair = [string, string];
export type Progress = { done: number; total: number };
export type Answer = { answer: PageAnswer; fallback?: string } | { skipped: true };

/** Which projects to look up, and per project the tasks whose time types are known already. */
export function lookupsFor(mode: Mode, options: Pair[], known: Known): { projects: string[]; knownTasks: Record<string, string[]> } {
  const projects = options.map(([id]) => id).filter((id) => mode !== "new" || !known[id]);
  const knownTasks = mode === "check"
    ? Object.fromEntries(projects.filter((id) => known[id]).map((id) => [id, Object.keys(known[id])]))
    : {};
  return { projects, knownTasks };
}

/** A runner that starts at most `n` jobs at once. */
export function pool(n: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async <T>(job: () => Promise<T>): Promise<T> => {
    if (running >= n) await new Promise<void>((r) => waiting.push(r));
    running++;
    try {
      return await job();
    } finally {
      running--;
      waiting.shift()?.();
    }
  };
}

class FallbackNeeded extends Error {}

async function asyncLookups(
  ids: { uid: string; userId: string }, projects: string[], knownTasks: Record<string, string[]>,
  onProgress: (p: Progress) => void, fetchFn: typeof fetch, url: string,
): Promise<{ tasks: Record<string, Pair[]>; timeTypes: Record<string, Pair[]> }> {
  const run = pool(4);
  const post = (body: string) => run(async () => {
    const res = await fetchFn(url, { method: "POST", body, credentials: "same-origin", headers: { "Content-Type": "application/x-www-form-urlencoded" } });
    if (!res.ok) throw new FallbackNeeded(`find.pl answered HTTP ${res.status}`);
    return res.text();
  });
  const tasks: Record<string, Pair[]> = {};
  const timeTypes: Record<string, Pair[]> = {};
  let done = 0;
  onProgress({ done, total: projects.length });
  await Promise.all(projects.map(async (id) => {
    const list = parseProjectTasks(await post(projectTasksBody(ids.uid, id.slice(id.indexOf(":") + 1), ids.userId)));
    if (!list) throw new FallbackNeeded("SPP's answer to project_tasks was not a task list");
    tasks[id] = list;
    const known = new Set(knownTasks[id] ?? []);
    await Promise.all(list.filter(([, t]) => !known.has(t)).map(async ([, t]) => {
      const types = parseTimeTypes(await post(timeTypesBody(ids.uid, t)));
      if (!types) throw new FallbackNeeded("SPP's answer to pt_to_timetype was not a time type list");
      timeTypes[t] = types;
    }));
    onProgress({ done: ++done, total: projects.length });
  }));
  return { tasks, timeTypes };
}

export async function loadAnswer(mode: Mode, known: Known, deps: {
  options: Pair[]; href: string; searchUrls: string[]; fetchFn: typeof fetch; onProgress(p: Progress): void;
  pageLookup(projects: string[], knownTasks: Record<string, string[]>): Promise<PageAnswer>;
}): Promise<Answer> {
  if (!deps.options.length) return { skipped: true }; // no project list on this page (e.g. a submitted week)
  const { projects, knownTasks } = lookupsFor(mode, deps.options, known);
  if (!projects.length) return { answer: { projectOptions: deps.options, tasks: {}, timeTypes: {} } };
  const ids = pageIds(deps.href, deps.searchUrls);
  let reason = "the page has no uid or user id";
  if (ids) {
    try {
      const r = await asyncLookups(ids, projects, knownTasks, deps.onProgress, deps.fetchFn, new URL("find.pl", deps.href).href);
      return { answer: { projectOptions: deps.options, ...r } };
    } catch (e) {
      if (!(e instanceof FallbackNeeded)) reason = `find.pl failed: ${(e as Error).message ?? e}`;
      else reason = e.message;
    }
  }
  const page = await deps.pageLookup(projects, knownTasks);
  return { answer: { ...page, projectOptions: deps.options }, fallback: reason };
}
