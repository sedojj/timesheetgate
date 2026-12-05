# Timelog — design

The Chrome extension is called **Timesheetgate — Make Minutes Multiply**. Everything internal keeps the name
`timelog`: the `timelog` command, `TIMELOG_HOME`. The data folder is `~/Timesheetgate/` by
default (was `~/.timelog/` until 2026-11-12; the CLI and plugin move it once).

**Split (2026-11-12):** the Claude Code plugin now lives in its own repo, `timelog-claude`. It
is a client like any other agent: it uses only the `timelog` command and keeps its data in
`~/Timesheetgate/claude/` (sessions, reviewed days, client folders). The sections below on capture
and hooks describe that plugin.

Goal: stop typing timesheets by hand in NetSuite SuiteProjects Pro (SPP).
Time is captured while working with Claude Code, reviewed at the end of each day,
and filled into SPP by a Chrome extension. The user always checks the SPP page and
clicks Submit by hand.

Audience: internal employees who fill SPP timesheets. Not part of the Rossum SA
extension (that one is also used by clients and partners).

## Components

| Component | What it does |
|---|---|
| Recorder extension (`recorder/`) | Throwaway. Records one manual timesheet session in SPP so we learn how the page works. |
| `timelog` Claude plugin (`plugin/`) | Skill + `SessionStart` / `UserPromptSubmit` / `Stop` hooks + stdlib-only Python CLI. Logs activity per client, runs the daily review, answers "what is missing". |
| `timelog` command (`cli/`, installed by `host/install.sh`) | Optional. The interface for agents, scripts and the Claude plugin. Same files and rules as the panel. |
| Timesheet extension (`extension/`) | Shows the week and its sync state (read-only), reads the SPP timesheet, fills the differences. |

Code lives in this repo. Each user's data lives outside it, in the data folder, so the
repo can be shared without anyone's hours in it.

SPP host: any SuiteProjects Pro account (`https://*.netsuitesuiteprojectspro.com/`); the extension works on whichever account the tab has open.

## Data (`~/Timesheetgate/`)

SPP model: one timesheet per week. A timesheet has lines; a line is
project + task + time type. Each line has one hour entry per day, and each hour entry
has hours, a description and a note.

- `entries.csv` — one row per hour entry, exact SPP names:
  `id,date,project,task,time_type,hours,description,note`. Description and note are
  both required (SPP rejects a save with an empty note).
  Two rows for the same line and day are merged on sync: hours are summed, descriptions
  and notes are joined.
- `sessions/<session_id>.json` — activity log of one Claude chat, written by the hooks:
  per date the first and last time, number of turns, the clients worked on (with turn
  counts), the first prompts, and a minutes **hint**. Never hours to bill.
- `mapping.json` — aliases ("acme", "nn", a client folder name) → exact SPP
  project / task / time type; `client_roots` (folders whose sub-folders are clients,
  e.g. `~/GitHub/clients`); `folders` (fixed folder → alias, e.g.
  `~/GitHub/other` → the internal non-billable project).
- `reviewed.json` — dates whose daily review is done.
- `projects.json` — copy of the user's SPP projects with their tasks and allowed time
  types. Written by the extension on every timesheet visit (dropdown + `find.pl`); the
  CLI refuses entry and alias names that are not in it. Seeded once from a recording.
- `spp-state.json` — per week: what SPP held at the last sync (lines, hour entries
  with description and note), timesheet status (open / submitted / approved), and the
  time of the last sync. Sync compares SPP with it to see what SPP changed since. Since 2.0
  each load also records cells where SPP and the timelog agree ("settling"), so a cell the
  agent copied from SPP does not look changed by SPP later.
- `spp/<week start>.json` — what SPP holds now, written by the panel on every load of that
  week (`read_at`). The CLI's `timelog spp` reads it; agents never write it.
- `resolved.json` — per week start and cell: the SPP value the user settled with
  `timelog resolve` (`--spp` or `--mine`). While SPP still holds that value it counts as the
  cell's base; the panel folds it into `spp-state.json` on its next load and removes it.

## Capture (Claude side)

Principle: the hooks record **what** was worked on and **for whom**, never how long to
bill. Billed time is the user's whole effort (context switch, prompting, working the
result with the client), so the user decides the hours in the daily review. Measured
minutes are only a hint.

