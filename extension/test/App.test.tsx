// Side panel behaviour that protects data or a flow the user relies on. Wording and layout
// are left to the eye; jsdom cannot judge them anyway.
import { render } from "preact";
import { act } from "preact/test-utils";
import { describe, expect, test, vi } from "vitest";
import { App, type Api } from "../src/sidepanel/App";
import type { Catalog, LocalEntry, SppLine, SppWeek } from "../src/core/types";
import { CATALOG } from "./fixtures/catalog";

const DAYS = ["2026-10-11", "2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16", "2026-10-17"];
const P = "Acme Corp : Acme Impl", T = "15: Testing Support [Validate]", C = "13: Configuration/Data Loads [Model]", Y = "Billable";
const FRESH: Catalog = { ...CATALOG, source: "extension", updated: new Date().toISOString(), checked: new Date().toISOString() };
/** A catalog as the page would answer it (the content script's PageAnswer). */
const answerOf = (c: Catalog) => ({
  projectOptions: c.projects.map((p) => [p.id, p.name]),
  tasks: Object.fromEntries(c.projects.map((p) => [p.id, p.tasks.map((t) => [t.name, t.id])])),
  timeTypes: Object.fromEntries(c.projects.flatMap((p) => p.tasks.map((t) => [t.id, t.time_types.map((n) => [n, c.time_type_ids[n]])]))),
});
const PTO = { project: "Example Co : Time Off", task: "1: PTO [Master Phase]", time_type: "Non-Billable" };

const line = (task: string, cells: SppLine["cells"] = {}, row = 1): SppLine =>
  ({ row, projectId: "1160:11372", project: P, taskId: "1", task, timeTypeId: "9", timeType: Y, cells });
/** A week with one SPP line (task T) holding `hours` on Monday 12, or no line for null. */
function week(hours: number | null, locked = false): SppWeek {
  return {
    timesheetId: 7, days: DAYS, dayCols: Object.fromEntries(DAYS.map((d, i) => [d, i + 4])),
    lines: hours === null ? [] : [line(T, { "2026-10-12": { hours, description: "d", note: "n", col: 5, origId: 1 } })],
    emptyRows: [2], locked, message: null, errors: [],
  };
}
const entry = (hours: number, more: Partial<LocalEntry> = {}): LocalEntry =>
  ({ id: "e1", date: "2026-10-12", project: P, task: T, time_type: Y, hours, description: "d", note: "n", ...more });

function fakeApi(w: SppWeek | null, entries: LocalEntry[], after?: SppWeek | null, extra: object = {}): any {
  const api: any = {
    stamp: "a", unsavedFlag: false, aliases: {},
    week: vi.fn(async () => w),
    host: vi.fn(async (msg: any) =>
      msg.cmd === "week" ? { ok: true, entries, base: null, projects: FRESH, stamp: "a", aliases: api.aliases, ...extra, ...(api.saved ? { projects: api.saved } : {}) }
      : msg.cmd === "save_projects" ? ((api.saved = msg.catalog), { ok: true }) // stored, as the data folder does
      : msg.cmd === "stamp" ? { ok: true, stamp: api.stamp } : { ok: true }),
    catalog: vi.fn(async () => ({ answer: answerOf(FRESH) })),
    save: vi.fn(async () => ({ errors: [], message: "saved", week: after === undefined ? w : after })),
    reload: vi.fn(async () => {}),
    onTabChange: (cb: () => void) => { api.tabChanged = cb; },
    unsaved: vi.fn(async () => api.unsavedFlag),
    onUnsaved: (cb: (u: boolean) => void) => { api.pushUnsaved = cb; },
    onCatalogProgress: (cb: (p: { done: number; total: number }) => void) => { api.pushProgress = cb; },
  };
  return api;
}

/** What SPP held at the last Sync: `hours` on Monday 12 on line T. */
const lastSyncAt = (hours: number) =>
  ({ base: { week_start: DAYS[0], synced_at: "x", cells: { [[P, T, Y, "2026-10-12"].join("\u001f")]: { hours, description: "d", note: "n" } } } });
const flush = () => new Promise<void>((r) => setTimeout(r, 0));
async function mount(api: Api) {
  const root = document.createElement("div");
  document.body.appendChild(root);
  await act(async () => { render(<App api={api} />, root); });
  await act(flush);
  return root;
}
const $ = (root: HTMLElement, sel: string) => root.querySelector(sel) as HTMLInputElement;
const btn = (root: HTMLElement, text: string) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent === text) as HTMLButtonElement;
const syncBtn = (root: HTMLElement) => root.querySelector("button.sync") as HTMLButtonElement;
const openSettings = (root: HTMLElement) => click($(root, "div.footer button.gear"));
const sheetLog = (root: HTMLElement) => $(root, ".sheet pre.log").textContent!;
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); await flush(); });
const type = (el: HTMLInputElement, v: string) =>
  act(async () => { el.value = v; el.dispatchEvent(new Event("input", { bubbles: true })); });
const pick = (el: HTMLInputElement, v: string) =>
  act(async () => { el.value = v; el.dispatchEvent(new Event("change", { bubbles: true })); });
const leave = (el: Element, to: Element | null = null) =>
  act(async () => { el.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: to })); await flush(); });
const calls = (api: any, cmd: string) => api.host.mock.calls.map((c: any[]) => c[0]).filter((m: any) => m.cmd === cmd);
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(5000); });
async function withClock(fn: () => Promise<void>, now?: Date) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  if (now) vi.setSystemTime(now);
  try { await fn(); } finally { vi.useRealTimers(); }
}

