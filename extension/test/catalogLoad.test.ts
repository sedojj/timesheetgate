// The project list update on the SPP page: our own async find.pl lookups, SPP's own functions
// (page.ts) as the fallback.
import { describe, expect, test, vi } from "vitest";
import { lookupsFor, loadAnswer, pool } from "../src/catalogLoad";
import { projectTasksBody, timeTypesBody } from "../src/core/findpl";

const OPTIONS: [string, string][] = [["1:10", "Acme : One"], ["2:20", "Beta : Two"]];
const HREF = "https://x.example/timesheet.pl?uid=UID;app=ta;timesheet_id=1";
const SEARCH = ["find.pl?uid=UID;action=cp_dynamic_search;projects_with_tasks_user=1000"];
/** A fake find.pl: two tasks per project, one time type per task. */
function findpl(over: Partial<Record<string, string>> = {}) {
  const sent: string[] = [];
  let inFlight = 0, most = 0;
  const fetchFn = vi.fn(async (_url: any, init: any) => {
    sent.push(init.body);
    inFlight++; most = Math.max(most, inFlight);
    await new Promise((r) => setTimeout(r, 1));
    inFlight--;
    const body: string = init.body;
    const proj = /project=(\d+)/.exec(body)?.[1], task = /pt_id=(\w+)/.exec(body)?.[1];
    const text = over[body] ?? (proj ? `[null,["1: A",${proj}1],["2: B",${proj}2]]` : `  o[++i]=['Billable','9'];`);
    return { ok: true, status: 200, text: async () => text } as any;
  });
  return { fetchFn, sent, most: () => most };
}

test("lookupsFor: new asks only unknown projects; check all, keeping known time types; full all", () => {
  const known = { "1:10": { "101": ["9"] } };
  expect(lookupsFor("new", OPTIONS, known)).toEqual({ projects: ["2:20"], knownTasks: {} });
  expect(lookupsFor("check", OPTIONS, known)).toEqual({ projects: ["1:10", "2:20"], knownTasks: { "1:10": ["101"] } });
  expect(lookupsFor("full", OPTIONS, known)).toEqual({ projects: ["1:10", "2:20"], knownTasks: {} });
});

test("pool runs at most n at a time", async () => {
  let now = 0, most = 0;
  const run = pool(4);
  await Promise.all(Array.from({ length: 12 }, () => run(async () => { now++; most = Math.max(most, now); await new Promise((r) => setTimeout(r, 2)); now--; })));
  expect(most).toBe(4);
});

describe("loadAnswer", () => {
  const deps = (f: ReturnType<typeof findpl>, more: object = {}) => ({
    options: OPTIONS, href: HREF, searchUrls: SEARCH, fetchFn: f.fetchFn, onProgress: vi.fn(),
    pageLookup: vi.fn(async () => ({ projectOptions: OPTIONS, tasks: {}, timeTypes: {} })), ...more,
  });

  test("async: the recorded bodies, at most 4 in flight, progress per project", async () => {
    const f = findpl();
    const d = deps(f);
    const r: any = await loadAnswer("full", {}, d);
    expect(f.sent.slice(0, 2)).toEqual([projectTasksBody("UID", "10", "1000"), projectTasksBody("UID", "20", "1000")]);
    expect(f.sent).toContain(timeTypesBody("UID", "101"));
    expect(f.most()).toBeLessThanOrEqual(4);
    expect([r.fallback, r.answer.tasks["2:20"], r.answer.timeTypes["202"]]).toEqual([undefined, [["1: A", "201"], ["2: B", "202"]], [["Billable", "9"]]]);
    expect(d.onProgress.mock.calls.map((c: any[]) => c[0])).toEqual([{ done: 0, total: 2 }, { done: 1, total: 2 }, { done: 2, total: 2 }]);
    expect(d.pageLookup).not.toHaveBeenCalled();
  });

  test("check: time types only for tasks not known yet", async () => {
    const f = findpl();
    await loadAnswer("check", { "1:10": { "101": ["9"], "102": ["9"] }, "2:20": { "201": ["9"], "202": ["9"] } }, deps(f));
    expect(f.sent.filter((b) => b.includes("pt_to_timetype"))).toEqual([]);
  });

  test("a login page instead of an answer: SPP's own functions, and why", async () => {
    const f = findpl({ [projectTasksBody("UID", "10", "1000")]: "<html>Log in</html>" });
    const d = deps(f);
    const r: any = await loadAnswer("full", {}, d);
    expect(d.pageLookup).toHaveBeenCalledWith(["1:10", "2:20"], {});
    expect(r.fallback).toBe("SPP's answer to project_tasks was not a task list");
  });

  test("no uid or user id on the page: SPP's own functions", async () => {
    const d = deps(findpl(), { searchUrls: [] });
    expect(((await loadAnswer("full", {}, d)) as any).fallback).toBe("the page has no uid or user id");
  });

  test("no project list on the page (e.g. a submitted week): skipped", async () => {
    expect(await loadAnswer("new", {}, deps(findpl(), { options: [] }))).toEqual({ skipped: true });
  });

  test("nothing new to look up: no requests", async () => {
    const f = findpl();
    const r: any = await loadAnswer("new", { "1:10": {}, "2:20": {} }, deps(f));
    expect([f.sent, r.answer.projectOptions]).toEqual([[], OPTIONS]);
  });
});

describe("stopping", () => {
  const deps2 = (f: any, more: object = {}) => ({
    options: OPTIONS, href: HREF, searchUrls: SEARCH, fetchFn: f, onProgress: vi.fn(),
    pageLookup: vi.fn(async () => ({ projectOptions: OPTIONS, tasks: {}, timeTypes: {} })), ...more,
  });
  test("after deciding to fall back, no further async request is sent and no progress reported", async () => {
    let sent = 0;
    const fetchFn = vi.fn(async (_u: any, init: any) => {
      sent++;
      await new Promise((r) => setTimeout(r, 2));
      return { ok: true, status: 200, text: async () => (init.body.includes("project=10") ? "<html>Log in</html>" : '[null,["1: A",201],["2: B",202]]') } as any;
    });
    const d = deps2(fetchFn);
    await loadAnswer("full", {}, d);
    const after = sent;
    await new Promise((r) => setTimeout(r, 30));
    expect(sent).toBe(after); // nothing more went out
    expect(d.onProgress.mock.calls.every((c: any[]) => c[0].done === 0)).toBe(true);
  });
  test("a request that never answers ends the update after the idle limit", async () => {
    vi.useFakeTimers();
    try {
      const fetchFn = vi.fn(() => new Promise(() => {}));
      const p = loadAnswer("full", {}, { ...deps2(fetchFn), idleMs: 1000 } as any);
      const caught = p.catch((e) => e);
      await vi.advanceTimersByTimeAsync(1001);
      expect(String(await caught)).toContain("loading projects stopped answering");
    } finally {
      vi.useRealTimers();
    }
  });
});

test("ids that are not digits never go into a request: SPP's own functions instead", async () => {
  const fetchFn = vi.fn();
  const r: any = await loadAnswer("full", {}, { options: [["1:10;action=x", "Odd"]], href: HREF, searchUrls: SEARCH, fetchFn,
    onProgress: vi.fn(), pageLookup: vi.fn(async () => ({ projectOptions: [], tasks: {}, timeTypes: {} })) } as any);
  expect([fetchFn.mock.calls.length, r.fallback]).toEqual([0, "a project id is not a number"]);
});
