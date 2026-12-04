# Read-only panel, conflicts through the agent — design (2.0.0, piece 1 of 4)

## Why

Editing the local timesheet in the side panel was a non-goal from the start; the controls crept
in because SPP's own UI is bad. The extension's job is: expose the timesheet as files on disk,
offer the `timelog` CLI, and push the timelog to SPP with one Sync click. People and agents
(Claude, Gemini, scripts) change the hours through the CLI or the files. That includes
resolving conflicts with SPP: the user talks to the agent ("take SPP's Tuesday", "keep mine"),
not to the panel.

The 2.0.0 pieces, in order: **1. this one**; 2. fast first load with a loading progress bar;
3. a progress bar for Sync; 4. a redesigned heartbeat (the 2 px poll line). Each gets its own
design.

## Goals

- The panel shows the week and its sync state; it writes nothing to `entries.csv` by itself.
- An agent can see what SPP holds now, which cells conflict or are invalid, and resolve each
  conflict either way, through the CLI.
- One Sync button whose look tells the state at a glance.
- The CLI's `--help` is the command reference; AGENTS.md stops listing commands.

## Non-goals

- Any editing in the panel, including per-cell "Remove entry" / "Restore SPP".
- Duplicate-line support (still parked).
- Loading speed, progress bars, heartbeat (pieces 2–4).
- Changing `entries.csv`'s format.

## Anti-goals