describe("sync", () => {
  test("without a timesheet the panel says so", async () => {
    expect((await mount(fakeApi(null, []))).textContent).toContain("Open a timesheet in SuiteProjects Pro");
  });

  /** What SPP held at the last Sync: `hours` on Monday 12 on line T. */
  const lastSync = (hours: number) =>
    ({ base: { week_start: DAYS[0], synced_at: "x", cells: { [[P, T, Y, "2026-10-12"].join("\u001f")]: { hours, description: "d", note: "n" } } } });

  test("no question when SPP did not change", async () => {
    const api = fakeApi(week(2), [entry(3)], week(3), lastSync(2));
    const root = await mount(api);
    await click(syncBtn(root));
    expect($(root, ".spp-question")).toBeNull();
    expect(api.save.mock.calls[0][0][0].value.hours).toBe(3);
  });

  test("conflict: the button is red with the count and disabled; nothing is written", async () => {
    const api = fakeApi(week(3), [entry(2)], week(2), lastSync(2));
    const root = await mount(api);
    expect($(root, ".cell.sppChanged")).not.toBeNull();
    expect([syncBtn(root).className, syncBtn(root).disabled, syncBtn(root).textContent])
      .toEqual(["sync blocked", true, "⚠ 1 conflict"]);
    await click(syncBtn(root));
    expect(api.save).not.toHaveBeenCalled();
    expect(root.textContent).not.toContain("Keep SPP's");
  });

  test("in sync: green and disabled", async () => {
    const root = await mount(fakeApi(week(2), [entry(2)], undefined, lastSync(2)));
    expect([syncBtn(root).className, syncBtn(root).disabled, syncBtn(root).textContent]).toEqual(["sync same", true, "✓ In sync with SPP"]);
  });

  test("ready: blue, Sync writes exactly the toSpp cells", async () => {
    const api = fakeApi(week(2), [entry(3), entry(1, { id: "e2", task: C })], week(3), lastSync(2));
    const root = await mount(api);
    expect([syncBtn(root).className, syncBtn(root).disabled, syncBtn(root).textContent]).toEqual(["sync ready", false, "← Sync 2 entries to SPP"]);
    await click(syncBtn(root));
    expect(api.save.mock.calls[0][0].map((w: any) => [w.task, w.value.hours])).toEqual([[C, 1], [T, 3]]);
  });

  test("a resolved record from the agent turns a conflict into ready", async () => {
    const KEY = [P, T, Y, "2026-10-12"].join("\u001f");
    const api = fakeApi(week(3), [entry(2)], week(2), { ...lastSync(2), resolved: { [KEY]: { hours: 3, description: "d", note: "n" } } });
    const root = await mount(api);
    expect(syncBtn(root).className).toBe("sync ready");
    await click(syncBtn(root));
    expect(api.save.mock.calls[0][0][0].value.hours).toBe(2);
    expect(calls(api, "save_load").at(-1).seen).toEqual({ [KEY]: { hours: 3, description: "d", note: "n" } });
  });

  test("load sends save_load with SPP's copy, the settled base and the records it saw", async () => {
    const KEY = [P, T, Y, "2026-10-12"].join("\u001f");
    const api = fakeApi(week(3), [entry(3)], undefined, { ...lastSync(2), resolved: { x: null } });
    await mount(api);
    const [m] = calls(api, "save_load");
    expect([m.week_start, m.timesheet_id, m.snapshot.lines[0].cells["2026-10-12"].hours]).toEqual([DAYS[0], 7, 3]);
    expect(m.base.cells).toEqual({ [KEY]: { hours: 3, description: "d", note: "n" } }); // SPP and timelog agree now
    expect(m.seen).toEqual({ x: null });
  });

  test("Sync sends save_load with the saved week's base and no entries", async () => {
    const api = fakeApi(week(null), [entry(3)], week(3));
    const root = await mount(api);
    await click(syncBtn(root));
    expect(api.save.mock.calls[0][0]).toEqual([{ project: P, task: T, timeType: Y, date: "2026-10-12", value: { hours: 3, description: "d", note: "n" } }]);
    const saved = calls(api, "save_load").at(-1);
    expect([saved.timesheet_id, saved.entries]).toEqual([7, undefined]);
    expect(Object.values(saved.base.cells)).toEqual([{ hours: 3, description: "d", note: "n" }]);
    expect(saved.snapshot.lines[0].cells["2026-10-12"].hours).toBe(3);
    expect(api.week).toHaveBeenCalledTimes(2); // load + the check before saving; no read after the reload
    expect($(root, ".cell.same")).not.toBeNull();
    expect(api.reload).toHaveBeenCalled();
  });

  test.each([
    ["SPP reports an error", (api: any) => { api.save = vi.fn(async () => ({ errors: ["1. Notes are required"], message: null, week: null })); }, "Notes are required"],
    ["SPP did not keep the write", (api: any) => { api.save = vi.fn(async () => ({ errors: [], message: null, week: week(null) })); }, "SPP did not keep"],
    ["SPP changed since loading", (api: any) => { api.week = vi.fn().mockResolvedValueOnce(week(null)).mockResolvedValue(week(5)); }, "SPP changed since the panel loaded"],
  ])("no new base is stored when %s", async (_, setup, message) => {
    const api = fakeApi(week(null), [entry(3)]);
    setup(api);
    const root = await mount(api);
    await click(syncBtn(root));
    expect(root.textContent).toContain(message);
    expect(calls(api, "save_load").filter((m: any) => m.base)).toEqual([]);
  });

  test("while the project list updates, Sync keeps its look, is disabled, does nothing, and line 2 says why", async () => {
    const api = fakeApi(week(null), [entry(3)], week(3));
    const root = await mount(api);
    let release!: () => void;
    api.catalog = vi.fn(() => new Promise((r) => { release = () => r({ answer: answerOf(FRESH) }); })); // ⚙ Sync now takes seconds
    await openSettings(root);
    await click(btn(root, "Sync now"));
    await click($(root, ".sheet button.close"));
    expect([syncBtn(root).className, syncBtn(root).disabled]).toEqual(["sync ready busy", true]); // no total yet: the ring spins
    expect($(root, "div.footer p.next").textContent).toBe("Sync waits for the project list update · 0 / 0");
    await act(async () => { syncBtn(root).disabled = false; syncBtn(root).click(); await flush(); }); // even if clicked
    expect(api.save).not.toHaveBeenCalled();
    await act(async () => { release(); await flush(); await flush(); });
    expect(syncBtn(root).className).toBe("sync ready");
  });

  test("locked week: Sync disabled, 🔒, a flatline and why", async () => {
    const api = fakeApi(week(2, true), [entry(3)]);
    const root = await mount(api);
    expect([syncBtn(root).className, syncBtn(root).disabled, syncBtn(root).dataset.icon]).toEqual(["sync neutral locked", true, "🔒"]);
    expect([syncBtn(root).textContent, $(root, "div.footer p.next").textContent]).toEqual(["🔒 Submitted or approved", "Nothing will be written."]);
    expect($(root, "div.footer .heartbeat.flat")).not.toBeNull();
    await click(syncBtn(root));
    expect(api.save).not.toHaveBeenCalled();
  });

  test("a first run looks up the full list in the background: the week shows before it ends, then it is saved", async () => {
    const api = fakeApi(week(2), [entry(2)], undefined, { projects: { updated: null, source: "recording", projects: [] } });
    let release!: () => void;
    api.catalog = vi.fn(() => new Promise((r) => { release = () => r({ answer: answerOf(FRESH) }); }));
    const root = await mount(api);
    expect([api.catalog.mock.calls[0][0], !!$(root, ".cell")]).toEqual(["full", true]); // the week is there already
    expect(calls(api, "save_projects")).toHaveLength(0);
    await act(async () => { release(); await flush(); await flush(); });
    expect(calls(api, "save_projects")[0].catalog.projects.map((p: any) => p.name)).toEqual(FRESH.projects.map((p) => p.name));
  });

  test("a failed update keeps the panel and the list, and says so in ⚙", async () => {
    const api = fakeApi(week(2), [entry(2)], undefined, { projects: { updated: null, source: "recording", projects: [] } });
    api.catalog = vi.fn(async () => { throw new Error("loading projects stopped answering"); });
    const root = await mount(api);
    expect([!!$(root, ".cell.same"), calls(api, "save_projects").length]).toEqual([true, 0]);
    await openSettings(root);
    expect($(root, ".sheet").textContent).toContain("loading projects stopped answering");
  });

  test("a failed first full update is not repeated on reloads (without a list, a cheap one would be a full one)", async () => {
    const api = fakeApi(week(2), [entry(2)], undefined, { projects: { updated: null, source: "recording", projects: [] } });
    api.catalog = vi.fn(async () => { throw new Error("loading projects stopped answering"); });
    await mount(api);
    await act(async () => { api.tabChanged(); await flush(); });
    await act(async () => { api.tabChanged(); await flush(); });
    expect(api.catalog.mock.calls.map((c: any[]) => c[0])).toEqual(["full"]);
  });

  test("a list checked today: each load asks only for new projects; ⚙ → Sync now for everything", async () => {
    const api = fakeApi(week(2), [entry(2)]);
    const root = await mount(api);
    await openSettings(root);
    await click(btn(root, "Sync now"));
    expect(api.catalog.mock.calls.map((c: any[]) => c[0])).toEqual(["new", "full"]);
    expect(Object.keys(api.catalog.mock.calls[0][1])).toEqual(FRESH.projects.map((p) => p.id)); // what is known already
  });

  test("an update that finds a new project saves the list and plans the week with it", async () => {
    const api = fakeApi(week(2), [entry(2)]);
    const more = { ...answerOf(FRESH), projectOptions: [...answerOf(FRESH).projectOptions, ["9:90", "Example Co : New"]], tasks: { "9:90": [["1: Do", "901"]] }, timeTypes: { "901": [["Billable", "9"]] } };
    api.catalog = vi.fn(async () => ({ answer: more }));
    await mount(api);
    await act(async () => { await flush(); await flush(); });
    expect(calls(api, "save_projects")[0].catalog.projects.map((p: any) => p.name)).toContain("Example Co : New");
  });

  test("progress from the page moves line 2 and fills the ring", async () => {
    const api = fakeApi(week(2), [entry(3)], undefined, lastSyncAt(2));
    api.catalog = vi.fn(() => new Promise(() => {})); // still running
    const root = await mount(api);
    await act(async () => { api.pushProgress({ done: 1, total: 4 }); });
    expect($(root, "div.footer p.next").textContent).toBe("Sync waits for the project list update · 1 / 4");
    expect([syncBtn(root).classList.contains("filling"), syncBtn(root).style.getPropertyValue("--p")]).toEqual([true, "0.25"]);
  });

  test("a failed update shows on line 2 too, until an update succeeds", async () => {
    const api = fakeApi(week(2), [entry(2)], undefined, lastSyncAt(2));
    api.catalog = vi.fn(async () => { throw new Error("A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received"); });
    const root = await mount(api);
    await openSettings(root);
    await click(btn(root, "Sync now"));
    await click($(root, ".sheet button.close"));
    expect($(root, "div.footer p.next").textContent).toBe("Project list not updated: the SPP page was left or reloaded");
    api.catalog = vi.fn(async () => ({ answer: answerOf(FRESH) }));
    await openSettings(root);
    await click(btn(root, "Sync now"));
    await click($(root, ".sheet button.close"));
    expect($(root, "div.footer p.next").textContent).not.toContain("Project list not updated");
  });

  test("a cheap update with nothing to look up shows nothing: no flicker", async () => {
    const api = fakeApi(week(2), [entry(3)], undefined, lastSyncAt(2));
    let release!: () => void;
    api.catalog = vi.fn(() => new Promise((r) => { release = () => r({ answer: answerOf(FRESH) }); }));
    const root = await mount(api);
    expect([syncBtn(root).className, $(root, "div.footer p.next").textContent]).toEqual(["sync ready", "Mon 12 · Testing Support: 3 h → SPP"]);
    await act(async () => { release(); await flush(); });
  });

  test("⚙ shows the time of the update just run, also when it found nothing new", async () => {
    const old = { ...FRESH, checked: "2026-12-03T08:00:00Z" };
    const api = fakeApi(week(2), [entry(2)], undefined, { projects: old });
    const root = await mount(api);
    await openSettings(root);
    await click(btn(root, "Sync now"));
    const row = [...root.querySelectorAll(".sheet .row")].find((r) => r.textContent!.startsWith("Project list"))!;
    expect(row.querySelector(".value")!.textContent).not.toContain("3 Dec");
  });

  test("a click on an empty cell closes the popup", async () => {
    const root = await mount(fakeApi(week(2), [entry(2)]));
    await click($(root, "td.cell.same"));
    await click($(root, "td.cell.empty"));
    expect($(root, ".popup")).toBeNull();
  });

  test("Esc closes Settings also when the focus left the sheet", async () => {
    const root = await mount(fakeApi(week(2), [entry(2)]));
    await openSettings(root);
    (document.activeElement as HTMLElement)?.blur();
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect($(root, ".sheet")).toBeNull();
  });

  test("a failed first load says so on the button, not Loading…", async () => {
    const api = fakeApi(week(2), [entry(2)]);
    api.host = vi.fn(async (m: any) => (m.cmd === "week" ? { ok: false, error: "entries.csv: bad row 3" } : { ok: true }));
    const root = await mount(api);
    expect(syncBtn(root).textContent).toBe("Could not load the timesheet");
  });

  test("a skipped update (no project list on the page) does not use up the daily check; Sync now says why", async () => {
    const api = fakeApi(week(2, true), [entry(2)], undefined, { projects: { ...FRESH, checked: undefined } });
    api.catalog = vi.fn(async () => ({ skipped: true }));
    const root = await mount(api);
    await act(async () => { api.tabChanged(); await flush(); });
    expect(api.catalog.mock.calls.map((c: any[]) => c[0])).toEqual(["check", "check"]);
    await openSettings(root);
    await click(btn(root, "Sync now"));
    expect($(root, ".sheet .row .value.error").textContent).toBe("Could not update: this page has no project list — open a week you can edit");
  });

  test("the calendar fetch shows an estimated bar in Settings, as long as the last fetch took", async () => {
    localStorage.setItem("timelog.calendarMs", "5000");
    let done!: () => void;
    const api = fakeApi(week(2), [entry(2)]);
    api.calendar = { url: vi.fn(async () => "https://script.google.com/macros/s/X/exec"), setUrl: vi.fn(),
      fetch: vi.fn(() => new Promise((r) => { done = () => r({ events: [] }); })) };
    const root = await mount(api);
    await openSettings(root);
    const bar = $(root, ".sheet .cal-progress span");
    expect(bar.style.animationDuration).toBe("5000ms");
    await act(async () => { done(); await flush(); });
    expect($(root, ".sheet .cal-progress")).toBeNull();
    expect(Number(localStorage.getItem("timelog.calendarMs"))).toBeLessThan(5000); // this fetch's own time
    localStorage.clear();
  });

  test("a page without the project list (a submitted week) skips the update silently", async () => {
    const api = fakeApi(week(2, true), [entry(2)]);
    api.catalog = vi.fn(async () => ({ skipped: true }));
    const root = await mount(api);
    await openSettings(root);
    expect([calls(api, "save_projects").length, $(root, ".sheet .row .error")]).toEqual([0, null]);
  });
});

