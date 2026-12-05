# Panel look Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the panel look the user shaped in the try-out — footer with launch button, two lines and heartbeat, settings sheet, setup screen, refined table, cell popup — properly, in focused components with tests.

**Architecture:** The try-out code in the working tree (`App.tsx`, `Heartbeat.tsx`, `sidepanel.css`, marked `SPIKE`) is the reference implementation. Each task extracts one part into its own file behind a named interface, with the decisions that were inline (line 2's order, heartbeat mode, popup position) as pure functions with unit tests; `App.tsx` keeps state and wiring. Tests are written against the new interfaces first, so they fail until the extraction exists.

**Tech Stack:** TypeScript, Preact (hooks), esbuild, vitest + jsdom.

**Spec:** `docs/superpowers/specs/2026-12-05-panel-look-design.md`

## Global Constraints

- The extension never submits: `extension/test/boundary.test.ts` unchanged and green.
- Public repo: placeholder names in fixtures and demo (`Acme`, `Northwind`, `Example Co`); no customer names, company SPP host, personal paths, emails.
- Commit straight to `main`, never push. Trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Do not bump `extension/manifest.json`.
- Copy: short plain English; no "ask your agent" anywhere in the UI or docs.
- Week target `WEEK_TARGET = 40` (fixed).
- Green before every commit: `cd extension && npm test && npx tsc --noEmit && npm run build`; `cd .. && python3 -m pytest -q`.
- After the last task no `SPIKE` marker is left: `grep -rn SPIKE extension/src` → nothing.

## Review Focus

1. A short panel (< 700 px high): the button is 68 px and the footer still leaves room for the table (CSS only; checked by screenshot in Task 7).
2. A cell near the bottom or right edge: the popup opens above the cell / inside the panel (Task 5, `popupPosition` tests).
3. A blocked week with many problems and long task names: line 2 stays one line — first problem + "· +N more" (Task 1, `line2` test; CSS ellipsis).
4. Settings open while a load or Sync finishes: the sheet stays open and its values update (Task 3 test).
5. Esc with the settings sheet open over a selected cell: closes the sheet only (Task 3 test).

---

### Task 1: Footer — launch button, line 1/line 2, heartbeat mode

**Files:**
- Create: `extension/src/sidepanel/footerText.ts`, `extension/src/sidepanel/Footer.tsx`
- Move/keep: `extension/src/sidepanel/Heartbeat.tsx` (drop the `SPIKE` comment; export `heartbeatMode`)
- Modify: `extension/src/sidepanel/App.tsx` (use `Footer`; delete `renderFooter`, the inline line-2 code, the top `ticker`)
- Test: `extension/test/footerText.test.ts` (new), `extension/test/App.test.tsx`

**Interfaces:**
- Produces (`footerText.ts`):
  `type Line2 = { text: string; kind: "activity" | "next" | "problem" | "result" | "empty"; cell?: string /* plan key to open */ }`;
  `line2(s: { stopped: "unsaved" | "access" | "locked" | "noSheet" | "noFolder" | null; busy: boolean; activity: string | null; look: Look; plans: CellPlan[]; removing: number[]; week: SppWeek | null; status: string | null }): Line2`;
  `iconOf(look: Look, s: { locked: boolean; busy: boolean; setup: boolean }): string` — `"🔒" | "SYNC" | "⚠" | "✓" | "⚙" | "…"`.
- Produces (`Heartbeat.tsx`): `heartbeatMode(s: { stopped: string | null; busy: boolean }): HeartbeatMode` — `flat` when stopped, `fast` when busy, else `calm`.
- Produces (`Footer.tsx`): `Footer(props: { look: Look; icon: string; label: string; enabled: boolean; spinning: boolean; line2: Line2; heartbeat: { mode: HeartbeatMode; tick: number; periodMs: number }; onSync(): void; onCell(key: string): void; onSettings(): void })` — renders `div.footer` > `button.gear`, `div.launch` > `button.sync.<look>[data-icon]` (+ `.busy` when spinning, `.locked`), `p.next` (class `activity` / `problem` by kind; a problem is clickable → `onCell`), then `Heartbeat`.

Line 2 texts (exact):
- stopped `unsaved` → `Nothing syncs until SPP's page has no unsaved edits.`; `access` → `Flatline: click anywhere to wake me up.`; `locked` → `Nothing will be written.`; `noSheet` → `The panel follows the timesheet open in the SPP tab.`; `noFolder` → `⚙ → Data folder → Choose…`.
- else `activity` (non-null) → that text (kind `activity`).
- ready → `<Day d> · <short task>: <h> h → SPP` or `…: clear in SPP`, then ` · +N more`, then ` · removes N empty row(s)`; with no entries: `Removes the empty <task names> row(s)`.
- blocked → first problem `<Day d> · <short task>: SPP <h|none>, timelog <h|none>` (conflict) or `…: <reason>` (invalid), ` · +N more`, `cell` = its key.
- same → `Submit in SPP when the week is complete.`
- else `status` as `result`, or `empty`.
- `<Day d>` = `en-GB` `{ weekday: "short", day: "numeric" }`; short task = drop a leading `N: ` and anything from ` [`, ` (` or ` -`.

- [ ] **Step 1: Failing tests** in `footerText.test.ts`: one `test.each` row per line-2 case above (including Review Focus 3: 5 problems → `"… · +4 more"`, `cell` = first key), `iconOf` per look, `heartbeatMode` (stopped → flat even when busy; busy → fast; else calm). In `App.test.tsx`: `"the footer is on the week, the no-timesheet and the setup screen"` (query `div.footer button.sync` on each); `"the top poll line is gone"` (`.ticker` → null).
- [ ] **Step 2: Run** `npx vitest run test/footerText.test.ts test/App.test.tsx` — FAIL (module missing).
- [ ] **Step 3: Implement** by moving the try-out's footer code into these files; `App.tsx` passes state in.
- [ ] **Step 4: Run** the same — the new tests PASS; fix the failing tests of `describe("sync")` that query the button (`while a load runs…`, `locked week…`) to the new look (`button.sync`, line 2 text).
- [ ] **Step 5: Commit** `feat(panel): footer with the launch button, two lines and the heartbeat`

### Task 2: Table — refined look, pills, week total, rows Sync deletes

**Files:**
- Create: `extension/src/sidepanel/WeekTable.tsx`
- Modify: `extension/src/sidepanel/App.tsx`, `extension/src/sidepanel/sidepanel.css`
- Test: `extension/test/App.test.tsx`

**Interfaces:**
- Consumes: `rowsToDelete(week, writes)` (`core/saveBody.ts`), `writesOf` (`core/plan.ts`).
- Produces: `WeekTable(props: { week: SppWeek; plans: CellPlan[]; holidays: Holiday[]; selected: string | null; onCell(key: string): void })` — computes the removed rows itself; day headers have no click; a holiday header has `title="Public holiday <CC>: <name>"`; a cell Sync changes renders its label in `span.pill`; the totals row's first cell is `td.week-total` `Total · <h> h` (+ `ok` at exactly 40); day totals `td.total` without `ok`/`short`; a removed row is `tr.removing` with `small` text `empty — Sync removes it` (empty line) or `<time type> · Sync clears it and removes the row` (a line whose last hours Sync clears; only the line's own row with hours counts).

