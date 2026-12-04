# Read-only panel, conflicts through the agent — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The side panel stops editing `entries.csv`; it shows the week, writes what SPP holds to
disk, and offers one three-look Sync button, while the `timelog` CLI gains `spp` and `resolve` so
an agent can settle conflicts.

**Architecture:** The plan rules (`extension/src/core/plan.ts`) gain resolved records, a per-task
catalog check, problem codes and a `settle()` step; a Python mirror (`cli/timelog_plan.py`) runs
the same shared fixtures. The panel's store drops its write commands and gets one `save_load`
command (snapshot + base + consumed records). `App.tsx` loses every editing control.

**Tech Stack:** TypeScript, Preact + signals, esbuild, vitest + jsdom; Python 3 stdlib, pytest.

**Spec:** `docs/superpowers/specs/2026-12-04-read-only-panel-design.md`

## Global Constraints

- The extension never submits: `extension/test/boundary.test.ts` stays unchanged and green.
- Public repo: fixtures use placeholder names (`Acme : Impl`, `Example Co : …`); no customer
  names, company SPP host, personal paths or emails in code, tests, docs or commits.
- Commit straight to `main`, never push. Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- `entries.csv` and `spp-state.json` keep their formats. The CLI never writes `spp-state.json`.
- Cell key = `project␟task␟time_type␟date` (`\u001f`), as `cellKey()` builds it.
- Python: stdlib only. Do not bump `extension/manifest.json`'s version.
- Green before every commit: `cd extension && npm test && npx tsc --noEmit && npm run build`;
  `cd .. && python3 -m pytest -q`.
- Deviation from the spec, by the user's word: store screenshots wait for the visuals decision.
- UI copy: short plain English. Store screenshots (`extension/demo/`, `docs/store/`) are NOT
  re-shot in this piece — the user decides visuals after seeing it.

## Review Focus

1. Agent resolves while the panel is closed or shows another week, then edits the same cell →
   the cell is `toSpp`, not a conflict again (Task 3 test `test_resolve_spp_then_edit_is_to_spp`).
2. The CLI adds a record between the panel's `week` read and its `save_load` → that record
   survives (Task 4 test "save_load removes only the records it saw").
3. A week never synced (base null) where SPP equals the timelog → `settle()` creates the base, so
   a later local change is `toSpp` (Task 1 test "settle creates a base for a never-synced week").
4. A locked week with conflicts → the button is neutral "Locked…", not red (Task 5 test).
5. A deletion going to SPP (local null), and an old week whose project left `projects.json`
   while in sync → never `invalid` (Task 1 fixture cases `deletion-skips-checks`,
   `same-unknown-project-stays-same`).

---

### Task 1: Plan rules in TypeScript, shared fixtures

**Files:**
- Create: `tests/fixtures/plan-cases.json` (shared with Task 2)
- Create: `extension/src/core/snapshot.ts`
- Modify: `extension/src/core/plan.ts`, `extension/src/core/types.ts`
- Test: `extension/test/plan.test.ts`