describe("footer", () => {
  test("the footer is on the week, the no-timesheet and the setup screen", async () => {
    expect($(await mount(fakeApi(week(2), [entry(2)])), "div.footer button.sync")).not.toBeNull();
    expect($(await mount(fakeApi(null, [])), "div.footer button.sync")).not.toBeNull();
    const api = fakeApi(week(2), [entry(2)]);
    api.folder = { state: vi.fn(async () => "none"), activate: vi.fn(), choose: vi.fn(), name: vi.fn(async () => null) };
    expect($(await mount(api), "div.footer button.sync")).not.toBeNull();
  });

  test("line 2's problem opens that cell also while another cell's popup is open", async () => {
    const KEY = [P, T, Y, "2026-10-12"].join("\u001f");
    const w = week(3);
    w.lines.push(line(C, { "2026-10-13": { hours: 1, description: "d", note: "n", col: 6, origId: 9 } }, 2));
    const root = await mount(fakeApi(w, [entry(2), entry(1, { id: "e9", task: C, date: "2026-10-13" })], undefined,
      { base: { week_start: DAYS[0], synced_at: "x", cells: { [KEY]: { hours: 2, description: "d", note: "n" } } } }));
    await click($(root, "td.cell.same")); // C's cell, in sync
    await click($(root, "div.footer p.next.problem")); // T's conflict
    expect([$(root, "td.cell.selected")?.className, !!$(root, ".popup")]).toEqual(["cell sppChanged selected", true]);
  });

  test("SPP's own page message shows on line 2", async () => {
    const w = { ...week(2), message: "The timesheet was saved." };
    const root = await mount(fakeApi(w, [entry(3)]));
    expect($(root, "div.footer p.next").textContent).toBe("The timesheet was saved.");
  });

  test("the top poll line is gone; the heartbeat is in the footer", async () => {
    const root = await mount(fakeApi(week(2), [entry(2)]));
    expect([$(root, ".ticker"), !!$(root, "div.footer .heartbeat")]).toEqual([null, true]);
  });

  test("a blocked week's first problem on line 2 opens that cell", async () => {
    const KEY = [P, T, Y, "2026-10-12"].join("\u001f");
    const root = await mount(fakeApi(week(3), [entry(2)], undefined,
      { base: { week_start: DAYS[0], synced_at: "x", cells: { [KEY]: { hours: 2, description: "d", note: "n" } } } }));
    await click($(root, "div.footer p.next.problem"));
    expect($(root, "td.cell.selected")).not.toBeNull();
  });
});

