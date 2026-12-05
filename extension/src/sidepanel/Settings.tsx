// Settings: a sheet over the whole panel. Groups DATA, CALENDAR, DIAGNOSTICS; each row is
// name · value · button, with a help line. ✕, Esc or a click outside the sheet closes it.
import { useEffect, useRef } from "preact/hooks";

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "never";

export function SettingsSheet(props: {
  onClose(): void;
  folder: { name: string | null; onChoose(): void } | null;
  projects: {
    checked: string | null; // the last full look-up or daily check
    run: { done: number; total: number } | null; // an update running
    last: { added: number; removed: number; error?: string } | null; // the last update this panel ran
    disabled: boolean;
    onSync(): void;
  };
  calendar: { url: string; onUrl(v: string): void; onSave(): void; saved: boolean; info: string | null; onRefresh(): void; fetching: boolean;
    expectMs: number /* how long the last fetch took: the estimated bar fills over it */ } | null;
  log: string[];
}) {
  const sheet = useRef<HTMLDivElement>(null);
  useEffect(() => sheet.current?.focus(), []);
  // Esc closes it wherever the focus is (a button that turned disabled drops it).
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") props.onClose(); }; // (opening ⚙ closed any cell popup)
    document.addEventListener("keydown", key, true);
    return () => document.removeEventListener("keydown", key, true);
  }, [props.onClose]);
  const { folder, projects, calendar, log } = props;
  return (
    <div class="overlay" onClick={(e) => { if (e.target === e.currentTarget) props.onClose(); }}>
      <div
        class="sheet settings"
        ref={sheet}
        tabIndex={-1}
      >
        <div class="sheet-head">
          <b>Settings</b>
          <button class="close" title="Close" onClick={props.onClose}>✕</button>
        </div>
        <h5>Data</h5>
        {folder && (
          <div class="row">
            <span class="name">Folder</span>
            <span class="value"><b>{folder.name ?? "none chosen yet"}</b></span>
            <button class={folder.name ? "" : "primary"} onClick={folder.onChoose}>{folder.name ? "Change…" : "Choose…"}</button>
            <small>The timelog command uses ~/Timesheetgate. For another folder, set TIMELOG_HOME to it.</small>
          </div>
        )}
        <div class="row">
          <span class="name">Project list</span>
          {projects.run ? (
            <span class="value">Updating · {projects.run.done} / {projects.run.total} projects</span>
          ) : projects.last?.error ? (
            <span class="value error">Could not update: {projects.last.error}</span>
          ) : (
            <span class="value">
              updated {when(projects.checked)}
              {projects.last && ` · ${projects.last.added} new, ${projects.last.removed} removed`}
            </span>
          )}
          <button disabled={projects.disabled || !!projects.run} onClick={projects.onSync}>Sync now</button>
          {projects.run && (
            <div class="bar-progress">
              <span style={{ width: `${projects.run.total ? Math.round((100 * projects.run.done) / projects.run.total) : 0}%` }} />
            </div>
          )}
          <small>Your SPP projects, tasks and time types, read into projects.json. Updated by itself: new projects on every load, everything once a day.</small>
        </div>
        {calendar && (
          <>
            <h5>Calendar</h5>
            <div class="row">
              <span class="name">Script address</span>
              <input class="value" name="calendar_url" placeholder="https://script.google.com/macros/s/…/exec" value={calendar.url}
                onInput={(e) => calendar.onUrl(e.currentTarget.value)} />
              <button onClick={calendar.onSave}>Save</button>
              <small>Your Apps Script web app (see the README). Meetings are saved to calendar/ for your agents.</small>
            </div>
            {calendar.saved && (
              <div class="row">
                <span class="name">Last fetch</span>
                <span class="value">{calendar.info ?? "not fetched yet"}</span>
                <button disabled={calendar.fetching} onClick={calendar.onRefresh}>Refresh</button>
                {calendar.fetching && (
                  // Google answers the whole week at once: no steps to count, so an estimate
                  <div class="bar-progress cal-progress"><span style={{ animationDuration: `${calendar.expectMs}ms` }} /></div>
                )}
              </div>
            )}
          </>
        )}
        <h5>Diagnostics</h5>
        <div class="row">
          <span class="name">Sync log</span>
          <span class="value">{log.length ? `${log.length} steps this session` : "empty"}</span>
          <button disabled={!log.length} onClick={() => navigator.clipboard?.writeText(log.join("\n"))}>Copy</button>
          <small>Also kept in sync-log.txt in the data folder.</small>
          <pre class="log">{log.length ? log.join("\n") : "Nothing yet: the next Sync writes its steps here."}</pre>
        </div>
      </div>
    </div>
  );
}