- [ ] **Step 1: Failing tests:** replace `totals count what SPP holds after Sync; green only at exactly 8 h` with `"day totals are plain; the week total is green at exactly 40 h"` (40 → `td.week-total.ok`, 38 → no `ok`; no `td.total.ok`); add `"a cell Sync changes shows its value in a pill; in-sync cells are plain"`, `"an empty line and an empty copy of a line show as their own greyed rows; the line with hours does not"` (the bug the user found), `"a holiday header shows its name on hover and does nothing on click"`.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** `WeekTable` from the try-out's table code; the refined-table CSS (the try-out's `SPIKE: refined table` block) becomes the table's styles; drop the old `.legend`, `.chip`, `td.total.ok/short` backgrounds.
- [ ] **Step 4: Run** `npm test` for `App.test.tsx` and `npx tsc --noEmit` — PASS.
- [ ] **Step 5: Commit** `feat(panel): refined week table with pills, week total and the rows Sync deletes`

### Task 3: Settings sheet

**Files:**
- Create: `extension/src/sidepanel/Settings.tsx`
- Modify: `extension/src/sidepanel/App.tsx`, `extension/src/sidepanel/sidepanel.css`
- Test: `extension/test/App.test.tsx`

**Interfaces:**
- Produces: `SettingsSheet(props: { onClose(): void; folder: { name: string | null; onChoose(): void } | null; projects: { updated: string | null; disabled: boolean; onSync(): void }; calendar: { url: string; onUrl(v: string): void; onSave(): void; saved: boolean; info: string | null; onRefresh(): void; fetching: boolean } | null; log: string[] })` — `div.overlay` > `div.sheet.settings`; groups `h5` DATA / CALENDAR / DIAGNOSTICS; rows `div.row` with `span.name`, value, button; Folder button `Choose…` (class `primary`) when `name` is null, else `Change…`; Project list button `Sync now`; Sync log row with `Copy` (disabled when empty) and `pre.log`. Closes on ✕ (`button.close`), Esc, and a click on the overlay outside the sheet.

