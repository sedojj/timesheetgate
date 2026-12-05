# Fast first load, with progress — design (2.0.0, piece 2 of 4)

## Why

Opening the panel on a timesheet can take long and freezes the SPP tab in bursts. The cause is
the project list (`projects.json`): `src/page.ts` asks SPP's own synchronous lookups
`project_tasks` once per project and `pt_to_timetype` once per task — for 15 projects / ~300
tasks that is hundreds of blocking requests, each freezing the tab briefly. The panel waits for
all of it in `load()` (when the list is older than a day), and while it runs, `loadingRef` blocks
the 5 s `entries.csv` poll, so CLI edits don't show. And nothing tells the user what is going on:
⚙ → Sync now gives no feedback at all (the only spinner is under the settings sheet).

What the user dislikes most: "choppy and freezing".

## Goals

- The week shows at once, from the saved `projects.json`.
- Routine loads make no lookups, or only for projects that are new on the page.
- The full re-check runs at most once a day, in the background, without blocking the panel.
- Every project-list update shows its progress where the user looks: in ⚙ while it is open,
  under the button otherwise.

## Non-goals

- A CLI → panel "look this up" request (rejected earlier: not worth it).
- On-demand time-type lookups per task (not needed: new-only covers it).
- A Stop button for a running update (user: "B for now", without Stop).

## Anti-goals

- The panel freezing or waiting on the project list before it shows the week.
- A Sync that runs while the project list is being rewritten (Sync navigates the SPP tab, which
  would kill the update; and new lines need ids from the list).

## Decided (handover + user, 2026-12-05)

| When | Mode | What is looked up | Requests |
|---|---|---|---|
| Every load | `new` | compare the page's project `<select>` options (free) with `projects.json`; look up tasks and their time types only for projects not in the list; **adds only, never drops** (it is unknown whether SPP's list depends on the week) | 0 or a few |
| Once per panel open, at most once a day | `check` | each project's task list again; time types only for tasks that are new; tasks no longer offered are dropped | ≈ one per project |
| First run ever (no list written by the extension), or ⚙ → Project list → Sync now | `full` | everything, as today | all |

- **Not in `load()`'s way:** `load()` uses the saved list; the update runs separately and does not
  hold `loadingRef`, so the 5 s poll and reloads keep working. When it finishes it writes
  `projects.json` and re-plans the shown week (the list decides which cells are invalid).
- **Progress (option B):** the update reports progress page → content script → panel. One shared
  state, shown in two places:
  - in ⚙, the Project list row turns into the progress while it runs —
    `Updating · 5 / 15 projects` with a thin bar — and back to
    `updated 5 Dec, 02:31 · 2 new, 1 removed` when done; Settings stays open;
  - with ⚙ closed, line 2 under the button shows the same text, and the button's ring fills with
    the progress (it spins only while the total is unknown).
- **Sync waits** for a running update: the button keeps its look but is disabled, and line 2 says
  `Sync waits for the project list update · 5 / 15`.

## Design

### Page side (`src/page.ts`)

- The request carries the mode and what is known:
  `timelog:catalog-request` detail `{ mode: "new" | "check" | "full", known: { [projectId]: { tasks: { [taskId]: string[] /* time type ids */ } } } }`.