describe("grid", () => {
  test("weekends only when they hold hours; empty SPP lines stay, in SPP's order", async () => {
    const w = week(2);
    w.lines = [line("19: Training", {}, 1), { ...w.lines[0], row: 2 }, line(C, {}, 3)];
    const root = await mount(fakeApi(w, [entry(2), entry(1, { id: "e9", task: "8: Governance", date: "2026-10-17" })]));
    const heads = [...root.querySelectorAll("thead th")].map((t) => t.textContent);
    expect(heads.join(" ")).toContain("Sat 17");
    expect(heads.join(" ")).not.toContain("Sun");
    expect([...root.querySelectorAll("td.line b")].map((b) => b.textContent)).toEqual(["19: Training", T, C, "8: Governance"]);
  });

  test("day totals are plain; the week total is green at exactly 40 h", async () => {
    const forty = [8, 8, 8, 8, 8].map((h, i) => entry(h, { id: `w${i}`, date: DAYS[i + 1] }));
    const root = await mount(fakeApi(week(null), forty));
    expect([$(root, "td.week-total").textContent, $(root, "td.week-total").classList.contains("ok")]).toEqual(["Total · 40 h", true]);
    expect(root.querySelector("td.total.ok, td.total.short")).toBeNull();
    const short = await mount(fakeApi(week(null), forty.slice(1)));
    expect([$(short, "td.week-total").textContent, $(short, "td.week-total").classList.contains("ok")]).toEqual(["Total · 32 h", false]);
  });

  test("a cell Sync changes shows its value in a pill; in-sync cells are plain", async () => {
    const root = await mount(fakeApi(week(2), [entry(2), entry(3, { id: "e7", date: "2026-10-13" })]));
    expect([$(root, "td.cell.same .pill"), $(root, "td.cell.toSpp .pill")?.textContent]).toEqual([null, "←3"]);
  });

  test("an empty line and an empty copy of a line show as their own greyed rows; the line with hours does not", async () => {
    const w = week(2);
    w.lines.push({ ...w.lines[0], row: 2, cells: {} }, line(C, {}, 3));
    const root = await mount(fakeApi(w, [entry(2)]));
    const greyed = [...root.querySelectorAll("tr.removing td.line")].map((td) => td.textContent);
    expect(greyed).toEqual([`${T}empty — Sync removes it`, `${C}empty — Sync removes it`]);
    expect(root.querySelectorAll("tr:not(.removing) td.line").length).toBe(1); // the line with hours stays normal
  });

  test("a line whose last hours Sync clears is marked; it is deleted with them", async () => {
    const root = await mount(fakeApi(week(2), [], undefined,
      { base: { week_start: DAYS[0], synced_at: "x", cells: { [[P, T, Y, "2026-10-12"].join("\u001f")]: { hours: 2, description: "d", note: "n" } } } }));
    expect($(root, "tr.removing td.line small").textContent).toBe(`${Y} · Sync clears it and removes the row`);
  });

  test("a holiday header shows its name on hover and does nothing on click", async () => {
    const TUE = { date: "2026-10-13", title: "Struggle for Freedom and Democracy Day", country: "CZ", flag: "🇨🇿" };
    const root = await mount(fakeApi(week(2), [entry(2)], undefined, { holidays: [TUE] }));
    const th = $(root, "th.holiday");
    expect([th.textContent, th.getAttribute("title")]).toEqual(["Tue 13 🇨🇿🎉", `Public holiday CZ: ${TUE.title}`]);
    await click(th);
    expect([$(root, ".day-view"), $(root, ".popup")]).toEqual([null, null]);
  });

  test("no legend: the cell colours and the Sync button say it", async () => {
    const root = await mount(fakeApi(week(2), [entry(3)]));
    expect([$(root, ".legend"), root.textContent!.includes("What Sync will do")]).toEqual([null, false]);
  });

  test("rows are always grouped by project", async () => {
    const w = week(2);
    w.lines.push({ ...line("1: Internal meeting", {}, 2), project: "Example Co : Admin" });
    const root = await mount(fakeApi(w, [entry(2)]));
    expect([...root.querySelectorAll("tr.group .project")].map((r) => r.textContent)).toEqual([P, "Example Co : Admin"]);
    await click(btn(root, "⚙"));
    expect($(root, ".settings").textContent).not.toContain("Group by project"); // that option is gone
  });
});