- [ ] **Step 1: Failing tests:** rewrite `Settings shows the folder, changes it, and refreshes the project list` to the sheet (open with `button.gear`, `Change…`, `Sync now`); rewrite the calendar tests `no address: …` and `Refresh calendar on the main screen …` → `"… in Settings: Save stores and fetches; Refresh fetches again; a failure shows in Last fetch"`; rewrite `off by default; on, it lists the Sync steps` → `"the Sync log is in Settings, with Copy"`, and `unsaved changes in SPP, with the fields` / `SPP's grid changed` to read the log from the sheet; add `"the sheet closes with ✕, Esc and a click outside"`, `"Esc with the sheet open over a selected cell closes only the sheet"` (Review Focus 5), `"the sheet stays open while a load finishes and shows the new project list time"` (Review Focus 4).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** from the try-out's settings code; remove `showLog` and its `localStorage` key, and the main-screen calendar line.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(panel): settings as a sheet over the panel, with the calendar and the Sync log`

### Task 4: Setup and access screens

**Files:**
- Modify: `extension/src/sidepanel/App.tsx`, `extension/src/sidepanel/sidepanel.css`
- Test: `extension/test/App.test.tsx`

**Interfaces:**
- Consumes: `Footer` (Task 1), `SettingsSheet` (Task 3).
- Produces: no folder (`none` / `denied`) → `div.setup` with `button.setup-gear` (opens the sheet), `Set up Timesheetgate`, the hint, and for `denied` the error `Chrome did not allow access to the folder <name>.`; footer label `Set up first`, icon `⚙`, stopped `noFolder`. `checking` → footer label `Loading…`. `prompt` → the Keep access bar plus footer label `Click anywhere to load your timesheet file`, stopped `access`.

- [ ] **Step 1: Failing tests:** rewrite `without a folder the panel asks to choose one, then loads` (big ⚙ → sheet → `Choose…` → loads) and `refused access offers another folder` (error text + `Choose…`).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** from the try-out's setup screen.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(panel): a setup screen with a big ⚙, in the same layout`

### Task 5: Cell popup

**Files:**
- Create: `extension/src/sidepanel/CellPopup.tsx`
- Delete: `extension/src/sidepanel/DayView.tsx` (no day view any more)
- Modify: `extension/src/sidepanel/App.tsx`, `extension/src/sidepanel/sidepanel.css`
- Test: `extension/test/popup.test.ts` (new), `extension/test/App.test.tsx`