1. **Hooks log activity, silently.** No questions during work, no tokens.
   - `SessionStart` creates `sessions/<session_id>.json`.
   - `UserPromptSubmit` records the turn's time and keeps the first prompts of each day.
   - `Stop` reads only the transcript lines added since its last run, finds the client
     folders that turn touched (paths under a `client_roots` folder, or a `folders`
     rule), and adds the turn to those clients. A turn that touches none goes to the
     clients of the chat's previous turn. It also stores the chat title.
2. **Direct command.** "log 1.5 h to Acme": the skill resolves the alias (asks once
   if unknown and saves it), drafts description and note from the chat, and writes the
   entry to `entries.csv`.
3. **Daily review** ("review today"). Claude lists each client with its chats, times,
   titles and prompts, plus entries already logged; suggests hours as a starting point
   (at least 0.5 h per client per day); asks about work outside Claude (calls, emails,
   meetings); and picks the task from the project's task list. The user corrects, Claude
   writes the entries with description and note, and the date is marked reviewed.
   Unknown clients are resolved here, once, into an alias.
4. **Week** ("what is missing this week"): hours per line and day from `entries.csv`,
   missing hours against the expected hours per day, and days not yet reviewed.
   After phase 3 also the differences against `spp-state.json`.

Parallel chats on two clients both count in full; the review marks overlapping time so
the user can decide (billing policy is the user's call).

## Bridge: File System Access

The side panel reads and writes the data folder itself, with Chrome's File System Access
API. Nothing to install, no admin rights, not blocked by policies on native hosts.
(Until 2026-11-12 a Python native host did this; git tag `native-host` has that version.)

- **Choosing:** the user picks the folder once (`showDirectoryPicker`, read-write). The
  handle is kept in IndexedDB. Chrome exposes only the folder's *name*, not its path, so the
  CLI cannot learn it: a folder other than `~/Timesheetgate` needs `TIMELOG_HOME`.
- **Activation:** on panel open the permission is `prompt`, and `requestPermission` without a
  user gesture throws `SecurityError: User activation is required`. Within any click in the
  panel it returns `granted` silently, also after a Chrome restart (measured in Chrome 157).
  So the panel shows "Click anywhere to load your timesheet file" until the first click.
- **The grant does not last:** Chrome drops it 5 s after it finds no *tab* of the origin
  (`MaybeCleanupPermissions` in `chrome_file_system_access_permission_context.cc` scans only
  tab strips; a side panel is not a tab). The persisted choice stays, so the panel asks again,
  silently, on every `pointerdown`/`keydown`. An automatic read (poll, tab change) that finds no
  access shows the bar over the grid. If access drops between the SPP save and the
  `save_load` write, the panel keeps the message and writes it after the next click.
- **The fix for good: "Allow on every visit".** An origin with that extended permission keeps
  its grants (`CanAutoGrantViaPersistentPermission`; `CleanupPermissions` skips it). Chrome
  offers it only in its restore dialog, and a side panel has no permission request manager
  (requests there are auto-granted without a dialog). So the bar's **Keep access** opens the
  panel page in a normal tab; one click there shows the dialog. Confirmed 2026-11-12: after
  choosing it, Preferences holds `file_system_access_extended_permission` = 1 for the
  extension and the grant no longer drops.
- **Commands:** the panel sends host messages (`week`, `stamp`, `save_load`, `save_calendar`,
  `append_log`, `save_projects`); `src/core/store.ts` answers them over the folder in the same
  file formats as `cli/timelog_store.py`. Since 2.0 none of them writes `entries.csv`. The
  sync states are computed by `src/core/plan.ts` and, for the CLI, `cli/timelog_plan.py`;
  `tests/fixtures/plan-cases.json` runs through both to keep them equal.
- **Writes:** `createWritable()` writes a swap file and replaces the file on `close()`, so a
  reader never sees a partial file.
- **Concurrency:** only the CLI and people write `entries.csv`; the panel polls `stamp`
  (`lastModified:size`) every 5 s to reload. `resolved.json` is written by both: `save_load`
  removes only the records the panel read and that are unchanged, so one the CLI adds
  meanwhile stays.

## Calendar: meetings into the data folder

Goal: agents suggest hour entries from the user's meetings. Google Calendar's API needs an OAuth
client in a Google Cloud project, which company accounts may not be allowed to create, and the
secret iCal address may be turned off by the admin. An **Apps Script web app** needs neither: it
runs as the user, reads with `calendar.readonly` only (`calendar/appsscript.json`), and is shared
with "Only myself". Only a request carrying the user's Google login gets the JSON, so the side
panel fetches it (`credentials: "include"`, host permissions for `script.google.com` and the
`script.googleusercontent.com` redirect). Measured: 56 meetings for one week in about 8 s.

- When: the shown week (the open timesheet's, else this week) on panel open and when another
  week opens, unless this panel fetched it within the last hour; left open, again once an hour;
  always on ⚙ → Calendar → **Refresh**. In the background (about 8 s per fetch); ⚙ shows the
  last fetch. The address is set in ⚙. No polling.
- Which week: the open timesheet's (Sunday to Sunday, local midnight, sent as ISO `start`/`end`).
  No timesheet open: the current week.
- Where: `calendar/<Sunday>.json`, one file per week; a fetch replaces only its own week.
  Entries stay in one `entries.csv`: that is the user's record and the interface for every tool;
  the calendar files are copies of what Google returned.
- The script address is kept in `chrome.storage.local`, not in the data folder.
- **Public holidays:** the script also reads every calendar in the user's list whose id ends
  with `#holiday@group.v.calendar.google.com` (Google's holiday calendars), so no country is
  in code. Holiday entries carry `date` (formatted in the script's time zone, so no shift),
  `calendar`, `calendar_id`. Seen 2026-11-14: `en.czech#holiday@…`, "Holidays in Czechia",
  description "Public holiday" for days off. Only that description counts; observances are
  working days. The country code comes from the id's region word (`czech` → `CZ`, a table in
  `src/core/holidays.ts`; two-letter regions are the code), else from the calendar name.
- **Meetings into hours.** The panel no longer shows meetings (2.0; until then a day view, and
  before that dragging meetings onto lines). `timelog add --meeting` logs one; `calendar/used.json`
  records `"<event id>|<date>"` → line; a meeting is used while that cell has hours (computed
  when read; every `entries.csv` write drops records whose cell has no hours left).
  `timelog meetings` shows used / free.
- **Your answer (`my_status`) is not always true:** seen 2026-11-16, 67 of 127 meetings said
  OWNER, including 10 with more than 10 guests and 35 with no visible guest list. Google reports
  OWNER for events merely on your calendar (hidden guest list, invitation through a group). The
  script records `creators`, `created_by_me` (creator = your calendar id, no extra permission)
  and `guests_visible`; OWNER without `created_by_me` counts as not answered.
- **Holidays are marked, not entered:** the header shows "Tue 17 🇨🇿🎉" and the day view names
  it; the user or the agent logs it on the `holiday` alias line (`timelog add --alias holiday`).

Opening another timesheet in SPP reloads the panel (it already followed page loads) and closes
what belonged to the previous week: the day view and the selected cell.

## Timesheet extension: sync on click

The extension keeps SPP and `entries.csv` in sync. Nothing is exported by hand.
Writes to SPP happen only when the user clicks **Sync**.

1. **Read.** On an open SPP timesheet, the content script reads the week: lines and
   hour entries with description and note. The popup shows the grid
   (rows = project/task/time type, columns = days) with each cell's state.
2. **Compare** (one direction since 2026-11-14): the timelog goes to SPP.
   - SPP equals the timelog → nothing to do.
   - SPP equals the base (unchanged since the last Sync) → the timelog's value is written.
   - Otherwise SPP changed since the last Sync (typed or corrected in SPP, or hours that exist
     only in SPP) → "SPP changed": a conflict. Since 2.0 conflicts are settled through the
     agent, not the panel: `timelog spp` lists them, `timelog resolve <key> --spp` copies SPP's
     value into `entries.csv`, `--mine` lets the next Sync overwrite SPP (both recorded in
     `resolved.json`). Until 2.0 the panel asked once per week: Overwrite / Keep SPP's.
   - A cell going to SPP is invalid when description or note is missing, its time type is not
     one its task allows, or its line is not in `projects.json`.
   - One round Sync button: ready, blocked (conflicts or invalid cells), in sync, locked — see
     `docs/superpowers/specs/2026-12-05-panel-look-design.md` for the panel's look.
3. **Sync (click).** Adds missing lines, writes the planned hour entries, and saves the
   timesheet. It never submits. Then it reads SPP's answer and writes the new base to
   `spp-state.json` (and SPP's copy to `spp/`). It never writes `entries.csv`.
4. **Locked weeks.** A submitted or approved timesheet is read-only: Sync is disabled.
5. **History.** Reading past timesheets seeds `mapping.json` with the user's usual
   project / task / time type combinations.

**Project list load (2026-11-26, from PR #1; rebuilt 2026-12-05).** The list (`projects.json`) is
never waited for: the week shows from the saved one, and after each load an update runs by itself —
`full` on a first run (or ⚙ → Sync now), `check` (every project's tasks again; time types only for
new tasks) once per panel when `checked` is older than a day, else `new` (only projects the page's
project select offers newly; adds, never drops). The lookups are SPP's two read-only `find.pl`
requests (`project_tasks`, `pt_to_timetype`), sent by the content script itself with `fetch`, at
most 4 at a time, so the SPP tab no longer freezes (before: 306 synchronous requests, ~51 s for 15
projects); the bodies are exactly the page's (recorded 2026-12-05, `src/core/findpl.ts`). On any
unexpected answer it falls back to SPP's own functions through `page.ts`, which now also look up
only what is asked and report progress (30 s without progress ends it). Progress shows in ⚙ →
Project list and on line 2; Sync waits for a running update. One automatic `full`/`check` per
panel.

### SPP page facts (from the phase 1 recordings, 2026-11-11)

- **Read-back:** the timesheet page embeds the whole week as JSON in
  `<script type="text/html" id="oa_model_timesheet">`: `rows[].fields[]` holds the
  selected project / task / time type (`type: "popup"`, inside `html`) and one
  `type: "day"` field per day with `date`, `value` (hours), `details.data.description`,
  `details.data.notes`, and `orig_id` (null = not saved yet). `errors` holds the
  server's validation messages after a save; `message` holds "The timesheet was saved.".
- **Week:** Sunday to Saturday. Day columns `_c4` (Sun) … `_c10` (Sat); `_c11` is the
  total column.
- **Line fields:** `_c1_rN` = `customer_id:project_id`, `_c2_rN` = task id,
  `_c3_rN` = time type id (e.g. `7` Non-Billable, `9` Billable). Task options load via
  `POST find.pl action=project_tasks;project=<id>`, allowed time types via
  `action=pt_to_timetype;pt_id=<task>`. The project dropdown only lists recent projects;
  others come from the `cp_dynamic_search` URL in the model.
- **Save** (global "Save" button, and "Close & Save" in the note popup — same request):
  `form.submit()` of `timesheet_main_form` → POST `timesheet.pl` with all
  `_cX_rN` values, `_cX_rN_orig_id` for saved cells,
  `_cX_rN_dialog_description` / `_cX_rN_dialog_notes` / `_cX_rN_dialog_sri` per cell
  (added by page JS at submit), `_ts`, `_total_rows`, `_save_grid=Save`. "OK" in the note
  popup only keeps the values in the page until the next save.
- **Validation is all-or-nothing:** one hour cell without notes rejects the whole save
  ("Notes are required for the … project"); nothing is stored, and the error appears
  in the model's `errors`. So the extension checks description + note on every cell
  before saving, and reads `errors` after.
- **Hours are rounded to half hours** by SPP (0.25 typed → 0.5 stored, live test 2026-11-11);
  the CLI only accepts multiples of `hour_step` (default 0.5).
- **Clearing a cell** (posting `""`) deletes the hour entry; an emptied line stays as an
  empty line. **New lines: the draft row, then the rows after it, in one save.** SPP's page always
  shows one empty draft row; typing into it makes the page add the next draft row and raise the
  hidden `_total_rows`. The server reads rows up to `_total_rows`, so the save writes new lines
  into the draft row and the following row numbers and raises `_total_rows` to the last one.
  Without raising it, rows past the count were silently ignored (2026-11-27, Sync log). An
  earlier attempt used SPP's "Add rows" (`_add_rows`, 3/6/10/20): it submits the page as a form,
  and the panel's reload of that form answer made Chrome re-send it, overwriting a save; removed.
  After a save the panel opens the timesheet with a normal page load (`timesheetUrl`), never a
  tab reload.
- **SPP moves lines up into gaps** (six experiments in the test week, 2026-12-05): when a save leaves
  a row without hours while a line with hours sits below it, SPP moves that line up into the gap
  and leaves an *empty copy* of it where it was. (Emptying the last line with hours leaves no gap;
  a new line in the draft row below an emptied row moves up the same way.) Those copies then stay
  as empty lines.
- **Deleting rows** (recorded from SPP's "Delete row", 2026-12-05): the save sends
  `_deleted_row_N = N - 1`, leaves out the row's `_c1/_c2/_c3`, and lowers `_total_rows` by one per
  deleted row; several rows go in one save. A row set to no project / no task ("Select…") instead
  stays as a blank row, also after later saves.
- **So Sync:** puts a new line into a row the same save empties ("reused" in the Sync log), else
  into an empty line or blank row, else the draft row; and deletes the rows it empties, the empty
  lines and the blank rows that no new line took (a row emptied with a line below it was the case
  that made copies; verified deleted cleanly, experiment 7). A save that deletes never adds rows past the page's count (new lines take the
  spare rows first).
- **Leftovers SPP keeps:** a saved row with a project but no task (SPP shows "Select...", task
  id 0) is not a line; the panel treats it as a free row (its saved project is kept for the
  unsaved check). Identical lines count as duplicates (and block Sync) only when more than one
  holds hours; an empty copy is ignored and writes go to the line with the hours. Real duplicates
  with hours on several copies wait for the duplicate-line support.
- **The form has a hidden input named `action`**, so `form.action` is that input; the
  POST URL is read with `getAttribute("action")`. The raw save answer has the model but
  not the Save button (drawn by JavaScript).
- **Never used:** "Save & Submit" (sends to the approver; no edits afterwards).

Fill method — **direct POST from the open page**: build the body from the page's own
form plus the model (same fields the page sends), apply the planned changes, POST it,
then parse `oa_model_timesheet` in the response for `errors` and new `orig_id`s, and
reload the tab. Falls back to DOM fill only if this breaks. More lines than empty rows: see
"New lines" above.

## Reuse from the Rossum SA extension

Copied, not imported — the two repos stay independent.

- **Stack:** TypeScript, Preact + `@preact/signals`, esbuild, vitest + jsdom, prettier.
- **`build.js`**, trimmed: git-based versioning (`version` from commit count,
  `version_name` from the hash).
- **`release.yml`** + `docs/chrome-web-store-release.md`, if we publish to the store.
- **Pure core, impure glue:** CSV parsing, the SPP grid parser and the fill plan
  (`plan(entries, sppState) → actions`) are DOM-free and unit-tested; DOM wiring is thin.
- **Content-script lesson:** a MutationObserver sees only added nodes, so `init()` must
  also sweep the current document.
- **Boundary tests:** e.g. a test that the extension can never click Submit.
- **No customer names in the repo:** SPP project names are customer names, so fixtures
  use placeholders (`acme`, `example`).
- **UI:** `DiffView` (SPP vs local), `FilterInput`, `CopyButton`. `Modal` only if needed.

Not reusable: the NetSuite content script — it shows ERP field names, a different
product from SPP.

## Distribution

- Extensions: "Load unpacked" from this repo first. Chrome Web Store private
  (domain-only) listing later, if many colleagues use it.
- Plugin: published in a Claude plugin marketplace; installs the skill, the hook, and
  relies on the optional `timelog` command (`install.sh`).

## Phases and risks

1. **Recorder** → user records one manual timesheet → analysis. Biggest risk of the
   project: whether SPP can be read and filled reliably. This phase answers it before
   anything else is built.
2. **`timelog` plugin + data files.** Independent of 1; useful on its own (daily review,
   "what is missing").
3. **Native host + timesheet extension:** read-back first, then grid, then fill.
4. **Package for colleagues.** Done for the extension (no native host since 2026-11-12);
   a Windows installer for the `timelog` command is still open.

## Parked

- **Duplicate lines** (the same project, task and time type on several SPP lines, each with its
  own entry on a day). SPP allows it and its lines are interchangeable, so the design would be:
  `entries.csv` unchanged (several entries per cell are allowed), Sync writes the n-th entry of a
  day to the n-th identical line, the grid shows the sum, the cell editor lists each entry, and
  the last-Sync record keeps several entries per cell. Parked 2026-11-30: one line per task with
  a delimiter in description and note is enough for now. Empty copies are already ignored.

## Open questions

- Expected hours per day (for "what is missing"), and the week start day.
- How SPP handles a week split across two months.