describe("live updates", () => {
  test("reloads when entries.csv or the SPP tab changes", () =>
    withClock(async () => {
      const api = fakeApi(week(2), [entry(3)]);
      await mount(api);
      await tick();
      expect(api.week).toHaveBeenCalledTimes(1); // nothing changed
      api.stamp = "b";
      await tick();
      expect(api.week).toHaveBeenCalledTimes(2);
      await act(async () => { api.tabChanged(); await flush(); });
      expect(api.week).toHaveBeenCalledTimes(3);
    }));

  test("unsaved typing in SPP blocks Sync at once, while polled, and right before Sync", () =>
    withClock(async () => {
      const api = fakeApi(week(null), [entry(3)]);
      const root = await mount(api);
      await act(async () => { api.pushUnsaved(true); });
      expect([syncBtn(root).disabled, !!$(root, "div.footer .heartbeat.flat")]).toEqual([true, true]); // nothing syncs: a flatline
      await act(async () => { api.pushUnsaved(false); });
      api.unsavedFlag = true;
      await tick();
      expect(syncBtn(root).disabled).toBe(true);
      api.unsavedFlag = false;
      await tick();
      api.unsavedFlag = true; // typed between the last check and the click
      await click(syncBtn(root));
      expect(api.save).not.toHaveBeenCalled();
    }));
});

