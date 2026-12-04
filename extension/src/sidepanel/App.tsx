// Side panel: the open SPP week next to entries.csv, and one Sync button. Never submits, and
// never edits entries.csv: people and agents do that with the timelog command.
import { useEffect, useRef, useState } from "preact/hooks";
import { baseOf, cellKey, plan, settle, writesOf } from "../core/plan";
import type { Holiday } from "../core/holidays";
import type { Meeting } from "../core/meetings";
import { snapshotOf } from "../core/snapshot";
import type { Catalog, CellPlan, LocalEntry, Resolved, SaveResult, SppWeek, Write } from "../core/types";
import type { Folder, FolderState } from "./folder";
import { DayView } from "./DayView";
import { hintOf, syncButton } from "./syncButton";

export type Api = {
  week(): Promise<SppWeek | null>;
  host(msg: object): Promise<any>;
  catalog(): Promise<Catalog>;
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
  meetings: Meeting[]; // this week's meetings, with "used"
  resolved: Resolved; // this week's resolve records (timelog resolve), used for the plan and then dropped
};
const DAY_MS = 24 * 3600 * 1000;
const POLL_MS = 5000;
const isWeekend = (d: string) => [0, 6].includes(new Date(d + "T12:00:00").getDay());
const SEP = "\u001f";
const fmt = (h: number) => String(Math.round(h * 100) / 100);

function stale(c: any): boolean {
  return c?.source !== "extension" || !c.updated || Date.now() - Date.parse(c.updated) > DAY_MS;
}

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

function label(p: CellPlan): string {
  const v = (c: CellPlan["spp"]) => (c ? fmt(c.hours) : "–");
  switch (p.state) {
    case "same": return v(p.spp);
    case "toSpp": return `←${v(p.local)}`; // the panel sits right of SPP: "to SPP" points at it
    case "sppChanged": return `SPP ${v(p.spp)}`;
    case "invalid": return `!${v(p.local)}`;
  }
}

const DAY_TARGET = 8;
// One line per cell colour; an "entry" is one day's hours on one line.
const LEGEND: [CellPlan["state"], string, string, string][] = [
  ["same", "✓", "already match SPP", "already matches SPP"],
  ["toSpp", "←", "will be saved to SPP", "will be saved to SPP"],
  ["sppChanged", "SPP", "changed in SPP since your last Sync — ask your agent", "changed in SPP since your last Sync — ask your agent"],
  ["invalid", "!", "cannot be saved — click one to see the fix", "cannot be saved — click it to see the fix"],
];

/** Totals count the timelog: it is what goes to SPP unless you keep SPP's changes. */
const afterSync = (p: CellPlan): number => p.local?.hours ?? 0;

type Target = { key: string; project: string; task: string; timeType: string; date: string };

