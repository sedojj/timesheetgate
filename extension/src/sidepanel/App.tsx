// Side panel: the open SPP week next to entries.csv, and one Sync button. Never submits, and
// never edits entries.csv: people and agents do that with the timelog command.
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { baseOf, cellKey, plan, settle, writesOf } from "../core/plan";
import { rowsToDelete } from "../core/saveBody";
import { chooseMode, knownOf, mergeCatalog, type Known, type Mode } from "../core/catalogUpdate";
import type { Answer } from "../catalogLoad";
import type { Holiday } from "../core/holidays";
import { snapshotOf } from "../core/snapshot";
import type { Catalog, CellPlan, LocalEntry, Resolved, SaveResult, SppWeek, Write } from "../core/types";
import type { Folder, FolderState } from "./folder";
import { CellPopup } from "./CellPopup";
import { Footer } from "./Footer";
import { SettingsSheet } from "./Settings";
import { WeekTable } from "./WeekTable";
import { iconOf, line2, type Stopped } from "./footerText";
import { heartbeatMode } from "./Heartbeat";
import { hintOf, syncButton, type Look } from "./syncButton";

export type Api = {
  week(): Promise<SppWeek | null>;
  host(msg: object): Promise<any>;
  /** Updates the project list on the SPP page: SPP's answer, for mergeCatalog. */
  catalog(mode: Mode, known: Known): Promise<Answer>;
  /** Progress of a running project list update, pushed by the page. */
  onCatalogProgress?(cb: (p: { done: number; total: number }) => void): void;
  save(writes: Write[], catalog: Catalog): Promise<SaveResult>;
  reload(): Promise<void>;
  /** Calls back when the SPP tab finishes loading or another tab is activated. */
  onTabChange?(cb: () => void): void;
  /** True while the SPP page has typing that is not saved yet. */
  unsaved?(): Promise<boolean>;
  /** The form fields SPP counts as changed, for the Sync log. */
  whyUnsaved?(): Promise<string[]>;
  /** Pushed by the page on every edit, so the panel reacts at once. */
  onUnsaved?(cb: (unsaved: boolean) => void): void;
  /** The data folder; without it (tests) the files count as reachable. */
  folder?: Folder;
  /** Opens the panel in a normal tab: only there Chrome offers "Allow on every visit". */
  openTab?(): void;
  /** Your Google Calendar through your Apps Script web app (calendar/Code.gs). */
  calendar?: {
    url(): Promise<string | null>;
    setUrl(url: string): Promise<void>;
    /** The meetings from start (inclusive) to end (exclusive), as the script returns them. */
    fetch(url: string, start: Date, end: Date): Promise<{ events: unknown[] }>;
  };
};

type Alias = { project: string; task?: string; time_type?: string };
type Data = {
  week: SppWeek; entries: LocalEntry[]; plans: CellPlan[]; catalog: Catalog; aliases: Record<string, Alias>;
  holidays: Holiday[]; // days off this week, from the calendar file
  resolved: Resolved; // this week's resolve records (timelog resolve), used for the plan and then dropped
};
const POLL_MS = 5000;
const CATALOG_IDLE_MS = 60_000; // the panel's own limit for an update that stopped reporting
const SEP = "\u001f";
const fmt = (h: number) => String(Math.round(h * 100) / 100);

/** Chrome dropped the folder grant; the next click in the panel gets it back. */
class LostAccess extends Error {}

async function host(api: Api, msg: object): Promise<any> {
  const r = await api.host(msg);
  if (r?.needs_click) throw new LostAccess(r.error);
  if (!r?.ok) throw new Error(r?.error ?? "the data folder did not answer");
  return r;
}

/** What matters for planning: the SPP cells and the lock, not row numbers or messages. */
function signature(w: SppWeek): string {
  const cells = Object.entries(baseOf(w, "").cells).sort(([a], [b]) => (a < b ? -1 : 1));
  return JSON.stringify([w.timesheetId, w.locked, cells]);
}

/** How many of the writes go to lines the timesheet does not have yet (for the Sync log). */
function newLines(writes: Write[], week: SppWeek): number {
  const lineKey = (w: { project: string; task: string; timeType: string }) => [w.project, w.task, w.timeType].join(SEP);
  const existing = new Set(week.lines.map(lineKey));
  return new Set(writes.map(lineKey).filter((k) => !existing.has(k))).size;
}