describe("data folder", () => {
  /** Folder access as Chrome reports it; activate() answers like requestPermission after a click. */
  function withFolder(api: any, state: string, after = "granted") {
    api.folder = {
      state: vi.fn(async () => state),
      activate: vi.fn(async () => (state = after)),
      choose: vi.fn(async () => ((state = "granted"), "Timesheetgate")),
      name: vi.fn(async () => (state === "none" ? null : "Timesheetgate")),
    };
    return api;
  }

  test("without a folder: a big ⚙ opens Settings, Choose… picks the folder, then the week loads", async () => {
    const api = withFolder(fakeApi(week(2), [entry(2)]), "none");
    const root = await mount(api);
    expect(calls(api, "week")).toHaveLength(0);
    expect($(root, ".setup").textContent).toContain("Set up Timesheetgate");
    expect([syncBtn(root).textContent, syncBtn(root).dataset.icon, $(root, "div.footer p.next").textContent])
      .toEqual(["Set up first", "⚙", "⚙ → Data → Folder → Choose…"]);
    await click($(root, "button.setup-gear"));
    await click(btn(root, "Choose…"));
    expect(api.folder.choose).toHaveBeenCalled();
    expect($(root, ".cell.same")).not.toBeNull();
  });

  test("a stored folder loads on the first click anywhere, not before", async () => {
    const api = withFolder(fakeApi(week(2), [entry(2)]), "prompt");
    const root = await mount(api);
    expect(root.textContent).toContain("Click anywhere to load your timesheet file");
    expect(calls(api, "week")).toHaveLength(0);
    await click(root.querySelector("p")!);
    expect(api.folder.activate).toHaveBeenCalledTimes(1);
    expect($(root, ".cell.same")).not.toBeNull();
    expect(root.textContent).not.toContain("Click anywhere");
  });

  test("refused access says so and offers another folder", async () => {
    const api = withFolder(fakeApi(week(2), [entry(2)]), "prompt", "denied");
    const root = await mount(api);
    await click(root.querySelector("p")!);
    expect(calls(api, "week")).toHaveLength(0);
    expect($(root, ".setup").textContent).toContain("Chrome did not allow access to the folder");
    await click($(root, "button.setup-gear"));
    await click(btn(root, "Change…"));
    expect($(root, ".cell.same")).not.toBeNull();
  });

  test("Settings shows the folder, changes it, and syncs the project list", async () => {
    const api = withFolder(fakeApi(week(2), [entry(2)]), "granted");
    const root = await mount(api);
    await openSettings(root);
    expect($(root, ".sheet").textContent).toContain("Timesheetgate");
    const loads = calls(api, "week").length;
    await click(btn(root, "Change…"));
    expect(api.folder.choose).toHaveBeenCalled();
    expect(calls(api, "week").length).toBe(loads + 1);
    await click(btn(root, "Sync now"));
    expect(calls(api, "save_projects")).toHaveLength(1);
  });

  test("the sheet closes with ✕, Esc and a click outside", async () => {
    const root = await mount(fakeApi(week(2), [entry(2)]));
    for (const close of [
      () => click($(root, ".sheet button.close")),
      () => act(async () => { $(root, ".sheet").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); }),
      () => click($(root, ".overlay")),
    ]) {
      await openSettings(root);
      expect($(root, ".sheet")).not.toBeNull();
      await close();
      expect($(root, ".sheet")).toBeNull();
    }
  });

  test("opening ⚙ closes a cell popup (a click elsewhere); Esc then closes the sheet", async () => {
    const root = await mount(fakeApi(week(2), [entry(2)]));
    await click($(root, "td.cell.same"));
    expect($(root, "td.cell.selected")).not.toBeNull();
    await openSettings(root);
    expect([!!$(root, ".sheet"), $(root, "td.cell.selected")]).toEqual([true, null]);
    await act(async () => { $(root, ".sheet").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect($(root, ".sheet")).toBeNull();
  });

  test("the Project list row shows the update's progress with a bar, then a summary", async () => {
    const api = fakeApi(week(2), [entry(2)]);
    const root = await mount(api);
    let release!: () => void;
    const more = { ...answerOf(FRESH), projectOptions: [...answerOf(FRESH).projectOptions, ["9:90", "Example Co : New"]], tasks: { "9:90": [["1: Do", "901"]] }, timeTypes: { "901": [["Billable", "9"]] } };
    api.catalog = vi.fn(async () => ({ answer: more })) // the cheap update after the reload answers at once
      .mockImplementationOnce(() => new Promise((r) => { release = () => r({ answer: more }); }));
    await openSettings(root);
    await click(btn(root, "Sync now"));
    await act(async () => { api.pushProgress({ done: 1, total: 3 }); });
    const row = () => [...root.querySelectorAll(".sheet .row")].find((r) => r.textContent!.startsWith("Project list")) as HTMLElement;
    expect(row().querySelector(".value")!.textContent).toBe("Updating · 1 / 3 projects");
    expect([(row().querySelector(".bar-progress span") as HTMLElement).style.width, btn(root, "Sync now").disabled]).toEqual(["33%", true]);
    await act(async () => { release(); await flush(); await flush(); });
    expect(row().querySelector(".value")!.textContent).toMatch(/^updated .+ · 1 new, 0 removed$/);
  });

  test("a failed update shows its reason in the Project list row", async () => {
    const api = fakeApi(week(2), [entry(2)]);
    api.catalog = vi.fn(async () => { throw new Error("loading projects stopped answering"); });
    const root = await mount(api);
    await openSettings(root);
    await click(btn(root, "Sync now"));
    expect($(root, ".sheet .row .value.error").textContent).toBe("Could not update: loading projects stopped answering");
  });

  test("the sheet stays open while a load finishes and shows the new project list time", async () => {
    const api = fakeApi(week(2), [entry(2)]);
    const root = await mount(api);
    let release!: () => void;
    api.catalog = vi.fn(() => new Promise((r) => { release = () => r({ answer: answerOf(FRESH) }); }));
    await openSettings(root);
    await click(btn(root, "Sync now"));
    await act(async () => { release(); await flush(); await flush(); });
    expect($(root, ".sheet")).not.toBeNull();
    expect($(root, ".sheet").textContent).not.toContain("updated never");
  });

  /** Chrome drops the grant a few seconds after the click (a side panel is not a tab). */
  function loseAccess(api: any) {
    const answer = api.host.getMockImplementation();
    api.lost = 0; // how many host calls still find no access
    api.host.mockImplementation(async (m: any) =>
      api.lost > 0 && m.cmd !== "append_log" // the Sync log may fail silently; count the real writes
        ? (api.lost--, { ok: false, needs_click: true, error: "Click in the panel to load your timesheet file." }) : answer(m));
  }

  test("access lost while idle: the grid stays, the bar asks for a click, the click reloads", () =>
    withClock(async () => {
      const api = withFolder(fakeApi(week(2), [entry(2)]), "granted");
      loseAccess(api);
      const root = await mount(api);
      api.lost = 1;
      await tick();
      expect(root.textContent).toContain("Click anywhere to load your timesheet file");
      expect($(root, ".cell.same")).not.toBeNull();
      expect(root.querySelectorAll(".error")).toHaveLength(0);
      expect($(root, "div.footer .heartbeat.flat")).not.toBeNull(); // not watching entries.csv: a flatline
      const loads = calls(api, "week").length;
      await click($(root, ".bar"));
      expect(api.folder.activate).toHaveBeenCalled();
      expect(calls(api, "week").length).toBe(loads + 1);
      expect(root.textContent).not.toContain("Click anywhere");
      expect($(root, "div.footer .heartbeat.flat")).toBeNull();
    }));

  test("Keep access opens the panel in a tab, where Chrome offers 'Allow on every visit'", async () => {
    const api = withFolder(fakeApi(week(2), [entry(2)]), "prompt");
    api.openTab = vi.fn();
    const root = await mount(api);
    await click(btn(root, "Keep access"));
    expect(api.openTab).toHaveBeenCalled();
  });

  test("access lost during Sync: after SPP saved, the click stores the base with the same write", async () => {
    const api = withFolder(fakeApi(week(null), [entry(3)], week(3)), "granted");
    loseAccess(api);
    const root = await mount(api);
    api.lost = 1;
    await click(syncBtn(root));
    expect(api.save).toHaveBeenCalledTimes(1);
    expect(root.textContent).toContain("Click anywhere");
    expect(syncBtn(root).disabled).toBe(true);
    expect($(root, "div.footer p.next").textContent).toBe("Saved to SPP. Click anywhere to finish the Sync record in your folder.");
    expect(syncBtn(root).classList.contains("busy")).toBe(false); // waiting for you, not working
    await click($(root, ".bar"));
    const [first, second] = calls(api, "save_load").filter((m: any) => m.base);
    expect(second).toEqual(first);
    expect(api.save).toHaveBeenCalledTimes(1);
    expect($(root, ".cell.same")).not.toBeNull();
    expect(syncBtn(root).textContent).toBe("✓ In sync with SPP"); // the green button is the confirmation
  });
});

describe("calendar", () => {
  const CAL = { generated: "x", start: "a", end: "b", events: [{ id: "m1" }, { id: "m2" }] };
  function withCalendar(api: any, url: string | null = "https://script.google.com/macros/s/X/exec") {
    api.calendar = {
      url: vi.fn(async () => url),
      setUrl: vi.fn(async (u: string) => { url = u; }),
      fetch: vi.fn(async () => CAL),
    };
    return api;
  }
  const local = (d: string) => new Date(d + "T00:00:00");

  test("on open: fetches the open timesheet's week once and saves it as calendar/<Sunday>.json", async () => {
    const api = withCalendar(fakeApi(week(2), [entry(2)]));
    const root = await mount(api);
    expect(api.calendar.fetch).toHaveBeenCalledWith("https://script.google.com/macros/s/X/exec", local("2026-10-11"), local("2026-10-18"));
    expect(calls(api, "save_calendar")).toEqual([{ cmd: "save_calendar", week_start: "2026-10-11", calendar: CAL }]);
    await act(async () => { api.tabChanged(); await flush(); });
    expect(api.calendar.fetch).toHaveBeenCalledTimes(1); // automatic reloads do not fetch again
    await openSettings(root);
    expect($(root, ".sheet").textContent).toContain("2 meetings"); // in ⚙ → Calendar → Last fetch
  });

  test("without a timesheet open it fetches the current week", () =>
    withClock(async () => {
      const api = withCalendar(fakeApi(null, []));
      const root = await mount(api);
      expect(api.calendar.fetch.mock.calls[0].slice(1)).toEqual([local("2026-11-08"), local("2026-11-15")]);
      expect(calls(api, "save_calendar")[0].week_start).toBe("2026-11-08");
      await openSettings(root);
      expect(btn(root, "Refresh")).not.toBeUndefined();
    }, new Date("2026-11-12T10:00:00")));

  test("no address: nothing is fetched; saving one in Settings stores it and fetches", async () => {
    const api = withCalendar(fakeApi(week(2), [entry(2)]), null);
    const root = await mount(api);
    expect(api.calendar.fetch).not.toHaveBeenCalled();
    await openSettings(root);
    expect(btn(root, "Refresh")).toBeUndefined(); // nothing to refresh yet
    await type($(root, "input[name=calendar_url]"), " https://script.google.com/macros/s/Y/exec ");
    await click(btn(root, "Save"));
    expect(api.calendar.setUrl).toHaveBeenCalledWith("https://script.google.com/macros/s/Y/exec");
    expect(api.calendar.fetch.mock.calls[0][0]).toBe("https://script.google.com/macros/s/Y/exec");
  });

  test("Refresh in Settings fetches again; a failure shows in Last fetch and the grid stays", async () => {
    const api = withCalendar(fakeApi(week(2), [entry(2)]));
    const root = await mount(api);
    api.calendar.fetch = vi.fn(async () => { throw new Error("Google did not return the calendar"); });
    await openSettings(root);
    await click(btn(root, "Refresh"));
    expect(api.calendar.fetch).toHaveBeenCalledTimes(1);
    expect($(root, ".sheet").textContent).toContain("Google did not return the calendar");
    expect($(root, ".cell.same")).not.toBeNull();
    expect(calls(api, "save_calendar")).toHaveLength(1); // only the first, successful fetch
  });
});

describe("read-only", () => {
  const dayHead = (root: HTMLElement, text: string) => [...root.querySelectorAll("thead th")].find((t) => t.textContent!.startsWith(text)) as HTMLElement;
  const KEY = [P, T, Y, "2026-10-12"].join("\u001f");

  test("the panel has no editing controls", async () => {
    const api = fakeApi(week(3), [entry(2)]);
    api.aliases = { pto: PTO };
    const root = await mount(api);
    await click($(root, ".cell.sppChanged"));
    expect($(root, ".popup input, .popup textarea, .popup select, .popup button")).toBeNull();
    expect(root.querySelectorAll("input").length).toBe(0); // ⚙ closed: nothing to type into
    for (const gone of ["Enter PTO", "+ Add project", "+", "Add", "Remove entry", "Restore SPP"]) expect(btn(root, gone)).toBeUndefined();
    expect([...calls(api, "set_cell"), ...calls(api, "save_week")]).toEqual([]);
  });

  test("clicking a cell opens its popup; a click elsewhere, Esc or clicking it again closes it", async () => {
    const root = await mount(fakeApi(week(2), [entry(2)]));
    const cellEl = () => $(root, "td.cell.same");
    for (const close of [
      () => click($(root, "td.week-total")),
      () => act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); }),
      () => click(cellEl()),
    ]) {
      await click(cellEl());
      expect($(root, ".popup .entry").textContent).toBe("2 h · d · n");
      await close();
      expect($(root, ".popup")).toBeNull();
    }
  });

  test("cell details show hours, description and note — no sync status, no value dump", async () => {
    const root = await mount(fakeApi(week(null), [entry(2, { description: "Workshop prep", note: "Agenda and slides" })]));
    await click($(root, ".cell.toSpp"));
    const box = $(root, ".cell-details");
    expect([...box.querySelectorAll(".entry")].map((e) => e.textContent)).toEqual(["2 h · Workshop prep · Agenda and slides"]);
    expect(box.textContent).not.toContain(P); // the grid's row and column already say which cell
    expect(box.textContent).not.toContain("Sync status");
    expect(box.querySelector("details")).toBeNull();
  });

  test("a conflict shows the timelog's entry and what SPP holds", async () => {
    const root = await mount(fakeApi(week(3), [entry(2, { description: "Mine", note: "my note" })], undefined,
      { base: { week_start: DAYS[0], synced_at: "x", cells: { [KEY]: { hours: 2, description: "Mine", note: "my note" } } } }));
    await click($(root, ".cell.sppChanged"));
    expect([...root.querySelectorAll(".cell-details .entry")].map((e) => e.textContent)).toEqual(["Timelog 2 h · Mine · my note", "SPP 3 h · d · n"]);
  });

  test("hours only in SPP: the details say the timelog has none", async () => {
    const root = await mount(fakeApi(week(8), []));
    await click($(root, ".cell.sppChanged"));
    expect([...root.querySelectorAll(".cell-details .entry")].map((e) => e.textContent)).toEqual(["Timelog none", "SPP 8 h · d · n"]);
  });

  test("a blocked cell shows what to tell the agent", async () => {
    const root = await mount(fakeApi(week(3), [entry(2)], undefined,
      { base: { week_start: DAYS[0], synced_at: "x", cells: { [KEY]: { hours: 2, description: "d", note: "n" } } } }));
    await click($(root, ".cell.sppChanged"));
    expect($(root, ".cell-details .hint").textContent).toContain("timelog spp --week 2026-10-11");
  });

  test("an invalid cell shows the fix command with its entry id", async () => {
    const root = await mount(fakeApi(week(null), [entry(2, { id: "ab12cd34", note: "" })]));
    await click($(root, ".cell.invalid"));
    expect($(root, ".cell-details .hint code").textContent).toBe('timelog edit ab12cd34 --description "…" --note "…"');
  });
});