**Interfaces:**
- Produces: `popupPosition(cell: { top: number; bottom: number; left: number; width: number }, view: { width: number; height: number }, size: { width: number; height: number }): { top: number; left: number }` — under the cell (6 px gap) if `bottom + 6 + height <= view.height - 8`, else above (`top - 6 - height`, at least 8); left centred on the cell, clamped to `[8, view.width - width - 8]`; `width = min(300, view.width - 16)` is the caller's.
- Produces: `CellPopup(props: { plan: CellPlan; ids: string[]; weekStart: string; catalog: Catalog; anchor: HTMLElement; onClose(): void })` — `div.popup.cell-details`; `Entry` lines as today; `hintOf` text; closes on a click outside the popup and the cells, Esc, scroll.

- [ ] **Step 1: Failing tests:** `popup.test.ts`: under, above at the bottom edge, clamped at the right edge, clamped at the left edge (Review Focus 2). `App.test.tsx`: `"clicking a cell opens its popup; a click elsewhere, Esc or clicking it again closes it"`; rewrite `the panel has no editing controls` without the day view; delete the `describe("day view")` tests and `the day view and the cell details exclude each other`; rewrite `the same timesheet reloading keeps what is open` to the selected cell.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** from the try-out's popup code; delete `DayView.tsx` and the meetings data the panel no longer shows (`Data.meetings`; the store's `week` reply keeps `meetings` for now — the CLI reads the calendar files, not this reply, so drop it there too if nothing else uses it).
- [ ] **Step 4: Run** `npm test && npx tsc --noEmit` — PASS.
- [ ] **Step 5: Commit** `feat(panel): cell details as a popup; no day view`

### Task 6: The remaining tests, clean-up

**Files:**
- Modify: `extension/src/sidepanel/App.tsx`, `extension/src/sidepanel/sidepanel.css`, `extension/test/App.test.tsx`

- [ ] **Step 1:** Rewrite the still failing tests to the new layout, keeping what they guard: `access lost during Sync…`, `on open: fetches …`, `without a timesheet open it fetches the current week`, `three new lines and one draft row …`, `the panel has no editing controls`. Run `npx vitest run test/App.test.tsx` — expect every test either PASS or rewritten; none skipped.
- [ ] **Step 2:** Remove the `SPIKE` markers and dead code (`calendarLine`, `ticker`, `showLog`, `dayOpen`, unused CSS: `.ticker`, `.legend`, `.chip`, `.day-view`, `.calendar-line`, `.monitor`, `.spike-heartbeat` → rename to `.view`). Run `grep -rn SPIKE src` — nothing.
- [ ] **Step 3: Run** all checks (Global Constraints) — PASS.
- [ ] **Step 4: Commit** `refactor(panel): the new look without try-out leftovers`

### Task 7: Docs, demo and store screenshots

**Files:**
- Modify: `README.md`, `host/AGENTS.md`, `docs/chrome-web-store.md`, `docs/design.md` (panel sections), `extension/demo/demo.tsx`, `extension/demo/demo.html`, `docs/store/screenshot-*.jpg` (re-shot)

- [ ] **Step 1:** README daily use: the button's looks and line 2, the cell popup, Settings (folder, project list, calendar, Sync log), the heartbeat, removed empty rows; drop "ask your agent". AGENTS.md: the same wording fix. `docs/chrome-web-store.md`: listing text. `docs/design.md`: one paragraph on the panel look pointing to the spec.
- [ ] **Step 2:** Demo: the pitch list (`Saves on your click, never submits` / `Your agent edits, the panel syncs` / `Conflicts stop the button until they are settled` / `Everything stays on your computer`); scenes `week` (ready) and `settings` (sheet open) instead of `meetings`. Re-shoot: `cd extension && node demo/shoot.js`; look at both images, including a short-panel check for Review Focus 1.
- [ ] **Step 3:** Hygiene grep of the whole diff since `dbc043d` (customer and company names, SPP host, paths, emails) → nothing.
- [ ] **Step 4: Run** all checks — PASS. **Commit** `docs: the new panel look in README, AGENTS.md, the store listing and screenshots`