/** Writes SPP's answer does not show — SPP ignored or changed them. */
function notKept(writes: Write[], saved: SppWeek): string[] {
  return writes
    .filter((w) => {
      const line = saved.lines.find((l) => l.project === w.project && l.task === w.task && l.timeType === w.timeType);
      const c = line?.cells[w.date];
      return w.value ? !c || Math.abs(c.hours - w.value.hours) >= 0.005 : !!c;
    })
    .map((w) => `${w.project} / ${w.task} ${w.date}`);
}


const localIso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** The Sunday that starts this SPP week. */
function sundayOf(d: Date): string {
  const s = new Date(d);
  s.setDate(s.getDate() - s.getDay());
  return localIso(s);
}

/** A week's calendar fetched this recently is not fetched again (Refresh calendar still does). */
const CAL_FRESH_MS = 3600e3;

export function App({ api }: { api: Api }) {
  const [data, setData] = useState<Data | null>(null);
  const [status, setStatus] = useState<string>("Loading…");
  const [errors, setErrors] = useState<string[]>([]);
  const [log, setLog] = useState<string[]>([]); // Sync steps, shown in ⚙ → Sync log
  /** One Sync step: shown in ⚙ → Sync log, and saved to sync-log.txt in the data folder. */
  const logStep = (line: string) => {
    const now = new Date();
    setLog((l) => [...l, `${now.toTimeString().slice(0, 8)} ${line}`].slice(-200));
    api.host({ cmd: "append_log", lines: [`${localIso(now)} ${now.toTimeString().slice(0, 8)} ${line}`] }).catch(() => {});
  };
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false); // SPP saved; the Sync record waits for the click that restores access
  const [selected, setSelected] = useState<string | null>(null);
  const [tick, setTick] = useState(0); // one per check: the heartbeat beats on it
  const [unsaved, setUnsaved] = useState(false);
  const closePopup = useCallback(() => setSelected(null), []);
  /** Line 2's problem: bring its cell into view (it may be below, or behind the footer), then open it. */
  function showCell(key: string) {
    const td = [...document.querySelectorAll<HTMLElement>("td.cell[data-key]")].find((t) => t.dataset.key === key);
    td?.scrollIntoView?.({ block: "center" });
    setSelected(key);
  }
  const [access, setAccess] = useState<FolderState | "checking">(api.folder ? "checking" : "granted");
  const [folderName, setFolderName] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [calUrl, setCalUrl] = useState(""); // what the Settings field shows
  const [calInfo, setCalInfo] = useState<string | null>(null);
  const [calSaved, setCalSaved] = useState(false); // an address is stored: show the calendar line
  // Read by the poller and tab listener, which outlive a single render.
  const stampRef = useRef<string | null>(null);
  const holdRef = useRef(false); // a running sync
  const pendingRef = useRef(false); // an update arrived during a sync
  const loadingRef = useRef(false);
  const [loading, setLoading] = useState(false); // loadingRef for the button: Sync waits for a running load
  const [activity, setActivity] = useState<string | null>(null); // what is running now (line 2)
  const [slow, setSlow] = useState(false); // a load or Sync running for more than 0.3 s: spin the ring
  useEffect(() => {
    if (!loading && !busy) return setSlow(false);
    const t = setTimeout(() => setSlow(true), 300);
    return () => clearTimeout(t);
  }, [loading, busy]);
  const accessRef = useRef(access);
  const retryRef = useRef<(() => Promise<void>) | null>(null); // runs after the click that restores access
  const calUrlRef = useRef<string | null>(null); // the stored address
  const timesheetRef = useRef<number | null>(null); // the timesheet the panel shows
  const fetchedAtRef = useRef(new Map<string, number>()); // calendar week → when this panel fetched it
  const loadedRef = useRef(false); // a load has run, so the shown week is known
  const catalogTriedRef = useRef(false); // this panel already ran a full or daily update by itself
  const catalogRunRef = useRef(false);
  const catalogModeRef = useRef<Mode>("new");
  const lastProgressRef = useRef(0);
  const [catalogRun, setCatalogRun] = useState<{ mode: Mode; done: number; total: number } | null>(null);
  const [catalogLast, setCatalogLast] = useState<{ at: string; added: number; removed: number; error?: string } | null>(null);
  const weekStartRef = useRef<string | null>(null); // the open timesheet's Sunday
  holdRef.current = busy;
  accessRef.current = access;

  /** Lost access shows the bar instead of an error. */
  function fail(e: unknown) {
    if (e instanceof LostAccess) setAccess("prompt");
    else setErrors([String((e as Error).message ?? e)]);
  }

  /** Updates the project list in the background (never awaited by a load): SPP's answer is merged
   *  into the saved list; when something changed it is saved and the week planned with it. */
  async function startCatalog(mode: Mode | null, current: Catalog | null, forced = false) {
    if (!mode || catalogRunRef.current) return;
    catalogRunRef.current = true;
    catalogModeRef.current = mode;
    lastProgressRef.current = Date.now();
    if (mode !== "new") catalogTriedRef.current = true; // one automatic full/check per panel
    // A cheap update shows only once it has something to look up (no flicker on every load).
    if (mode !== "new") setCatalogRun({ mode, done: 0, total: 0 });
    const t0 = Date.now();
    let watch: ReturnType<typeof setInterval> | undefined;
    try {
      // The page limits a stuck update itself; this covers a page that went away without saying so.
      const stuck = new Promise<never>((_, reject) => {
        watch = setInterval(() => { if (Date.now() - lastProgressRef.current > CATALOG_IDLE_MS) reject(new Error("loading projects stopped answering")); }, 5000);
      });
      const r = await Promise.race([api.catalog(mode, current?.source === "extension" ? knownOf(current) : {}), stuck]);
      if ("skipped" in r) {
        // No project list on this page (e.g. a submitted week): the daily check waits for another week.
        if (mode === "check") catalogTriedRef.current = false;
        if (forced) setCatalogLast({ at: new Date().toISOString(), added: 0, removed: 0, error: "this page has no project list — open a week you can edit" });
        return;
      }
      const now = new Date().toISOString();
      const m = mergeCatalog(mode, current?.source === "extension" ? current : null, r.answer, now);
      if (m.changed || mode !== "new") await host(api, { cmd: "save_projects", catalog: m.catalog });
      if (mode !== "new" || m.changed) {
        setCatalogLast({ at: now, added: m.added, removed: m.removed });
      } else setCatalogLast((l) => (l?.error ? null : l)); // a success clears the last failure
      if (mode !== "new" || m.changed) {
        logStep(`Project list: ${m.added} new, ${m.removed} removed (${m.catalog.projects.length} projects, ${Math.round((Date.now() - t0) / 1000)} s)${r.fallback ? ` — fallback: ${r.fallback}` : ""}.`);
      }
      if (m.changed) autoReload(); // the week is planned with the new list
    } catch (e) {
      if (e instanceof LostAccess) setAccess("prompt");
      const raw = String((e as Error).message ?? e);
      // Chrome's words when the SPP page goes away mid-update
      const error = /message channel closed|Receiving end does not exist|Could not establish connection/.test(raw) ? "the SPP page was left or reloaded" : raw;
      setCatalogLast({ at: new Date().toISOString(), added: 0, removed: 0, error });
      logStep(`Project list update failed: ${error}.`);
    } finally {
      clearInterval(watch);
      catalogRunRef.current = false;
      setCatalogRun(null);
    }
  }

  async function load(forceCatalog = false) {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    setErrors([]);
    try {
      setActivity("Reading the SPP timesheet…");
      const week = await api.week();
      weekStartRef.current = week?.days[0] ?? null;
      fetchIfStale(); // the shown week, unless fetched within the hour (in the background: it takes seconds)
      // Another timesheet opened in SPP: what was open belongs to the previous week.
      if (week && timesheetRef.current !== null && timesheetRef.current !== week.timesheetId) {
        setSelected(null);
      }
      if (week) timesheetRef.current = week.timesheetId;
      if (!week) {
        setData(null);
        setStatus("Open a timesheet in SuiteProjects Pro.");
        return;
      }
      setActivity("Reading entries.csv and the last Sync…");
      const r = await host(api, { cmd: "week", start: week.days[0], timesheet_id: week.timesheetId });
      stampRef.current = r.stamp ?? null;
      const catalog: Catalog = r.projects;
      const warnings: string[] = [];
      const resolved: Resolved = r.resolved ?? {};
      const plans = plan(week, r.entries, r.base, { resolved, catalog });
      setData({ week, entries: r.entries, plans, catalog, aliases: r.aliases ?? {}, holidays: r.holidays ?? [], resolved });
      // For agents: what SPP holds now; the base where SPP and the timelog agree; the records used.
      const now = new Date().toISOString();
      setActivity("Writing SPP's copy for your agents…");
      const saved = await host(api, {
        cmd: "save_load", week_start: week.days[0], timesheet_id: week.timesheetId,
        snapshot: snapshotOf(week, now), base: settle(plans, r.base, week.days[0], now), seen: resolved,
      });
      if (saved.stamp) stampRef.current = saved.stamp;
      // The project list: never waited for (the week shows from the saved one).
      const mode = chooseMode(catalog?.projects ? catalog : null, { triedThisPanel: catalogTriedRef.current, now: Date.now(), forced: forceCatalog });
      void startCatalog(mode, catalog?.projects ? catalog : null, forceCatalog);
      logStep(`SPP lines (timesheet ${week.timesheetId}): ${[...week.lines].sort((a, b) => a.row - b.row)
        .map((l) => `r${l.row} ${l.task} [${l.taskId}] ${Object.values(l.cells).map((c) => fmt(c.hours)).join("+") || "-"}`)
        .join("; ") || "none"}.`);
      setStatus(week.message ?? "");
      setErrors([...week.errors, ...warnings]);
    } catch (e) {
      fail(e);
    } finally {
      loadingRef.current = false;
      setLoading(false);
      setActivity(null);
      loadedRef.current = true;
      if (pendingRef.current && !holdRef.current) {
        pendingRef.current = false; // an update arrived while loading
        load();
      }
    }
  }

  /** The open timesheet's week, or this week when no timesheet is open. */
  const shownWeek = () => weekStartRef.current ?? sundayOf(new Date());
  /** Opening another week fetches it; going back and forth within the hour does not. */
  function fetchIfStale() {
    const at = fetchedAtRef.current.get(shownWeek());
    if (at === undefined || Date.now() - at >= CAL_FRESH_MS) refreshCalendar();
  }
  /** Fetches the shown week and saves it as calendar/<Sunday>.json. */
  async function refreshCalendar() {
    const url = calUrlRef.current;
    if (!api.calendar || !url) return;
    const weekStart = shownWeek();
    fetchedAtRef.current.set(weekStart, Date.now());
    const start = new Date(weekStart + "T00:00:00");
    const end = new Date(start);
    end.setDate(end.getDate() + 7);
    setCalInfo("Fetching the calendar…");
    const t0 = Date.now();
    try {
      const calendar = await api.calendar.fetch(url, start, end);
      localStorage.setItem("timelog.calendarMs", String(Date.now() - t0)); // the next estimate
      await host(api, { cmd: "save_calendar", week_start: weekStart, calendar });
      if (weekStartRef.current === weekStart) autoReload(); // the grid shows this week's holidays
      const at = new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
      setCalInfo(`${calendar.events.length} meetings in the week of ${weekStart}, fetched ${at}.`);
    } catch (e) {
      if (e instanceof LostAccess) setAccess("prompt");
      setCalInfo(`Could not fetch the calendar: ${(e as Error).message ?? e}`);
    }
  }

  async function saveCalendarUrl() {
    const url = calUrl.trim();
    await api.calendar!.setUrl(url);
    calUrlRef.current = url || null;
    setCalUrl(url);
    setCalSaved(!!url);
    refreshCalendar();
  }

  function autoReload() {
    if (accessRef.current !== "granted") return; // nothing to reload before the folder is open
    if (holdRef.current || loadingRef.current) pendingRef.current = true;
    else load();
  }

  useEffect(() => {
    (async () => {
      calUrlRef.current = (await api.calendar?.url()) ?? null;
      setCalUrl(calUrlRef.current ?? "");
      setCalSaved(!!calUrlRef.current);
      const state = api.folder ? await api.folder.state() : "granted";
      setFolderName((await api.folder?.name()) ?? null);
      setAccess(state);
      if (state === "granted") load();
    })().catch((e) => setErrors([String(e?.message ?? e)]));
    api.onTabChange?.(autoReload);
    api.onUnsaved?.(setUnsaved);
    api.onCatalogProgress?.((p) => {
      lastProgressRef.current = Date.now();
      // A cheap update appears once it has something to look up.
      setCatalogRun((r) => (r ? { ...r, ...p } : catalogRunRef.current && p.total > 0 ? { mode: catalogModeRef.current, ...p } : null));
    });
    const timer = setInterval(async () => {
      setTick((t) => t + 1);
      if (loadedRef.current && accessRef.current === "granted") fetchIfStale(); // left open: once an hour
      if (document.visibilityState === "hidden") return; // reading the SPP form costs the tab CPU; Sync checks again anyway
      if (api.unsaved) setUnsaved(await api.unsaved().catch(() => false));
      if (loadingRef.current) return;
      try {
        const r = await api.host({ cmd: "stamp" });
        if (r?.needs_click) setAccess("prompt");
        if (r?.ok && stampRef.current !== null && r.stamp !== stampRef.current) autoReload();
      } catch {
        /* the next poll tries again */
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, []);

  // Chrome grants access to the stored folder only within a user gesture, and drops the grant a
  // few seconds after it sees no tab of our origin (a side panel is not a tab): click to restore.
  useEffect(() => {
    if (access !== "prompt") return;
    const first = () =>
      api.folder!.activate().then(
        (state) => {
          setAccess(state);
          if (state !== "granted") return;
          const retry = retryRef.current;
          retryRef.current = null;
          if (retry) retry();
          else load();
        },
        (e) => setErrors([String(e?.message ?? e)]),
      );
    document.addEventListener("click", first, { capture: true, once: true });
    return () => document.removeEventListener("click", first, { capture: true });
  }, [access]);

  async function chooseFolder() {
    try {
      const name = await api.folder!.choose();
      if (!name) return;
      setFolderName(name);
      setAccess("granted");
      await load();
    } catch (e) {
      setErrors([String((e as Error).message ?? e)]);
    }
  }


  const settings = settingsOpen && (
    <SettingsSheet
      onClose={() => setSettingsOpen(false)}
      folder={api.folder ? { name: folderName, onChoose: chooseFolder } : null}
      projects={{
        checked: data?.catalog?.checked ?? data?.catalog?.updated ?? null, run: catalogRun, last: catalogLast,
        disabled: busy || !data, onSync: () => load(true),
      }}
      calendar={api.calendar ? {
        url: calUrl, onUrl: setCalUrl, onSave: saveCalendarUrl, saved: calSaved, info: calInfo,
        onRefresh: refreshCalendar, fetching: calInfo === "Fetching the calendar…",
        expectMs: Number(localStorage.getItem("timelog.calendarMs")) || 8000,
      } : null}
      log={log}
    />
  );


  // Chrome keeps the grant for good only after "Allow on every visit", which it offers in a tab.
  const bar = (
    <p class="bar">
      Click anywhere to load your timesheet file.
      {api.openTab && (
        <>
          {" "}
          <button onClick={api.openTab}>Keep access</button>
          <br />
          <small>Once: in the tab that opens, click, then choose "Allow on every visit".</small>
        </>
      )}
    </p>
  );

  if (access !== "granted" && !data) {
    // Before the first setup, the same layout: a big ⚙ where the timesheet goes, the footer below.
    const setup = access === "none" || access === "denied";
    return (
      <div class="view">
        {settings}
        {access === "prompt" && bar}
        {setup && (
          <div class="setup">
            <button class="setup-gear" title="Settings" onClick={() => setSettingsOpen(true)}>⚙</button>
            <b>Set up Timesheetgate</b>
            <p>Choose the folder for your timesheet file (entries.csv) in Settings.</p>
            <small>Suggested: a folder named Timesheetgate in your home folder — the timelog command uses ~/Timesheetgate.</small>
            {access === "denied" && <p class="error">Chrome did not allow access to the folder {folderName}.</p>}
          </div>
        )}
        {errors.map((e) => <p class="error">{e}</p>)}
        {footer({
          look: "neutral", setup, enabled: false,
          label: setup ? "Set up first" : access === "checking" ? "Loading…" : "Click anywhere to load your timesheet file",
          stopped: setup ? "noFolder" : access === "prompt" ? "access" : null,
        })}
      </div>
    );
  }

  /** Writes the cells going to SPP. Conflicts and invalid cells block it (see syncButton). */
  async function sync() {
    // A running load replaces data and spp/ when it ends; a project list update needs the SPP tab
    // (Sync reloads it) and gives new lines their ids.
    if (!data || loadingRef.current || catalogRunRef.current) return;
    setBusy(true);
    setErrors([]);
    let waiting = false; // SPP is saved; the base waits for the click that restores access
    try {
      setActivity("Checking SPP's page for unsaved edits…");
      if (await api.unsaved?.()) {
        const fields = (await api.whyUnsaved?.().catch(() => [])) ?? [];
        logStep(`SPP reports unsaved changes${fields.length ? ` in ${fields.join(", ")}` : ""}; Sync stopped (save or discard them in SPP).`);
        setUnsaved(true);
        return;
      }
      setActivity("Reading SPP's grid again…");
      const current = await api.week();
      if (!current || signature(current) !== signature(data.week)) {
        logStep("SPP's grid differs from what the panel loaded; Sync stopped and the panel reloads.");
        await load();
        setErrors(["SPP changed since the panel loaded (or the page is still reloading). Check the grid and Sync again."]);
        return;
      }
      const writes = writesOf(data.plans);
      logStep(`Sync: ${writes.length} cell(s) to save, ${newLines(writes, data.week)} new line(s), ${data.week.emptyRows.length} empty row(s) in SPP.`);
      const removing = rowsToDelete(data.week, writes);
      if (!writes.length && !removing.length) return;
      setActivity(writes.length ? `Saving ${writes.length} cell(s) to SPP…` : `Removing ${removing.length} empty row(s) in SPP…`);
      const r = await api.save(writes, data.catalog);
      for (const line of r.debug ?? []) logStep(line);
      if (r.errors.length || !r.week) {
        logStep(`SPP refused the save: ${r.errors.join(" / ") || "no answer"}.`);
        setErrors(r.errors.length ? r.errors : ["SPP did not confirm the save"]);
        setStatus("Nothing was saved.");
        return;
      }
      const missing = r.week.timesheetId === data.week.timesheetId ? notKept(writes, r.week) : ["a different timesheet"];
      if (missing.length) {
        logStep(`SPP did not keep: ${missing.join(", ")}.`);
        setErrors([`SPP did not keep: ${missing.join(", ")}.`]);
        return;
      }
      const week = r.week;
      // Count only rows SPP really dropped: the empty rows its answer still shows were not deleted.
      const left = Math.min(removing.length, rowsToDelete(week, []).length);
      const deleted = removing.length - left;
      logStep(`Saved: SPP kept ${writes.length} cell(s)${deleted ? `, ${deleted} empty row(s) deleted` : ""}.`);
      if (left) logStep(`SPP still shows ${left} empty row(s).`);
      const now = new Date().toISOString();
      const base = baseOf(week, now);
      const msg = {
        cmd: "save_load", week_start: week.days[0], timesheet_id: week.timesheetId,
        snapshot: snapshotOf(week, now), base, seen: data.resolved,
      };
      const finish = async () => {
        setActivity("Writing the Sync record to your folder…");
        const saved = await host(api, msg);
        if (saved.stamp) stampRef.current = saved.stamp;
        setData({ ...data, week, resolved: {}, plans: plan(week, data.entries, base, { catalog: data.catalog }) });
        api.reload();
        setStatus("Saved to SPP (not submitted).");
      };
      try {
        await finish();
      } catch (e) {
        if (!(e instanceof LostAccess)) throw e;
        waiting = true;
        setStatus("Saved to SPP. Click anywhere to finish the Sync record in your folder.");
        setWaiting(true);
        retryRef.current = () => finish().catch(fail).finally(() => { setBusy(false); setWaiting(false); });
        setAccess("prompt");
      }
    } catch (e) {
      fail(e);
    } finally {
      setActivity(null);
      if (!waiting) {
        setBusy(false);
        holdRef.current = false;
        if (pendingRef.current) {
          pendingRef.current = false;
          load();
        }
      }
    }
  }


  /** The footer for every screen; `f` says what its button and line 2 show there. */
  function footer(f: { look: Look; label: string; enabled: boolean; stopped: Stopped; setup?: boolean; locked?: boolean;
    plans?: CellPlan[]; removing?: number[]; week?: SppWeek | null; result?: boolean; notice?: string | null }) {
    return (
      <Footer
        look={f.look}
        icon={iconOf(f.look, { locked: !!f.locked, busy, setup: !!f.setup })}
        label={f.label}
        enabled={f.enabled}
        spinning={(slow || (!!catalogRun && !catalogRun.total)) && !waiting}
        progress={catalogRun?.total ? catalogRun.done / catalogRun.total : null}
        locked={!!f.locked}
        line2={line2({
          stopped: f.stopped, busy, activity: slow ? activity : null, look: f.look,
          plans: f.plans ?? [], removing: f.removing ?? [], week: f.week ?? null, status: f.result ? status : null,
          notice: waiting ? status : f.notice ?? null,
          catalog: catalogRun ? { done: catalogRun.done, total: catalogRun.total } : null,
          catalogError: catalogLast?.error ?? null,
        })}
        heartbeat={{ mode: heartbeatMode({ stopped: f.stopped, busy }), tick, periodMs: POLL_MS }}
        onSync={() => sync()}
        onCell={showCell}
        onSettings={() => setSettingsOpen(true)}
      />
    );
  }

  if (!data) {
    // Same layout as the week: the footer at the bottom, its lines in place.
    const noSheet = status === "Open a timesheet in SuiteProjects Pro.";
    return (
      <div class="view">
        {settings}
        {access === "prompt" && bar}
        {errors.map((e) => <p class="error">{e}</p>)}
        {errors.length > 0 && <button onClick={() => load()}>Try again</button>}
        {footer({
          look: "neutral", enabled: false,
          label: noSheet ? "Open a timesheet in SuiteProjects Pro" : errors.length ? "Could not load the timesheet" : status || "Loading…",
          stopped: access === "prompt" ? "access" : noSheet ? "noSheet" : null,
        })}
      </div>
    );
  }

  const { week, plans } = data;
  // A load keeps the button's look (no jumping); it is only disabled, and the ring spins.
  const removing = new Set(rowsToDelete(week, writesOf(plans))); // rows Sync deletes (shown greyed)
  const shown = syncButton(plans, { locked: week.locked, unsaved, busy, loading: false, removals: removing.size });
  const button = (loading || catalogRun) && !busy ? { ...shown, enabled: false } : shown;
  const sel = plans.find((p) => p.key === selected);
  /** Clicking the open cell again closes its popup. */
  const selectCell = (key: string) => setSelected((k) => (k === key ? null : key));
  const hint = sel && hintOf(sel, data.entries.filter((e) => cellKey(e.project, e.task, e.time_type, e.date) === sel.key).map((e) => e.id), week.days[0], data.catalog);

  return (
    <div class="view">
      {settings}
      {access === "prompt" && bar}
      <WeekTable week={week} plans={plans} holidays={data.holidays} selected={selected} onCell={selectCell} />
      {sel && <CellPopup plan={sel} hint={hint || null} onClose={closePopup} />}
      {errors.map((e) => <p class="error">{e}</p>)}
      {footer({
        look: button.look, locked: week.locked, enabled: button.enabled,
        label: week.locked ? "🔒 Submitted or approved" : unsaved ? "Save or discard your edits in SPP first" : button.label,
        stopped: access === "prompt" ? "access" : unsaved ? "unsaved" : week.locked ? "locked" : null,
        plans, removing: [...removing], week, result: true, notice: week.message,
      })}
    </div>
  );
}