describe("calendar and grid", () => {
  test("a week's first calendar fetch shows its holidays without waiting for another reload", async () => {
    const TUE = { date: "2026-10-13", title: "Struggle for Freedom and Democracy Day", country: "CZ", flag: "🇨🇿" };
    const extra: any = { holidays: [] }; // the calendar file does not exist yet when the grid loads
    const api = fakeApi(week(2), [entry(2)], undefined, extra);
    api.calendar = {
      url: vi.fn(async () => "https://script.google.com/macros/s/X/exec"),
      setUrl: vi.fn(),
      // Google takes seconds: the fetch ends after the grid has loaded; then the file has the holiday.
      fetch: vi.fn(() => new Promise((resolve) => { done = () => { extra.holidays = [TUE]; resolve({ events: [] }); }; })),
    };
    let done = () => {};
    const root = await mount(api);
    expect(root.querySelector("th.holiday")).toBeNull();
    await act(async () => { done(); await flush(); await flush(); });
    expect(root.querySelector("th.holiday")?.textContent).toBe("Tue 13 🇨🇿🎉");
  });
});

describe("opening another timesheet", () => {
  const NEXT = ["2026-10-18", "2026-10-19", "2026-10-20", "2026-10-21", "2026-10-22", "2026-10-23", "2026-10-24"];
  /** The following week's timesheet, empty. */
  const nextWeek = (): SppWeek => ({ ...week(null), timesheetId: 8, days: NEXT, dayCols: Object.fromEntries(NEXT.map((d, i) => [d, i + 4])) });
  const open = (api: any, w: SppWeek) => act(async () => { api.week = vi.fn(async () => w); api.tabChanged(); await flush(); await flush(); });
  const dayHead = (root: HTMLElement, text: string) => [...root.querySelectorAll("thead th")].find((t) => t.textContent!.startsWith(text)) as HTMLElement;
  const localIso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

  test("closes the open cell", async () => {
    const api = fakeApi(week(2), [entry(2)]);
    const root = await mount(api);
    await click($(root, ".cell.same"));
    await open(api, nextWeek());
    expect($(root, ".cell-details")).toBeNull();
  });

  test("the same timesheet reloading keeps the open cell", async () => {
    const api = fakeApi(week(2), [entry(2)]);
    const root = await mount(api);
    await click($(root, "td.cell.same"));
    await open(api, week(2));
    expect($(root, ".popup")).not.toBeNull();
  });

  const withFetch = (api: any) => {
    api.calendar = { url: vi.fn(async () => "https://script.google.com/macros/s/X/exec"), setUrl: vi.fn(),
      fetch: vi.fn(async () => ({ events: [] })) };
    return api;
  };
  const fetched = (api: any) => api.calendar.fetch.mock.calls.map((c: any[]) => localIso(c[1]));
  const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const HOUR = 3600e3;

  test("another week's timesheet fetches its week; back and forth within the hour does not", () =>
    withClock(async () => {
      const api = withFetch(fakeApi(week(2), [entry(2)]));
      await mount(api);
      await open(api, nextWeek());
      await open(api, week(2));
      await open(api, nextWeek());
      expect(fetched(api)).toEqual(["2026-10-11", "2026-10-18"]);
      await later(HOUR);
      await open(api, week(2)); // an hour later: that week is fetched again
      expect(fetched(api).filter((w: string) => w === "2026-10-11")).toHaveLength(2);
    }));

  test("left open, the week on screen is fetched again once an hour", () =>
    withClock(async () => {
      const api = withFetch(fakeApi(week(2), [entry(2)]));
      await mount(api);
      await later(HOUR - 60e3);
      expect(fetched(api)).toEqual(["2026-10-11"]);
      await later(2 * 60e3);
      expect(fetched(api)).toEqual(["2026-10-11", "2026-10-11"]);
    }));
});

