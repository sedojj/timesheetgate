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
class Stopped extends Error {}
export const IDLE_MS = 30_000; // no answer for this long ends the update

async function asyncLookups(
  ids: { uid: string; userId: string }, projects: string[], knownTasks: Record<string, string[]>,
  onProgress: (p: Progress) => void, fetchFn: typeof fetch, url: string, idleMs: number,
): Promise<{ tasks: Record<string, Pair[]>; timeTypes: Record<string, Pair[]> }> {
  const run = pool(4);
  const stop = new AbortController(); // once one lookup fails, nothing more goes out
  let idle: ReturnType<typeof setTimeout>;
  let onIdle!: (e: Error) => void;
  const stalled = new Promise<never>((_, reject) => { onIdle = reject; });
  const alive = () => {
    clearTimeout(idle);
    idle = setTimeout(() => { stop.abort(); onIdle(new Stopped("loading projects stopped answering")); }, idleMs);
  };
  alive();
  const post = (body: string) => run(async () => {
    if (stop.signal.aborted) throw new Stopped("stopped");
    const res = await fetchFn(url, { method: "POST", body, credentials: "same-origin", signal: stop.signal,
      headers: { "Content-Type": "application/x-www-form-urlencoded" } });
    if (!res.ok) throw new FallbackNeeded(`find.pl answered HTTP ${res.status}`);
    const text = await res.text();
    alive();
    return text;
  });
  const tasks: Record<string, Pair[]> = {};
  const timeTypes: Record<string, Pair[]> = {};
  let done = 0;
  onProgress({ done, total: projects.length });
  const all = Promise.all(projects.map(async (id) => {
    const list = parseProjectTasks(await post(projectTasksBody(ids.uid, id.slice(id.indexOf(":") + 1), ids.userId)));
    if (!list) throw new FallbackNeeded("SPP's answer to project_tasks was not a task list");
    if (!list.every(([, t]) => /^\d+$/.test(t))) throw new FallbackNeeded("a task id is not a number");
    tasks[id] = list;
    const known = new Set(knownTasks[id] ?? []);
    await Promise.all(list.filter(([, t]) => !known.has(t)).map(async ([, t]) => {
      const types = parseTimeTypes(await post(timeTypesBody(ids.uid, t)));
      if (!types) throw new FallbackNeeded("SPP's answer to pt_to_timetype was not a time type list");
      timeTypes[t] = types;
    }));
    if (!stop.signal.aborted) onProgress({ done: ++done, total: projects.length });
  }));
  try {
    await Promise.race([all, stalled]);
  } catch (e) {
    stop.abort(); // the other lookups stop here; their errors no longer matter
    all.catch(() => {});
    throw e;
  } finally {
    clearTimeout(idle!);
  }
  return { tasks, timeTypes };
}

export async function loadAnswer(mode: Mode, known: Known, deps: {
  options: Pair[]; href: string; searchUrls: string[]; fetchFn: typeof fetch; onProgress(p: Progress): void;
  pageLookup(projects: string[], knownTasks: Record<string, string[]>): Promise<PageAnswer>;
  idleMs?: number;
}): Promise<Answer> {
  if (!deps.options.length) return { skipped: true }; // no project list on this page (e.g. a submitted week)
  const { projects, knownTasks } = lookupsFor(mode, deps.options, known);
  if (!projects.length) return { answer: { projectOptions: deps.options, tasks: {}, timeTypes: {} } };
  const ids = pageIds(deps.href, deps.searchUrls);
  let reason = "the page has no uid or user id";
  // Only digits go into a request body, so nothing but the two lookups can ever be sent.
  const digits = (id: string) => /^\d+$/.test(id.slice(id.indexOf(":") + 1));
  if (ids && !projects.every(digits)) reason = "a project id is not a number";
  else if (ids) {
    try {
      const r = await asyncLookups(ids, projects, knownTasks, deps.onProgress, deps.fetchFn, new URL("find.pl", deps.href).href, deps.idleMs ?? IDLE_MS);
      return { answer: { projectOptions: deps.options, ...r } };
    } catch (e) {
      if (e instanceof Stopped) throw new Error(e.message); // a hang: SPP's own functions would hang too
      reason = e instanceof FallbackNeeded ? e.message : `find.pl failed: ${(e as Error).message ?? e}`;
    }
  }
  const page = await deps.pageLookup(projects, knownTasks);
  return { answer: { ...page, projectOptions: deps.options }, fallback: reason };
}