/** One cell's hours, description and note, compact; `who` labels it when two are shown. */
function Entry(props: { who?: string; cell: CellPlan["spp"] }) {
  const c = props.cell;
  return (
    <div class="entry">
      {props.who && <span class="who">{props.who}</span>}
      {c ? (
        <>
          <span class="hours">{fmt(c.hours)} h</span>
          <span class="desc">{c.description}</span>
          <small class="note">{c.note}</small>
        </>
      ) : (
        <span class="none">none</span>
      )}
    </div>
  );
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
  const [showLog, setShowLog] = useState(() => localStorage.getItem("timelog.showLog") === "1");
  const [log, setLog] = useState<string[]>([]); // Sync steps, for "Show Sync log" in ⚙
  /** One Sync step: shown under "Show Sync log", and saved to sync-log.txt in the data folder. */
  const logStep = (line: string) => {
    const now = new Date();
    setLog((l) => [...l, `${now.toTimeString().slice(0, 8)} ${line}`].slice(-200));
    api.host({ cmd: "append_log", lines: [`${localIso(now)} ${now.toTimeString().slice(0, 8)} ${line}`] }).catch(() => {});
  };
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [tick, setTick] = useState(0); // restarts the ticker line on every check
  const [unsaved, setUnsaved] = useState(false);
  const [dayOpen, setDayOpen] = useState<string | null>(null); // the day view shows this date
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
  const accessRef = useRef(access);
  const retryRef = useRef<(() => Promise<void>) | null>(null); // runs after the click that restores access
  const calUrlRef = useRef<string | null>(null); // the stored address
  const timesheetRef = useRef<number | null>(null); // the timesheet the panel shows
  const fetchedAtRef = useRef(new Map<string, number>()); // calendar week → when this panel fetched it
  const loadedRef = useRef(false); // a load has run, so the shown week is known
  const catalogTriedRef = useRef(false); // this panel already loaded the project list by itself
  const weekStartRef = useRef<string | null>(null); // the open timesheet's Sunday
  holdRef.current = busy;
  accessRef.current = access;

  /** Lost access shows the bar instead of an error. */
  function fail(e: unknown) {
    if (e instanceof LostAccess) setAccess("prompt");
    else setErrors([String((e as Error).message ?? e)]);
  }

  async function load(forceCatalog = false) {
    if (loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    setErrors([]);
    try {
      const week = await api.week();
      weekStartRef.current = week?.days[0] ?? null;
      fetchIfStale(); // the shown week, unless fetched within the hour (in the background: it takes seconds)
      // Another timesheet opened in SPP: what was open belongs to the previous week.
      if (week && timesheetRef.current !== null && timesheetRef.current !== week.timesheetId) {
        setSelected(null);
        setDayOpen(null);
      }
      if (week) timesheetRef.current = week.timesheetId;
      if (!week) {
        setData(null);
        setStatus("Open a timesheet in SuiteProjects Pro.");
        return;
      }
      const r = await host(api, { cmd: "week", start: week.days[0], timesheet_id: week.timesheetId });
      stampRef.current = r.stamp ?? null;
      let catalog: Catalog = r.projects;
      const warnings: string[] = [];
      // A stale list loads by itself once per panel: a failed load is not retried on every
      // reload, since each attempt keeps the SPP tab busy (⚙ Sync project list still forces one).
      if (forceCatalog || (stale(catalog) && !catalogTriedRef.current)) {
        catalogTriedRef.current = true;
        setStatus("Loading your projects from SPP…");
        try {
          catalog = await api.catalog();
          await host(api, { cmd: "save_projects", catalog });
        } catch (e) {
          warnings.push(`Could not load projects from SPP: ${(e as Error).message ?? e}`);
        }
      }
      const resolved: Resolved = r.resolved ?? {};
      const plans = plan(week, r.entries, r.base, { resolved, catalog });
      setData({ week, entries: r.entries, plans, catalog, aliases: r.aliases ?? {}, holidays: r.holidays ?? [], meetings: r.meetings ?? [], resolved });
      // For agents: what SPP holds now; the base where SPP and the timelog agree; the records used.
      const now = new Date().toISOString();
      const saved = await host(api, {
        cmd: "save_load", week_start: week.days[0], timesheet_id: week.timesheetId,
        snapshot: snapshotOf(week, now), base: settle(plans, r.base, week.days[0], now), seen: resolved,
      });
      if (saved.stamp) stampRef.current = saved.stamp;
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
    try {
      const calendar = await api.calendar.fetch(url, start, end);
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


  const settings = (
    <>
      <button class="gear" title="Settings" onClick={() => setSettingsOpen(!settingsOpen)}>⚙</button>
      {settingsOpen && (
        <div class="details settings">
          {api.folder && (
            <div>
              Folder: <b>{folderName ?? "none"}</b> <button onClick={chooseFolder}>Change folder</button>
              <br />
              <small>The timelog command uses ~/Timesheetgate. For another folder, set TIMELOG_HOME to it.</small>
            </div>
          )}
          <br />
          <button disabled={busy || !data} onClick={() => load(true)}>Sync project list</button>
          <label class="option">
            <input type="checkbox" name="show_log" checked={showLog} onClick={() => {
              localStorage.setItem("timelog.showLog", showLog ? "0" : "1");
              setShowLog(!showLog);
            }} />
            Show Sync log
          </label>
          {api.calendar && (
            <div class="calendar">
              <label>
                Calendar script address (see the README)
                <input name="calendar_url" value={calUrl} onInput={(e) => setCalUrl(e.currentTarget.value)} />
              </label>
              <button onClick={saveCalendarUrl}>Save address</button>
            </div>
          )}
        </div>
      )}
    </>
  );

  // First thing when filling a day: the meetings of the week, so agents can suggest entries.
  const calendarLine = calSaved && (
    <p class="calendar-line">
      <b>Calendar:</b> {calInfo ?? "not fetched yet."}{" "}
      <button disabled={calInfo === "Fetching the calendar…"} onClick={refreshCalendar}>Refresh calendar</button>
    </p>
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
    return (
      <div>
        {settings}
        {access === "checking" && <p>Loading…</p>}
        {access === "prompt" && bar}
        {(access === "none" || access === "denied") && (
          <>
            {access === "denied" && <p class="error">Chrome did not allow access to the folder {folderName}.</p>}
            <p>
              Choose the folder for your timesheet file (entries.csv). Suggested: create a folder named Timesheetgate
              in your home folder — the timelog command uses ~/Timesheetgate.
            </p>
            <button onClick={chooseFolder}>Choose folder</button>
          </>
        )}
        {errors.map((e) => <p class="error">{e}</p>)}
      </div>
    );
  }

  /** Writes the cells going to SPP. Conflicts and invalid cells block it (see syncButton). */
  async function sync() {
    if (!data || loadingRef.current) return; // a running load replaces data and spp/ when it ends
    setBusy(true);
    setErrors([]);
    let waiting = false; // SPP is saved; the base waits for the click that restores access
    try {
      if (await api.unsaved?.()) {
        const fields = (await api.whyUnsaved?.().catch(() => [])) ?? [];
        logStep(`SPP reports unsaved changes${fields.length ? ` in ${fields.join(", ")}` : ""}; Sync stopped (save or discard them in SPP).`);
        setUnsaved(true);
        return;
      }
      const current = await api.week();
      if (!current || signature(current) !== signature(data.week)) {
        logStep("SPP's grid differs from what the panel loaded; Sync stopped and the panel reloads.");
        await load();
        setErrors(["SPP changed since the panel loaded (or the page is still reloading). Check the grid and Sync again."]);
        return;
      }
      const writes = writesOf(data.plans);
      logStep(`Sync: ${writes.length} cell(s) to save, ${newLines(writes, data.week)} new line(s), ${data.week.emptyRows.length} empty row(s) in SPP.`);
      if (!writes.length) return;
      setStatus(`Saving ${writes.length} cell(s) to SPP…`);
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
      logStep(`Saved: SPP kept ${writes.length} cell(s).`);
      const now = new Date().toISOString();
      const base = baseOf(week, now);
      const msg = {
        cmd: "save_load", week_start: week.days[0], timesheet_id: week.timesheetId,
        snapshot: snapshotOf(week, now), base, seen: data.resolved,
      };
      const finish = async () => {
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
        retryRef.current = () => finish().catch(fail).finally(() => setBusy(false));
        setAccess("prompt");
      }
    } catch (e) {
      fail(e);
    } finally {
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

  const ticker = (
    <div
      key={tick}
      data-tick={tick}
      class={`ticker${unsaved ? " unsaved" : access === "prompt" ? " off" : holdRef.current ? " held" : ""}`}
      style={{ animationDuration: `${POLL_MS}ms` }}
    />
  );

  if (!data) {
    return (
      <div>
        {ticker}
        {settings}
        <p>{status}</p>
        {calendarLine}
        {errors.map((e) => <p class="error">{e}</p>)}
        {errors.length > 0 && <button onClick={() => load()}>Try again</button>}
      </div>
    );
  }

  const { week, plans } = data;
  // Weekends only when they hold hours, so nothing Sync would change is ever hidden.
  const days = week.days.filter((d) => !isWeekend(d) || plans.some((p) => p.date === d));
  // Every SPP line in SPP's order (empty ones too), then lines that exist only locally.
  const lines = new Map<string, CellPlan[]>(
    [...week.lines].sort((a, b) => a.row - b.row).map((l) => [[l.project, l.task, l.timeType].join(SEP), []]),
  );
  for (const p of plans) {
    const k = [p.project, p.task, p.timeType].join(SEP);
    lines.set(k, [...(lines.get(k) ?? []), p]);
  }
  // Each project's lines together, projects in the order they first appear.
  const projectOrder = [...new Set([...lines.keys()].map((k) => k.split(SEP)[0]))];
  const rows = [...lines].sort(([a], [b]) => projectOrder.indexOf(a.split(SEP)[0]) - projectOrder.indexOf(b.split(SEP)[0]));
  const counts = plans.reduce<Record<string, number>>((c, p) => ({ ...c, [p.state]: (c[p.state] ?? 0) + 1 }), {});
  const button = syncButton(plans, { locked: week.locked, unsaved, busy, loading });
  const sel = plans.find((p) => p.key === selected);
  /** A cell and a day exclude each other; clicking the open one closes it. */
  const selectCell = (key: string) => {
    setDayOpen(null);
    setSelected((k) => (k === key ? null : key));
  };
  function openDay(d: string) {
    setSelected(null);
    setDayOpen((x) => (x === d ? null : d));
  }
  const [sp, st, sy, sd] = (selected ?? "").split(SEP);
  const target: Target | null = selected ? { key: selected, project: sp, task: st, timeType: sy, date: sd } : null;
  const hint = sel && hintOf(sel, data.entries.filter((e) => cellKey(e.project, e.task, e.time_type, e.date) === sel.key).map((e) => e.id), week.days[0], data.catalog);

  return (
    <div>
      {ticker}
      {settings}
      {access === "prompt" && bar}
      {calendarLine}
      <table>
        <thead>
          <tr>
            <th class="corner" />
            {days.map((d) => {
              const label = new Date(d + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric" });
              const h = data.holidays.find((x) => x.date === d);
              return (
                <th class={`day${h ? " holiday" : ""}${dayOpen === d ? " selected" : ""}`} onClick={() => openDay(d)}>
                  {h ? `${label} ${h.flag}🎉` : label}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map(([k, ps], i) => {
            const [project, task, timeType] = k.split(SEP);
            const header = i === 0 || rows[i - 1][0].split(SEP)[0] !== project;
            return [
              header && (
                <tr class="group">
                  <td colSpan={days.length + 1}>
                    <span class="project">{project}</span>
                  </td>
                </tr>
              ),
              <tr>
                <td class="line">
                  <b>{task}</b>
                  <br />
                  <small>{timeType}</small>
                </td>
                {days.map((d) => {
                  const p = ps.find((x) => x.date === d);
                  if (!p) return <td class="cell empty" />;
                  return (
                    <td class={`cell ${p.state}${p.key === selected ? " selected" : ""}`} onClick={() => selectCell(p.key)}>
                      {label(p)}
                    </td>
                  );
                })}
              </tr>,
            ];
          })}
          <tr class="totals">
            <td>Total</td>
            {days.map((d) => {
              const sum = Math.round(plans.filter((p) => p.date === d).reduce((t, p) => t + afterSync(p), 0) * 100) / 100;
              const tone = isWeekend(d) ? "" : Math.abs(sum - DAY_TARGET) < 0.005 ? " ok" : " short";
              return <td class={`total${tone}`}>{fmt(sum)}</td>;
            })}
          </tr>
        </tbody>
      </table>
      {dayOpen && (() => {
        const h = data.holidays.find((x) => x.date === dayOpen);
        return (
          <DayView
            date={dayOpen}
            holiday={h}
            meetings={data.meetings.filter((m) => m.date === dayOpen)}
          />
        );
      })()}
      {!target && !dayOpen && <div class="details hint">Click a cell for details, or a day for its meetings.</div>}
      {target && sel && (
        <div class="details cell-details">
          <b>{target.task}</b> · {target.project} · {target.timeType} · {target.date}
          {/* The timelog's entry; for a conflict also SPP's, so the difference is visible. */}
          {sel.state === "sppChanged" ? (
            <>
              <Entry who="Timelog" cell={sel.local} />
              <Entry who="SPP" cell={sel.spp} />
            </>
          ) : (
            <Entry cell={sel.local ?? sel.spp} />
          )}
          {hint && (
            <p class="hint">
              {hint.split("\n").map((h) => (h.startsWith("timelog ") ? <code>{h}</code> : h)).flatMap((x, i) => (i ? [<br />, x] : [x]))}
            </p>
          )}
        </div>
      )}
      <div class="legend">
        <h4>What Sync will do</h4>
        <ul>
          {LEGEND.map(([state, mark, many, one]) => {
            const n = counts[state] ?? 0;
            return <li class={`chip ${state}`}>{`${mark} ${n} ${n === 1 ? "entry" : "entries"} ${n === 1 ? one : many}`}</li>;
          })}
        </ul>
      </div>
      {status && <p>{status}</p>}
      {errors.map((e) => <p class="error">{e}</p>)}
      {showLog && (
        <details class="details sync-log" open>
          <summary>Sync log</summary>
          <pre>{log.length ? log.join("\n") : "Nothing yet: the next Sync writes its steps here."}</pre>
          <button onClick={() => navigator.clipboard?.writeText(log.join("\n"))}>Copy log</button>
        </details>
      )}
      <button class={`sync ${button.look}`} disabled={!button.enabled} onClick={() => sync()}>{button.label}</button>
      {button.reason && <p class={button.look === "neutral" && unsaved ? "error" : "hint"}>{button.reason}</p>}
    </div>
  );
}