- Sync overwriting an SPP change the user never agreed to. A conflict stays blocking until the
  agent (on the user's word) resolves it.
- Two places to resolve conflicts.

## Decided with the user

### Removed from the panel

Cell editor (hours / description / note inputs, Remove entry, Restore SPP), Enter PTO
(`PtoForm`), (+) per project, + Add project, `LinePicker`, drag and drop of meetings, `DropBox`,
"Enter 8 h" on a holiday, `extraLines` (lines added without hours), the panel's `set_cell`
writes, and the week-level question (Overwrite with my timelog / Keep SPP's / Cancel).

### Kept, read-only

- Week grid with cell states and totals.
- A cell click shows its details: state, reason, SPP / timelog / last-Sync values, and what to
  do (see "Blocked cells" below).
- Day view: that day's meetings (✓ ★ ?, used / free, Only accepted), no dragging. Holiday
  marks (🇨🇿🎉) in the headers; the day view names the holiday, without an Enter button.
- Calendar fetch and "last fetched", ⚙ (Sync log, Sync project list, folder, calendar address),
  Keep access bar.

### One Sync button, three looks

```
1) Blocked (red)     [ ⚠ 2 conflicts, 1 invalid — ask your agent ]  disabled
2) In sync (green)   [ ✓ In sync with SPP ]                          disabled
3) Ready (blue)      [ ← Sync 5 entries to SPP ]                     clickable
```

- Blocked: any `sppChanged` or `invalid` cell. The label counts them.
- In sync: every cell `same`.
- Ready: at least one `toSpp`, nothing blocking. Sync writes exactly the `toSpp` cells.
- Not sync states, shown as a neutral disabled button with a reason line: week locked
  ("Locked: submitted or approved"), unsaved edits in the SPP page ("Save or discard your SPP
  edits first"), a load or Sync running.

### Conflicts are resolved through the agent (option A)

- **Take SPP's:** the agent copies SPP's value into `entries.csv` → the cell becomes `same`.
- **Keep mine:** the agent records that this SPP value may be overwritten → the cell becomes
  `toSpp` and the next Sync writes the timelog's value. If SPP holds a different value by the
  next load, the record no longer matches and the cell is a conflict again.

Both are one idea (builder's call, after review): **resolving = acknowledging SPP's change.**
`resolve` records SPP's current cell as seen; while SPP still holds it, the plan uses it as that
cell's base. Then `--mine` gives `spp = base ≠ local` → `toSpp`, and `--spp` gives `same` now
and `toSpp` (not a conflict) if the timelog changes later — even before the panel has loaded
the week again.

### CLI help instead of an AGENTS.md command list

Every `timelog` command and sub-command gets a real `--help`: what it does, each option, and
one or two examples (argparse `description` + `epilog`, `RawDescriptionHelpFormatter`).
`host/AGENTS.md` keeps the files table, the entry rules and the "never" list, and replaces the
command block with "run `timelog --help`, then `timelog <command> --help`". It also says that
conflicts and invalid cells are fixed with `timelog spp` / `timelog resolve`, only on the
user's word.

## Design

### New files in the data folder

| File | Written by | Contents |
|---|---|---|
| `spp/<week start>.json` | panel, on every load of that week (a load reads SPP anyway; one small file) | `timesheet_id`, `week_start`, `read_at` (when the panel last read SPP), `locked`, `lines[]` (project, task, time_type, `cells` by date: hours, description, note) — what SPP holds now |
| `resolved.json` | `timelog resolve` (`--spp` and `--mine`); the panel folds and prunes it | `{ "<week start>": { "<cell key>": <SPP cell acknowledged> \| null } }` (null = SPP has no entry there, e.g. it deleted one) |

Cell key = `project␟task␟time_type␟date` (the `\u001f` key `spp-state.json` already uses).
`spp-state.json` stays as it is (the base, keyed by timesheet id); the CLI reads it, never
writes it.

### Plan rules (`plan.ts`, mirrored in Python)

Existing states and order stay, with two additions:

1. **Resolved:** when `resolved[week][key]` equals SPP's current cell (`equal()`, null = null),
   it replaces that cell's base before the states are computed. A record that no longer matches
   SPP is ignored (a fresh conflict).
2. **Time type per task:** checked, like the note check, only on cells that would be written
   (`toSpp`, including resolved ones): a local time type not in its task's `time_types` in
   `projects.json` → `invalid`, "time type <x> is not allowed for task <y>"; a project or task
   not in the catalog → `invalid`, "not in your project list". `same` and `sppChanged` cells are
   never made invalid by it, so an old week on a project that left the list does not get stuck
   (builder's call, after review). `resolve --mine` refuses when the cell would be invalid once
   it is `toSpp`.

`resolve(decision)` goes; Sync writes the `toSpp` cells. The "keep" path and its `entries.csv`
rewrite go with the question.

### Settling agreed cells (base)

Problem: after "take SPP's" the cell is `same`, but the base still holds the old value. The
next local change would then look like an SPP change (`spp ≠ base`) and block again. Rule (my
call): on every load, for each cell in state `same`, the panel sets the base cell to SPP's
value (both empty → base cell removed) and writes `spp-state.json` if that changed anything.
"SPP and timelog agree" is exactly what the base means, so this is what a Sync would record.

### Pruning `resolved.json`

On load, a record that matches SPP's current cell is folded into `spp-state.json` (it becomes
the base) and removed; a record that no longer matches SPP is removed (fresh conflict). Until
the panel loads the week, the CLI applies the records itself (rule 1), so the agent loop works
with the panel closed. Panel and CLI each read-modify-write `resolved.json` with an atomic
replace; a lost record only brings the conflict back.

### CLI

- **`timelog spp [--week D | --date D]`** (default this week): reads `spp/<week>.json`,
  `spp-state.json` (base for that timesheet id), `entries.csv`, `resolved.json`,
  `projects.json`, computes the same states as the panel, and prints every cell that is not
  `same`: short key, state, line, date, SPP value, timelog value, last-Sync value, reason, and
  the timelog entry ids of that cell. `--json` for agents. The header always says "SPP as read
  at <read_at>"; older than an hour adds "open this week in SPP with the panel to refresh"
  (builder's call). No snapshot → error: open the week in SPP with the panel.
- **`timelog resolve <key> --spp`**: replaces that cell's entries in `entries.csv` with SPP's
  value (one new entry, or none if SPP has none) and writes the record. Refuses unless the cell
  is `sppChanged`.
- **`timelog resolve <key> --mine`**: writes the record to `resolved.json`. Refuses unless the
  cell is `sppChanged`, and when the cell would be invalid as `toSpp`.
- Short key: first 6 hex of SHA-1 of the cell key; `resolve` recomputes the week's keys and
  refuses an unknown or ambiguous one.
- **`check_catalog`**: the time type is checked against the task's `time_types`, not the
  project's union.
- Help texts for every command (see above).

### Panel

- `load()` writes `spp/<week>.json` when the signature changed, settles agreed cells, prunes
  `resolved.json`, reads `resolved.json` for the plan.
- Cell details for a blocked cell: conflict → "Ask your agent to take SPP's or keep yours
  (`timelog spp --week <start>`)"; invalid → the reason plus the fix, e.g.
  `timelog edit <id> --note "…"`, or for duplicate SPP lines "fix in SPP: one line per task".
- `store.ts`: `set_cell` and the meeting record it wrote go; `save_week` stays only for what
  Sync still needs (base write, `used.json` pruning); new commands for the snapshot and
  `resolved.json`.

### Tests

- Python/TypeScript parity: the same fixtures (SPP week, entries, base, resolved, catalog)
  through `plan.ts` and the CLI give the same states and reasons.
- Plan: resolved → `toSpp`; resolved but SPP changed again → `sppChanged`; wrong time type per
  task → `invalid`; settling agreed cells.
- CLI: `spp` listing and `--json`; `resolve --spp` / `--mine` and their refusals;
  `check_catalog` per task; every command's `--help` has an example.
- Panel: the three button looks and the neutral disabled reasons; no editing controls remain
  (no inputs in the grid area, no `set_cell` message sent).
- `test/boundary.test.ts` unchanged and green.

### Docs

README (daily use, what the panel does, data files), `docs/design.md` (Sync section, new
files, "Bridge" commands), `host/AGENTS.md` (as above), `PRIVACY.md` + `docs/privacy.html`
(regenerate with `scripts/privacy_html.py`) for the new files, store screenshots in
`extension/demo/` re-shot.

## Approaches considered

- **Conflict resolution — A (chosen): the agent marks "keep mine"** via `timelog resolve
  --mine`; all conflict handling stays with the agent.
- B: a small "Overwrite SPP anyway" link in the panel — simpler, but brings resolution back
  into the panel.
- Earlier: keep the week-level question (Overwrite / Keep SPP's) and add the agent route next
  to it — two ways to do one thing; dropped once the user chose a blocking Sync button.

## Left to the builder

- Exact wording and colours of the button looks (piece 4 revisits the visual design).
- Layout of `timelog spp`'s text output.
- Whether `save_week` survives as a command or splits into smaller ones.