**Interfaces:**
- Produces (types.ts):
  `type Problem = "duplicate" | "notes" | "time_type" | "unknown_line"`;
  `CellPlan` gains `problem?: Problem` (set whenever `state === "invalid"`).
  `type Resolved = Record<string, Cell | null>` (one week's records, by cell key).
- Produces (snapshot.ts):
  `type SnapshotLine = { project: string; task: string; time_type: string; cells: Record<string, Cell> }`;
  `type Snapshot = { timesheet_id: number; week_start: string; days: string[]; read_at: string; locked: boolean; lines: SnapshotLine[] }`;
  `snapshotOf(week: SppWeek, now: string): Snapshot` (all SPP lines in row order, empty ones too).
- Produces (plan.ts):
  `plan(spp: SppWeek, local: LocalEntry[], base: BaseWeek | null, extra?: { resolved?: Resolved; catalog?: Catalog | null }): CellPlan[]`;
  `writesOf(plans: CellPlan[]): Write[]` (one write per `toSpp` cell, `value: p.local`);
  `settle(plans: CellPlan[], base: BaseWeek | null, weekStart: string, now: string): BaseWeek | null`.
  `resolve()` is deleted.

Rules (both languages):
- Resolved: if `key in resolved` and `equal(resolved[key], s)` (null = null), the cell's base is
  `resolved[key]`; otherwise the record is ignored. `CellPlan.base` carries the effective base.
- Order: duplicate → `invalid/duplicate` ("duplicate SPP lines"); then same / toSpp / sppChanged
  as today; then only for `toSpp` with a local value: notes → `invalid/notes` ("description and
  note are required"); then, only when the catalog has projects: project or task missing →
  `invalid/unknown_line` ("not in your project list"); task's `time_types` lacks the time type →
  `invalid/time_type` (`time type ${timeType} is not allowed for task ${task}`).
- `settle`: new cells = for each plan, `same` → its SPP cell (omitted when null); otherwise its
  effective base (omitted when null). Return `null` when those cells equal `base?.cells ?? {}`
  (by `equal`), else `{ week_start: weekStart, synced_at: base?.synced_at ?? now, cells }`.

Fixture file shape (array of cases):
```json
{ "name": "resolved-mine-goes-to-spp",
  "days": ["2026-10-11", "…7 dates…"],
  "spp": [{ "project": "Acme : Impl", "task": "9: Kickoff", "time_type": "Billable",
            "cells": { "2026-10-12": { "hours": 3, "description": "d", "note": "n" } } }],
  "local": [{ "id": "e1", "date": "2026-10-12", "project": "Acme : Impl", "task": "9: Kickoff",
              "time_type": "Billable", "hours": 2, "description": "d", "note": "n" }],
  "base": { "Acme : Impl|9: Kickoff|Billable|2026-10-12": { "hours": 2, "description": "d", "note": "n" } },
  "resolved": { "Acme : Impl|9: Kickoff|Billable|2026-10-12": { "hours": 3, "description": "d", "note": "n" } },
  "catalog": null,
  "expect": { "Acme : Impl|9: Kickoff|Billable|2026-10-12": ["toSpp", null, null] } }
```
Keys in the fixture use `|`; both test loaders replace it with `\u001f`. `expect` values are
`[state, problem, reason]`. `base`/`resolved` may be `null`.

- [ ] **Step 1: Write `tests/fixtures/plan-cases.json`** with at least these cases (names exact):
  `same`, `local-change-to-spp`, `spp-change-conflict`, `spp-only-no-base-conflict`,
  `resolved-mine-goes-to-spp`, `resolved-stale-is-conflict-again` (record holds 3 h, SPP now 4 h),
  `resolved-spp-same` (record = SPP = local), `notes-missing-invalid`,
  `time-type-not-allowed-for-task` (task allows only Non-Billable; local Billable; reason
  `time type Billable is not allowed for task 9: Kickoff`), `unknown-task-invalid`,
  `deletion-skips-checks` (base 2 h, SPP 2 h, no local, catalog lacks the project → `toSpp`, no problem),
  `same-unknown-project-stays-same`, `duplicate-lines-invalid`.

- [ ] **Step 2: Write failing tests in `plan.test.ts`**
  - `test.each(cases)("shared case %s")`: build `SppWeek` from the case (rows 1.., ids `"1"`),
    run `plan(…, { resolved, catalog })`, compare `{state, problem ?? null, reason ?? null}` per key
    with `expect`, and assert no other keys.
  - `"writesOf writes exactly the toSpp cells, local value"`.
  - `"settle copies SPP into the base for same cells"`: base 2 h, SPP 3 h = local 3 h → result cells `{KEY: cell(3)}`.
  - `"settle creates a base for a never-synced week"`: base null, SPP = local → non-null base.
  - `"settle returns null when nothing changes"`.
  - `"settle drops a base cell when SPP and local are both empty"`.
  - `"snapshotOf keeps empty lines in row order"`.
  - Replace the existing `resolve(...)` tests with `writesOf` equivalents; delete "keep" tests.

- [ ] **Step 3: Run** `cd extension && npx vitest run test/plan.test.ts` — expect FAIL (missing exports).

- [ ] **Step 4: Implement** `snapshot.ts`, the `plan` changes, `writesOf`, `settle`; delete `resolve`.
  Temporarily keep `App.tsx` compiling: replace its `resolve(data.plans, decision, …)` call with
  `{ writes: writesOf(data.plans), localWeek: data.entries }` (Task 6 rewrites Sync).

- [ ] **Step 5: Run** `npm test && npx tsc --noEmit` — expect PASS (App tests that rely on "Keep SPP's"
  may fail: mark them `test.skip` with a `// Task 6` comment, nothing else).

- [ ] **Step 6: Commit** `feat(plan): resolved records, per-task time type check, settle`

---

### Task 2: The same plan in Python

**Files:**
- Create: `cli/timelog_plan.py`
- Test: `tests/test_plan.py`

**Interfaces:**
- Consumes: `tests/fixtures/plan-cases.json` (Task 1).
- Produces:
  `cell_key(project, task, time_type, day) -> str`;
  `short_key(key: str) -> str` (first 6 hex of `sha1(key.encode("utf-8"))`);
  `plan(snapshot: dict, entries: list[Entry], base_cells: dict | None, resolved: dict | None, catalog: dict | None) -> list[dict]`
  — each dict: `key, project, task, time_type, date, state, problem, reason, spp, local, base`
  (cells as `{"hours", "description", "note"}` or `None`), sorted by key. `snapshot` has the
  Task 1 `Snapshot` shape (`days`, `lines`). Same rules as Task 1, including merge (sum hours,
  unique joined texts with `"; "`), `equal` (hours within 0.005, texts trimmed) and duplicates.

- [ ] **Step 1: Write failing `tests/test_plan.py`**: `@pytest.mark.parametrize` over the fixture
  cases, asserting `(state, problem, reason)` per key equals `expect` and no extra keys; plus
  `test_short_key_is_stable` (`short_key("a\x1fb\x1fc\x1f2026-10-12")` equals the sha1 prefix computed in the test).
- [ ] **Step 2: Run** `python3 -m pytest -q tests/test_plan.py` — expect FAIL (no module).
- [ ] **Step 3: Implement `cli/timelog_plan.py`.**
- [ ] **Step 4: Run** `python3 -m pytest -q` — expect PASS.
- [ ] **Step 5: Commit** `feat(cli): plan rules in Python, shared fixtures with the panel`

---

### Task 3: CLI — `spp`, `resolve`, per-task time type

**Files:**
- Modify: `cli/timelog.py`, `cli/timelog_store.py`
- Test: `tests/test_cli_spp.py` (new), `tests/test_cli_projects.py` (catalog check)

**Interfaces:**
- Consumes: `timelog_plan.plan`, `short_key`, `cell_key` (Task 2).
- Produces (timelog_store.py): `read_snapshot(start: date) -> dict | None` (`spp/<start>.json`),
  `list_snapshots() -> list[dict]`, `read_resolved() -> dict`, `write_resolved(d: dict) -> None`
  (atomic, drops empty weeks).
- Produces (timelog.py): `cmd_spp`, `cmd_resolve`; `check_catalog` checks the time type against
  the task's `time_types` when a task is given and found (else the project's union, as today);
  message `time type {x} is not allowed for task {task}`.

Behaviour:
- `timelog spp [--week D | --date D] [--json]` (default today's week). Base = `read_state()[str(snapshot["timesheet_id"])]["cells"]`
  (missing → None). Lists every plan cell whose state is not `same`. JSON item: the plan dict plus
  `short` (short key) and `ids` (entry ids of that cell). Text: header `SPP as read at <read_at>`
  (+ ` — older than an hour: open this week in SPP with the panel to refresh` when older than 3600 s),
  then one row per cell (layout free), or `Nothing to do: SPP and the timelog match.`.
  No snapshot → `ValueError("no SPP copy of the week of <start>: open that week in SPP with the Timesheetgate panel")`.
- `timelog resolve <short> --spp | --mine` (exactly one required). Finds the key across all
  snapshots' plans; none → `no cell <short>; run \`timelog spp\``; more than one → `ambiguous key <short>`.
  Refuses unless the cell is `sppChanged`: `cell <short> is <state>, not a conflict`.
  `--spp`: replace that cell's entries with one new entry holding SPP's cell (none if SPP has
  none), write entries, then `resolved[week_start][key] = spp cell`. `--mine`: re-plan with the
  record added; if the cell would be `invalid`, refuse with its reason; else write the record.
  Both print the cell's new plan dict (JSON).
- Store records in `resolved.json` keyed by `week_start` (ISO) then cell key.

- [ ] **Step 1: Write failing tests** in `tests/test_cli_spp.py` (write `spp/<week>.json`,
  `spp-state.json`, entries via `s.write_entries`, then `run(capsys, …)`):
  `test_spp_lists_conflicts_with_keys_and_ids`, `test_spp_json`, `test_spp_without_snapshot_says_open_the_week`,
  `test_spp_old_snapshot_says_refresh`, `test_resolve_spp_copies_spp_into_entries`,
  `test_resolve_spp_with_no_spp_entry_deletes_local`, `test_resolve_mine_makes_cell_to_spp`,
  `test_resolve_mine_refuses_invalid_value`, `test_resolve_refuses_non_conflict`,
  `test_resolve_unknown_key`, `test_resolve_spp_then_edit_is_to_spp` (Review Focus 1: after
  `resolve --spp`, `edit <id> --hours 4` → `spp --json` shows the cell `toSpp`);
  in `test_cli_projects.py`: `test_time_type_checked_per_task`.
- [ ] **Step 2: Run** `python3 -m pytest -q tests/test_cli_spp.py tests/test_cli_projects.py` — FAIL.
- [ ] **Step 3: Implement** the store helpers, `check_catalog` change, `cmd_spp`, `cmd_resolve`,
  parser entries (help texts come in Task 7; give each a one-line `help=` now).
- [ ] **Step 4: Run** `python3 -m pytest -q` — PASS.
- [ ] **Step 5: Commit** `feat(cli): timelog spp and timelog resolve; time type checked per task`

---

### Task 4: Panel store — no writes to entries.csv, one `save_load`

**Files:**
- Modify: `extension/src/core/store.ts`, `extension/src/core/csv.ts` (drop `formatCsv` if unused)
- Test: `extension/test/store.test.ts`

**Interfaces:**
- Consumes: `Snapshot` (Task 1), `BaseWeek`, `Resolved`.
- Produces: `week` reply gains `resolved: Resolved` (`resolved.json[msg.start] ?? {}`) and loses
  `last_notes`, `hour_step`. New command
  `{ cmd: "save_load", week_start: string, timesheet_id: number, snapshot: Snapshot, base: BaseWeek | null, seen: Resolved }`
  → writes `spp/<week_start>.json` (validate the date like `save_calendar`); if `base`, sets
  `spp-state.json[timesheet_id] = base`; removes from `resolved.json[week_start]` each key whose
  current value JSON-equals `seen[key]`, drops the week when empty, writes the file only if it
  changed. Reply `{ ok: true }`.
- Removed: `set_cell`, `save_week`, `writeEntries`, `pruneUsed`, `validate`, `checkStep`,
  `checkCatalog`, `sameIds`, `lastNotes`, `newId`, `NOTE_REQUIRED`.

- [ ] **Step 1: Tests.** Delete the tests of removed commands (set_cell, save_week, meeting
  records via set_cell, "Keep SPP's empties a cell", "Python reads what the panel writes" and the
  CSV writer tests if `formatCsv` goes). Add: `"week reply carries the week's resolved records"`,
  `"save_load writes spp/<week>.json and the base"`, `"save_load without a base leaves spp-state.json alone"`,
  `"save_load removes only the records it saw"` (Review Focus 2: file has keys A (seen, equal) and
  B (not seen) → only B remains), `"save_load refuses a bad week start"`,
  `"the store has no command that writes entries.csv"` (send `set_cell` and `save_week` → `ok: false, unknown command`).
- [ ] **Step 2: Run** `npx vitest run test/store.test.ts` — FAIL.
- [ ] **Step 3: Implement.** Keep `readEntries`, `hourStep` (meetings use it), `stamp`, `appendLog`.
- [ ] **Step 4: Run** `npm test && npx tsc --noEmit` — store PASS (App may still use removed
  replies until Task 6; keep it compiling).
- [ ] **Step 5: Commit** `feat(store): the panel writes SPP's copy and the base, never entries.csv`

---

### Task 5: Sync button looks and blocked-cell hints (pure)

**Files:**
- Create: `extension/src/sidepanel/syncButton.ts`
- Test: `extension/test/syncButton.test.ts`

**Interfaces:**
- Produces:
  `type Look = "blocked" | "same" | "ready" | "neutral"`;
  `syncButton(plans: CellPlan[], s: { locked: boolean; unsaved: boolean; busy: boolean }): { look: Look; label: string; reason: string | null; enabled: boolean }`;
  `hintOf(p: CellPlan, ids: string[], weekStart: string, catalog: Catalog): string | null`.

Exact copy (priority top to bottom):
| Condition | look | label | reason |
|---|---|---|---|
| locked | neutral | `Sync` | `Locked: submitted or approved. Nothing will be written.` |
| unsaved | neutral | `Sync` | `Unsaved changes in SPP — save or discard them first.` |
| busy | neutral | `Syncing…` | null |
| any sppChanged/invalid | blocked | `⚠ 2 conflicts, 1 invalid — ask your agent` (omit a zero part; singular `conflict`) | null |
| any toSpp | ready | `← Sync 5 entries to SPP` (`1 entry`) | null |
| else | same | `✓ In sync with SPP` | null |
`enabled` only for `ready`.

Hints (`ids[0]` shown; one line per id when several):
- sppChanged: `Ask your agent to take SPP's value or keep yours. It sees this cell with: timelog spp --week <weekStart>`
- notes: `timelog edit <id> --description "…" --note "…"`
- time_type: `timelog edit <id> --time-type "…" (allowed for this task: <a, b>)`
- unknown_line: `Not in your project list: ⚙ → Sync project list, or timelog edit <id> --project "…" --task "…"`
- duplicate: `Several SPP lines for this task hold hours: merge them into one line in SPP.`
- otherwise null.

- [ ] **Step 1: Failing tests:** one `test.each` over the table rows (including Review Focus 4:
  locked + a conflict → neutral), singular/plural labels, each hint kind, null for same/toSpp.
- [ ] **Step 2: Run** `npx vitest run test/syncButton.test.ts` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(panel): Sync button looks and fix hints`

---

### Task 6: Panel — read-only, load writes SPP's copy, one-button Sync

**Files:**
- Modify: `extension/src/sidepanel/App.tsx`, `extension/src/sidepanel/DayView.tsx`,
  `extension/src/sidepanel/sidepanel.css`, `extension/demo/demo.tsx` (keep it building only)
- Delete: `extension/src/sidepanel/LinePicker.tsx`, `DropBox.tsx`, `quotes.ts`,
  `extension/src/core/lines.ts` + `test/lines.test.ts` (nothing else uses them)
- Test: `extension/test/App.test.tsx`

**Interfaces:**
- Consumes: `plan`, `writesOf`, `settle` (Task 1), `snapshotOf` (Task 1), `save_load` and the
  `week` reply's `resolved` (Task 4), `syncButton`, `hintOf` (Task 5).
- `Data` gains `resolved: Resolved`; loses `lastNotes`, `hourStep`.
- `DayView` props become `{ date; holiday; holidayTip; meetings }` (no add, drag or Enter 8 h;
  drop the "drag a meeting…" hint). `holidayTip` = `Public holiday <CC>: <name>`.

Behaviour:
- `load()`: after `plan(week, r.entries, r.base, { resolved: r.resolved, catalog })`, compute
  `settle(plans, r.base, week.days[0], now)` and send `save_load` with `snapshotOf(week, now)`,
  that base and `seen: r.resolved`. A failed `save_load` goes through `fail()`; the grid still shows.
- `sync()`: no question, no decision argument. Same unsaved/signature checks as today; writes =
  `writesOf(data.plans)`; after SPP's answer, `save_load` with `snapshotOf(saved week)`,
  `baseOf(saved week, now)`, `seen: data.resolved`; then plans = `plan(week, data.entries, base, { catalog })`.
  The `LostAccess` retry path stays, now around `save_load`.
- Button: `<button class={"sync " + look} disabled={!enabled}>{label}</button>`, `reason` in a `<p>`
  under it. CSS: four distinct looks (red / green / blue / grey); exact styling is piece 4's.
- Cell details: title line, `Sync status`, `Show values` (as today), plus `hintOf(…)` in a
  `<p class="hint">` with the command in `<code>`. No inputs, no buttons in the details.
- Removed: `Editor`, `PtoForm`, Enter PTO button, (+), + Add project, picker, drop box, drag
  handlers, `extraLines`, `saveCells`, `saveDrop`, holiday entry, `asking` and the question,
  `changedText`. Opening another timesheet resets `selected` and `dayOpen`.
- Hint line under the grid: `Click a cell for details, or a day for its meetings.` stays.

- [ ] **Step 1: Tests.** Delete the describe blocks `adding lines`, `editing a cell`, `Enter PTO`,
  `dropping a meeting`, the Enter 8 h tests, and the question tests (`Sync asks once`, `Keep copies`,
  `question shows the line's time type`, `counts removals`, `SPP-changed question is logged`);
  un-skip Task 1's skips by rewriting them. Update tests that find the button by text `"Sync"`
  to use `root.querySelector("button.sync")`. Add:
  - `"conflict: the button is red with the count and disabled; nothing is written"`;
  - `"in sync: green and disabled"`; `"ready: blue, Sync writes exactly the toSpp cells"`;
  - `"a resolved record from the agent turns a conflict into ready"` (week reply `resolved` = SPP's cell);
  - `"load sends save_load with SPP's copy, the settled base and the records it saw"`;
  - `"Sync sends save_load with the saved week's base and no entries"`;
  - `"the panel has no editing controls"`: after clicking a cell and a day header, no `input`
    (other than ⚙ settings and the Only-accepted checkbox) and no `set_cell`/`save_week` host call;
  - `"a blocked cell shows what to tell the agent"` (details contain `timelog spp --week 2026-10-11`);
  - `"an invalid cell shows the fix command with its entry id"`.
- [ ] **Step 2: Run** `npx vitest run test/App.test.tsx` — FAIL.
- [ ] **Step 3: Implement**, delete the files, keep `demo.tsx` building (remove props it passes
  to removed components; no re-shoot).
- [ ] **Step 4: Run** `npm test && npx tsc --noEmit && npm run build` — PASS; `boundary.test.ts` untouched.
- [ ] **Step 5: Commit** `feat(panel)!: read-only panel; conflicts go to the agent; one Sync button`

---

### Task 7: CLI help is the command reference; docs

**Files:**
- Modify: `cli/timelog.py` (parser), `host/AGENTS.md`, `README.md`, `docs/design.md`,
  `PRIVACY.md`, `docs/privacy.html` (regenerate: `python3 scripts/privacy_html.py`)
- Test: `tests/test_cli_help.py` (new)

**Interfaces:**
- Every sub-parser (`add, entries, edit, delete, alias set, alias list, projects, meetings, week, spp, resolve`)
  gets `description=` (what it does, which file it changes) and `epilog=` starting `Examples:`
  with at least one `timelog …` line, `formatter_class=argparse.RawDescriptionHelpFormatter`, and
  `help=` on every option. The top-level parser's epilog names `timelog spp` / `timelog resolve`
  as the way to fix conflicts, only on the user's word.

- [ ] **Step 1: Failing test** `test_every_command_has_help_with_an_example`: walk
  `build_parser()`'s sub-parsers (and `alias`'s), assert `description`, `"Examples:"` and
  `"timelog "` in `format_help()`, and every non-help action has `help`.
- [ ] **Step 2: Run** `python3 -m pytest -q tests/test_cli_help.py` — FAIL.
- [ ] **Step 3: Write the help texts.**
- [ ] **Step 4: Docs.**
  - `host/AGENTS.md`: replace the command block with "Run `timelog --help`, then
    `timelog <command> --help`" (keep `{{CLI}}`); add rows for `spp/<week start>.json` (extension
    only) and `resolved.json` (`timelog resolve` only); new section "Conflicts and invalid cells":
    `timelog spp`, then `resolve --spp` / `--mine` or `edit`, only on the user's word; keep rules and "Never".
  - `README.md`: parts table (panel: "shows the week, syncs"); Daily use without panel editing
    or dragging; holiday paragraph → `timelog add --alias holiday …`; step 3 → the three looks and
    "ask your agent"; data table rows for the two new files.
  - `docs/design.md`: Bridge commands list (`week`, `stamp`, `save_load`, `save_calendar`,
    `append_log`, `save_projects`); Calendar "Meetings into hours" and holiday paragraphs (CLI
    only); Sync section step 2–3 (no question; conflicts through the agent; settling); Data list
    gains `spp/` and `resolved.json`; drop "set_cell refuses…" from Concurrency.
  - `PRIVACY.md`: the folder list mentions the copy of the SPP week and the resolved records;
    regenerate `docs/privacy.html`.
- [ ] **Step 5: Run** both full suites (Global Constraints) — PASS, including `test_privacy_page.py`.
- [ ] **Step 6: Hygiene check:** grep `git diff 0fbd258 -- .` for customer and company names (the
  list is kept outside the repo), the company SPP host, personal paths and emails → nothing.
- [ ] **Step 7: Commit** `docs: CLI help is the command reference; read-only panel in the docs`