- `new`: tasks + time types only for project ids not in `known`.
  `check`: tasks for every project; time types only for task ids not in `known[project].tasks`.
  `full`: everything (today's code).
- The project list itself always comes from the page's `<select>` (free), as today. `check` and
  `full` keep only the projects offered now (same as today's full load); `new` keeps every known
  project and adds the new ones.
- A page without the project `<select>` (e.g. a submitted or approved week) answers
  `{ skipped: true }`; the panel ignores it silently (no failure shown).
- (Only the fallback runs here now; see "Lookups without freezing".) Progress events after every lookup: `timelog:catalog-progress` with
  `{ done: number, total: number, unit: "projects" }` — `total` is the number of projects to look
  up (known up front); `done` counts projects finished (their task and time-type lookups). Time-type
  lookups are part of a project's step, so the bar moves once per project.
- One running update at a time (as today); a second request while one runs gets that one's answer.
- The yield after each request (`MessageChannel`) stays.

### Lookups without freezing: our own async requests to `find.pl`

Recorded 2026-12-05 (⚙ → Sync now in the test week): SPP's `project_tasks` / `pt_to_timetype` are
synchronous `POST find.pl` requests — 306 of them for 15 projects (15 + 291), ~0.16 s each, 51 s
in a row, each freezing the tab. The same requests, sent by us with `fetch` (same origin, so the
SPP login comes along), freeze nothing and can run a few at a time.

| Lookup | Body (form-encoded, `;`-separated, as the page sends it) | Answer |
|---|---|---|
| tasks of a project | `action=project_tasks;uid=<uid>;app=ta;project=<project id>;language=;pt_args=<JSON, URL-encoded>;must_have=undefined;must_have_only=` | JSON `[null, ["<task name>", <task id>], …]` |
| time types of a task | `action=pt_to_timetype;uid=<uid>;app=ta;pt_id=<task id>` | script lines `o[++i]=['<name>','<id>'];` |

- `pt_args` = `{"-all_tasks":null,"-include_closed":0,"-exclude_closed_pta":"timesheet","-exclude_tasks":[],"-include_id_number":1,"-include_bookings":1,"-exclude_non_billable":0,"-none_option":0,"-user_id":<user id>}`.
- `<uid>`: the `uid` parameter of the timesheet page's own address. `<user id>`: the
  `projects_with_tasks_user` parameter in the model's project search URL (the same value in the
  recording). `<project id>`: the part after `:` of the `customer:project` option value. The URL:
  `find.pl` relative to the page.
- Runs in the content script (no MAIN-world script needed for it), at most 4 requests at a time;
  progress as above.
- Answers are parsed strictly (the JSON array; the `o[++i]=[…]` lines); anything else — HTTP
  error, a login page, an unexpected shape, a missing `uid` / user id — falls back to SPP's own
  synchronous functions (today's `page.ts`) for that update, and the Sync log says why.
- Never sends anything but these two read-only lookups.

### Content script (`src/content.ts`)

- Forwards `timelog:catalog-progress` to the panel with `chrome.runtime.sendMessage`
  (`{ type: "timelog:catalog-progress", done, total }`), like `timelog:unsaved` today.
- `loadCatalog(mode, known)` merges the page's answer into the known list for `new` / `check`
  (kept projects keep their known tasks and time types) — or builds it fresh for `full` — and
  returns the catalog plus a summary `{ added: number, removed: number }` (projects).
- The 60 s limit for the whole request becomes an idle limit: 30 s without a progress event.

### Panel (`src/sidepanel/App.tsx`, `index.tsx`)

- `Api.catalog(mode, known)` and `Api.onCatalogProgress(cb)` (filtered to the active tab, as
  `onUnsaved`).
- `load()` never awaits the project list. After a load it starts, without awaiting:
  `full` when the saved list is not the extension's (`source !== "extension"`), else `check`
  when its `checked` time is older than a day, else `new`.
  ⚙ → Sync now starts `full`.
- **One automatic attempt per panel** for `full` and `check` (as `catalogTriedRef` today): a failed
  one is not retried on the next reload (each attempt freezes the SPP tab); the failure shows in the
  Project list row and in line 2, and ⚙ → Sync now retries. `new` runs on every load, but costs
  nothing unless the page offers a project the list lacks.
- `projects.json` gets a `checked` time, set only by `check` and `full`; `updated` stays the time of
  the last change. "Older than a day" counts from `checked` (else every `new` would reset it and
  the daily check would never run). `new` writes the file only when it added something. The ⚙ row
  shows `checked`.
- Line 2's order (one text at a time): stopped (unsaved SPP edits, no folder access, locked) →
  `Sync waits for the project list update · 5 / 15` (or, with nothing to sync,
  `Updating project list · 5 / 15`) → other running work → what to do next → the last result.
- State `catalogRun: { mode, done, total } | null` and `catalogLast: { at, added, removed } | null`.
- When an update finishes: `save_projects`, then re-plan the shown week with the new list
  (no new SPP read); the Sync log gets `Project list: 2 new, 1 removed (15 projects, 42 s)`.
  A failure leaves the saved list and shows its message in the Project list row and in line 2.
- Sync: `sync()` returns while `catalogRun` is set; the button is disabled with its look kept.

### Tests

- async lookups: the bodies match the recorded ones byte for byte (fixtures with placeholder ids);
  answers parsed; at most 4 at a time; an unexpected answer falls back to the page's functions.

- page: `new` looks up only unknown projects; `check` re-reads tasks and looks up time types only
  for new tasks; `full` all; progress events count projects; one run at a time.
- content: merge keeps known tasks and drops what the page no longer offers; idle timeout.
- panel: the week shows before the update ends; the poll keeps working during an update; Sync
  waits; ⚙ row shows progress and the summary; line 2 shows progress with ⚙ closed; the mode
  choice (first run → full, daily → check, else new, Sync now → full).

## Approaches considered

- **Progress — B (chosen):** in the Project list row while ⚙ is open, under the button
  otherwise; one shared state.
- A: close ⚙ on Sync now and show progress only under the button — one place, but it throws the
  user out of Settings.
- C: a bar across the top of the whole panel — visible everywhere, but a third indicator next to
  the ring and the heartbeat.

## Builds on

The panel's new look (footer, line 2, ring, ⚙ sheet with the Project list row) — the visual
try-out, built properly with tests, comes first; this piece plans against it.

## Left to the builder

- Wording of the summary and failure texts; bar styling.
- How `known` is passed (ids only is enough).