describe("removing empty rows", () => {
  test("a week whose hours are in sync but with an empty line: Sync removes it with no writes", async () => {
    const w = week(2);
    w.lines.push(line(C, {}, 2));
    const api = fakeApi(w, [entry(2)], week(2), lastSyncAt(2));
    const root = await mount(api);
    expect([syncBtn(root).textContent, syncBtn(root).disabled]).toEqual(["← Sync: remove 1 empty row", false]);
    await click(syncBtn(root));
    expect(api.save.mock.calls[0][0]).toEqual([]);
    expect(syncBtn(root).textContent).toBe("✓ In sync with SPP");
    await openSettings(root);
    expect(sheetLog(root)).toContain("Saved: SPP kept 0 cell(s), 1 empty row(s) deleted.");
  });

  test("an empty row SPP still shows after the save is not logged as deleted", async () => {
    const w = week(2);
    w.lines.push(line(C, {}, 2));
    const api = fakeApi(w, [entry(2)], w, lastSyncAt(2)); // SPP answers with the row still there
    const root = await mount(api);
    await click(syncBtn(root));
    await openSettings(root);
    expect(sheetLog(root)).toContain("SPP still shows 1 empty row(s).");
  });
});

describe("new lines in one Sync", () => {
  const G = "8: Governance";
  test("three new lines and one draft row in SPP: one save carries them all", async () => {
    // G is a task of P in the project list, so its new line is not "not in your project list".
    const projects = { ...FRESH, projects: FRESH.projects.map((x) => (x.name === P ? { ...x, tasks: [...x.tasks, { name: G, id: "259999", time_types: [Y] }] } : x)) };
    const api = fakeApi(week(null), [entry(1, { id: "a", task: T }), entry(1, { id: "b", task: C }), entry(1, { id: "c", task: G })], undefined, { projects });
    api.save = vi.fn(async (writes: any[]) => {
      const w = week(null);
      w.lines = writes.map((x, i) => line(x.task, { [x.date]: { ...x.value, col: 5, origId: i } }, i + 1));
      return { errors: [], message: "saved", week: w };
    });
    const root = await mount(api);
    await click(syncBtn(root));
    expect(api.save).toHaveBeenCalledTimes(1);
    expect(api.save.mock.calls[0][0].map((w: any) => w.task).sort()).toEqual([C, T, G].sort());
    expect(root.textContent).not.toContain("Sync again");
    expect(syncBtn(root).textContent).toBe("✓ In sync with SPP");
  });
});

describe("Sync log", () => {
  test("the Sync log is in Settings, with Copy", async () => {
    const api = fakeApi(week(null), [entry(1, { id: "a", task: T }), entry(1, { id: "b", task: C })]);
    api.save = vi.fn(async (writes: any[]) => {
      const w = week(null);
      w.lines = writes.map((x, i) => line(x.task, { [x.date]: { ...x.value, col: 5, origId: i } }, i + 1));
      return { errors: [], message: "saved", week: w };
    });
    const root = await mount(api);
    expect($(root, ".sync-log, input[name=show_log]")).toBeNull(); // not on the main screen any more
    await click(syncBtn(root));
    await openSettings(root);
    const log = sheetLog(root);
    expect(log).toContain("Sync: 2 cell(s) to save, 2 new line(s), 1 empty row(s) in SPP");
    expect(log).toContain("Saved: SPP kept 2 cell(s)");
    expect(btn(root, "Copy")?.disabled).toBe(false);
  });
});

describe("Sync log: why a Sync stopped", () => {
  test.each([
    ["unsaved changes in SPP, with the fields", (api: any) => {
      api.unsavedFlag = true;
      api.whyUnsaved = vi.fn(async () => ["_c5_r3", "_c1_r4"]);
    }, "SPP reports unsaved changes in _c5_r3, _c1_r4; Sync stopped"],
    ["SPP's grid changed", (api: any) => {
      api.week = vi.fn().mockResolvedValueOnce(week(2)).mockResolvedValue(week(5));
    }, "SPP's grid differs from what the panel loaded; Sync stopped"],
  ])("%s", async (_, setup, text) => {
    const api = fakeApi(week(2), [entry(3)], undefined,
      { base: { week_start: DAYS[0], synced_at: "x", cells: { [[P, T, Y, "2026-10-12"].join("\u001f")]: { hours: 2, description: "d", note: "n" } } } });
    setup(api);
    const root = await mount(api);
    api.unsavedFlag = api.unsavedFlag ?? false;
    await click(syncBtn(root));
    await openSettings(root);
    expect(sheetLog(root)).toContain(text);
  });
});

test("each Sync step is also saved to sync-log.txt in the data folder", async () => {
  const api = fakeApi(week(2), [entry(3)], week(3),
    { base: { week_start: DAYS[0], synced_at: "x", cells: { [[P, T, Y, "2026-10-12"].join("\u001f")]: { hours: 2, description: "d", note: "n" } } } });
  const root = await mount(api);
  await click(syncBtn(root));
  const saved = calls(api, "append_log").flatMap((m: any) => m.lines).join("\n");
  expect(saved).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} Sync: 1 cell\(s\) to save/);
  expect(saved).toContain("Saved: SPP kept 1 cell(s)");
});

test("the save's account from the SPP page goes into the Sync log", async () => {
  const api = fakeApi(week(2), [entry(3)], week(3),
    { base: { week_start: DAYS[0], synced_at: "x", cells: { [[P, T, Y, "2026-10-12"].join("\u001f")]: { hours: 2, description: "d", note: "n" } } } });
  api.save = vi.fn(async () => ({ errors: [], message: "saved", week: week(3), debug: ["Row 5 (new): a / b / c; c5=1 note=\"n\"."] }));
  const root = await mount(api);
  await click(syncBtn(root));
  expect(calls(api, "append_log").flatMap((m: any) => m.lines).join("\n")).toContain('Row 5 (new): a / b / c; c5=1 note="n".');
});

test("each load logs the SPP lines the panel read (row, task id, task, hours)", async () => {
  const w = week(2);
  w.lines.push({ ...line(C, {}, 3), taskId: "0" });
  const api = fakeApi(w, [entry(2)]);
  await mount(api);
  const saved = calls(api, "append_log").flatMap((m: any) => m.lines).join("\n");
  expect(saved).toContain(`SPP lines (timesheet 7): r1 ${T} [1] 2; r3 ${C} [0] -`);
});
