# Timelog — instructions for AI agents and people

This folder (`~/Timesheetgate/` by default, or `$TIMELOG_HOME`) holds your timesheet entries for NetSuite SuiteProjects Pro
(SPP). The **Timesheetgate** Chrome extension syncs them into the SPP timesheet when you click
**Sync** in its side panel. It never submits a timesheet.

If you are an AI agent (Gemini CLI, Codex, Claude, …): read this whole file before you
change anything here.

## Files

| File | What it is | Who changes it |
|---|---|---|
| `entries.csv` | Your hours: one row per hour entry | You, an agent, or the CLI |
| `projects.json` | Your SPP projects, their tasks and allowed time types | The extension only |
| `mapping.json` | Short names (aliases) for projects | `timelog alias set` |
| `spp-state.json` | What SPP held at the last Sync | The extension only |
| `spp/<Sunday>.json` | What SPP holds now, as the panel last read that week (`read_at`). Read it through `timelog spp` | The extension only |
| `resolved.json` | Conflicts the user settled, until the panel has used them | `timelog resolve` only |
| `calendar/<Sunday>.json` | Optional: the user's meetings of that SPP week (`events`: `start`, `end`, `title`, `description`, `attendees`, `my_status`, `creators`, `created_by_me`, `guests_visible`, `id` shared by a recurring series; `my_status` OWNER is unreliable — Google reports it for events merely on the user's calendar, so trust `created_by_me` or the `status` of `timelog meetings`). Public holidays have `holiday: true`, `date`, `calendar` and `calendar_id`; only `description` "Public holiday" is a day off. Read it to suggest entries; never log a meeting the user has not confirmed | The extension only |
| `calendar/used.json` | Meetings already turned into hours: `"<event id>\|<date>"` → the line. A meeting counts as used only while that cell still has hours; do not apply this rule yourself, use `timelog meetings` | The panel, `timelog add --meeting` |
| `claude/` | Claude Code activity log (timelog-claude plugin) | That plugin only |
| `config.json` | Optional settings (`hours_per_day`, `workdays`, `hour_step`) | You |

## Rules for an entry

An hour entry is one day's hours on one timesheet line. A line is project + task + time type.

1. **Exact SPP names.** `project`, `task` and `time_type` must match the text in
   `projects.json` character for character, e.g. project `Example Co : Example Project`,
   task `9: Kickoff and Workshops [Mobilize]`, time type `Billable`. The time type must be
   one listed for that task. Never invent a name; if the project is missing, the list is
   out of date: open a timesheet in SPP with the extension's side panel to refresh it.
2. **Description and note are both required.** SPP rejects the whole save if one hour entry
   lacks either. Keep them short and readable for the client.
3. **Hours in half-hour steps** (0.5, 1, 1.5 …), more than 0 and at most 24. SPP rounds
   other values.
4. **Dates** as `YYYY-MM-DD`. SPP weeks run Sunday to Saturday.
5. **Only write hours the user agreed to.**

## Preferred: use the CLI

The `timelog` command checks every rule above before it writes. It needs only Python 3.
If it is not on the PATH, use its full path: `{{CLI}}`.

Run `timelog --help` for the commands, then `timelog <command> --help` for each one's options
and examples. The help is the reference; it is kept up to date with the command.

`--date` also accepts `today` and `yesterday`. Errors exit with code 2 and say what is wrong.

## Without a shell: edit `entries.csv` directly

Only if you cannot run the CLI. Keep the header and the column order:

```csv
id,date,project,task,time_type,hours,description,note
3f9a1c2e,2026-11-12,Example Co : Example Project,9: Kickoff and Workshops [Mobilize],Billable,1.5,Workshop prep,Agenda and slides
```

- `id`: any unique text; 8 lowercase hex characters like the CLI writes. Never reuse or
  change an existing id.
- Quote fields that contain commas, quotes or line breaks (standard CSV). UTF-8.
- Two rows for the same line and day are fine: Sync adds the hours and joins the texts.
- Do not touch rows of other weeks unless asked.
- Close the file before the user clicks Sync; while the side panel is open it reloads the
  file by itself.

## Entries from meetings

When an entry comes from a calendar meeting, pass `--meeting <event id>` (the meeting's date
as `--date`), so the panel shows it as used. List meetings with `timelog meetings`; skip the
ones with `used` set. Only log meetings the user agreed to.

## What Sync does with your changes

- New or changed rows go to SPP; rows you delete are cleared in SPP.
- The side panel only shows the week and syncs it; it never changes `entries.csv`. All edits go
  through the CLI or this file.
- Sync is blocked while the week has a conflict or an invalid cell (see below).

## Conflicts and invalid cells

A **conflict** is a cell SPP changed since the last Sync (someone typed or corrected hours in
SPP). An **invalid** cell cannot be saved: description or note missing, a time type the task
does not allow, a line not in `projects.json`, or several SPP lines for the same task.

1. `timelog spp` lists them with a short key (`--json` for the details and entry ids).
2. Show the user SPP's and the timelog's value, and ask which one is right.
3. Only on the user's word: `timelog resolve <key> --spp` (take SPP's) or
   `timelog resolve <key> --mine` (keep the timelog's; the next Sync writes it). Invalid cells:
   fix the entry with `timelog edit`. Duplicate SPP lines are merged in SPP by the user.

`timelog spp` works from the panel's last read of SPP; if it says the copy is old, ask the user
to open that week in SPP with the panel.

## Never

- Never edit `projects.json`, `spp-state.json`, `spp/`, `resolved.json` or anything in `claude/`.
- Never submit a timesheet, or tell the user Sync does — it only saves.
