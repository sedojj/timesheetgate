# Timesheetgate — Make Minutes Multiply

Stop clicking through SuiteProjects Pro (SPP) timesheets. Keep your hours in a plain local
file, let Claude (or any agent, script or app) maintain it, and sync it into SPP with one
click.

- **Never submits.** It only saves; "Save & Submit" stays yours. A test enforces this.
- **Local first.** Your hours live in `entries.csv` in a folder you choose (suggested:
  `~/Timesheetgate`). No server, no external service, no API key.
- **Nothing to install but the extension.** The side panel reads and writes the folder
  directly (Chrome's File System Access API). No admin rights; macOS and Windows.
- **Any SPP account.** Works on whichever `*.netsuitesuiteprojectspro.com` timesheet is open
  in Chrome, with your normal login.

## How it fits together

```mermaid
flowchart LR
  claude["Claude plugin<br/>(timelog-claude)"] --> cli["timelog command<br/>checks the rules"]
  agents["Gemini · Codex<br/>scripts · apps"] --> cli
  you["You, by hand"] --> file
  cli --> file
  subgraph folder["Your data folder · ~/Timesheetgate"]
    file[("entries.csv<br/>your hours")]
    cal[("calendar/<br/>your meetings")]
  end
  agents -. "reads as reference" .-> cal
  file <--> panel["Timesheetgate<br/>side panel"]
  panel <-- "saves on your click, never Submit;<br/>reads hours typed in SPP" --> spp["SuiteProjects Pro<br/>timesheet"]
  panel -. "fetches" .-> gcal["Google Calendar<br/>(optional)"]
  gcal -. "read-only" .-> cal
```

| Part | Folder | What it does |
|---|---|---|
| Chrome extension | `extension/` | Side panel next to the SPP timesheet: shows the week and what Sync will do, syncs. Never edits your hours |
| `timelog` command | `cli/` | Optional. The one interface for agents, scripts and apps; checks every rule before it writes. Installed by `host/install.sh` |
| Calendar script | `calendar/` | Optional. Apps Script that returns your meetings to the panel, read-only (see below) |
| Agent guide | `host/AGENTS.md` | Rules for any AI agent or person editing `entries.csv` |

The Claude Code plugin is a separate repo, [timelog-claude](https://github.com/sedojj/timelog-claude):
it logs which client each chat worked on and runs the daily review — through the `timelog`
command, like any other client.

## Install

**From the Chrome Web Store (unlisted):**
[Timesheetgate — Make Minutes Multiply](https://chromewebstore.google.com/detail/timesheetgate-%E2%80%94-make-minu/fehpmdbffllepobeoafpfogddgcmpido)
— install it, then continue with step 3 below (choose the data folder). Updates come
automatically. Release notes: [GitHub releases](https://github.com/sedojj/timesheetgate/releases).

**From source** (for development; needs Node.js):

1. **Build the extension**
   ```bash
   cd extension && npm ci && npm run build
   ```
2. **Load it:** `chrome://extensions` → turn on *Developer mode* → *Load unpacked* →
   choose `extension/dist`.
3. **Choose the data folder:** open an SPP timesheet, click the toolbar icon, then
   **Choose folder**. Create a folder named `Timesheetgate` in your home folder — the
   `timelog` command and the Claude plugin use `~/Timesheetgate` by default. Change it under ⚙.
   **Then, once:** click **Keep access** in the panel's yellow bar (or open
   `chrome-extension://<extension id>/sidepanel/sidepanel.html` in a tab), click in that tab and
   choose **Allow on every visit**. Without it Chrome drops the access a few seconds after each
   click, and the panel asks for a click before it can read the file again.
4. **Optional, the `timelog` command** (for agents, scripts and the Claude plugin; needs
   Python 3; macOS and Linux):
   ```bash
   sh host/install.sh
   ```
   It installs `timelog` in `~/.local/bin` and copies the agent guide to
   `~/Timesheetgate/AGENTS.md`. An old `~/.timelog` folder moves to `~/Timesheetgate` once.
   **If you chose another folder in the panel**, set `TIMELOG_HOME` to it (for example in
   `~/.zshrc`: `export TIMELOG_HOME="$HOME/Documents/Timesheets"`), then run the installer.
5. **Optional, for Claude Code users:** install
   [timelog-claude](https://github.com/sedojj/timelog-claude).

After a code change: `npm run build` in `extension/`, then reload the extension in
`chrome://extensions`.

### Optional: your Google Calendar

The panel can save your meetings into the data folder (`calendar/<Sunday>.json`, one file per
SPP week), so agents can suggest entries from them. It reads through a small Apps Script that
runs under your own Google account, so no Google Cloud project is needed.

1. Open [script.google.com](https://script.google.com) → **New project**.
2. ⚙ **Project Settings** → tick **Show "appsscript.json" manifest file in editor**. Replace
   `appsscript.json` and `Code.gs` with the files in [`calendar/`](calendar/). The manifest
   limits the script to read-only calendar access.
3. **Deploy** → **New deployment** → ⚙ → **Web app**: *Execute as* **Me**, *Who has access*
   **Only myself** → **Deploy**, and allow the access ("See and download any calendar…").
4. Copy the **Web app URL** (ends with `/exec`) into the panel: ⚙ → *Calendar* → *Script address*
   → **Save**.

The panel fetches the open timesheet's week (or this week, with no timesheet open) when it opens
and when you open another week. A week fetched less than an hour ago is not fetched again when
you go back and forth; left open, the panel refreshes the shown week once an hour. ⚙ →
*Calendar* → *Last fetch* shows when, and **Refresh** always fetches. It
uses your Google login in Chrome. After you change the script: **Deploy** → **Manage deployments** → ✎ →
*Version*: **New version** (not the existing one); the URL stays.

**Public holidays.** The script also reads the public-holiday calendars in your Google
Calendar list (Google adds your country's one by default; more under *Other calendars* →
*Browse calendars of interest*). A day off shows in the grid header with its flag, e.g.
"Tue 17 🇨🇿🎉" (its name shows on hover). Enter it like any other entry, by you or your agent:
`timelog add --alias holiday --hours 8 --description "Public holiday CZ" --note "<its name>" --date …`.
Set that line once: `timelog alias set holiday --project "…" --task "…" --time-type "…"` (for
example your time-off project's company-holiday task).

## Daily use

1. **Log hours** any way you like:
   - in Claude: "log 1.5 h to acme", or "review today" at the end of the day;
   - with the command: `timelog add --alias acme --task "…" --hours 1.5 --description "…" --note "…"`
     (`timelog --help` lists every command, each with examples);
   - from your calendar: `timelog meetings` lists a day's meetings with your answer and whether
     they are logged; your agent logs the ones you confirm (`timelog add --meeting`);
   - with another agent: tell it to read `~/Timesheetgate/AGENTS.md` first.

   The side panel shows your hours but never changes them: editing is the agents' and the
   command's job.
2. **Open the week** in SPP and click the toolbar icon. The panel shows the week grouped by
   project: plain numbers are in sync, a pill (**←3**) is what Sync will write, amber is a cell
   SPP changed, red one that cannot be saved; rows Sync deletes (empty lines) are greyed out.
   It updates by itself. Click a cell for its hours, description and note, and for a blocked
   one what fixes it.
3. **Press the button** at the bottom. It tells what it can do, and the line under it says what
   exactly:
   - **SYNC** (red, pulsing) — "← Sync 5 entries to SPP": your timelog goes to SPP;
   - **✓** (green) — "In sync with SPP": nothing to do;
   - **⚠** (striped cover) — "⚠ 2 conflicts": SPP changed since your last Sync (hours typed or
     corrected in SPP), or an entry cannot be saved. Sort it out with `timelog spp`, and on your
     word `timelog resolve` takes SPP's value or keeps yours (an agent can do it for you).
     Nothing in SPP is overwritten without that;
   - **🔒** — the week is submitted or approved: nothing is written.

   Under it, the heartbeat beats once per check of your files (every 5 s); a flatline means
   nothing syncs (unsaved edits in SPP, no folder access, a locked week). ⚙ in the corner opens
   Settings: the data folder, the project list (**Sync now**), the calendar and the Sync log.
4. **Submit in SPP** when the week is complete.

## Rules SPP enforces (the tools check them for you)

- Project, task and time type must match SPP's names exactly. The extension keeps the list in
  `projects.json` and updates it by itself, without freezing SPP: new projects on every load,
  everything once a day; ⚙ → *Project list* → **Sync now** does it at once.
- Every hour entry needs a description **and** a note; SPP rejects the whole save otherwise.
- Hours in half-hour steps; SPP rounds anything else.
- A submitted or approved week is locked; the panel shows it and writes nothing.

## Data in `~/Timesheetgate/` (or the folder you chose)

| File | Contents |
|---|---|
| `entries.csv` | Your hour entries: `id,date,project,task,time_type,hours,description,note` |
| `projects.json` | Your SPP projects, tasks and allowed time types |
| `mapping.json` | Aliases ("acme", "pto") |
| `config.json` | Optional: `hour_step` (default 0.5) |
| `spp-state.json` | What SPP held at the last Sync |
| `spp/<Sunday>.json` | What SPP holds now, as the panel last read that week |
| `resolved.json` | Conflicts you settled with `timelog resolve`, until the panel has used them |
| `calendar/<Sunday>.json` | Optional: your meetings of that SPP week, as last fetched |
| `calendar/used.json` | Meetings turned into hours (by the panel or `timelog add --meeting`) |
| `claude/` | Claude Code activity (timelog-claude plugin only) |
| `AGENTS.md` | The agent guide |

Nothing here is sent anywhere except into your own SPP timesheet.

## Limits

- New timesheet lines are saved all at once, like SPP's page does when you fill several draft
  lines.
- The `timelog` command installer is for macOS and Linux; on Windows run
  `python cli/timelog.py` directly. The extension itself works on both.
- The side panel assumes it sits right of the page: ← means "to SPP".

## Versions and releases

The version is set by hand in `extension/manifest.json` as `major.minor.fix`:

- **fix** (1.0.**1**): bug fixes only;
- **minor** (1.**1**.0): new features; existing files and commands keep working;
- **major** (**2**.0.0): a change your tools must adapt to, such as a new `entries.csv` format.

Every Chrome Web Store upload is a GitHub release with the same version, and only those:

1. Raise `version` in `extension/manifest.json`, commit.
2. `cd extension && npm run build:store` → `timesheetgate-<version>.zip`.
3. Upload that zip in the Chrome Web Store dashboard and submit it for review.
4. Tag the commit `v<version>` and create the GitHub release with the same zip and short notes.

Unpacked builds (`npm run build`) show e.g. "1.0.0 dev · 464d772 · 27 Nov 18:50" in
`chrome://extensions` (commit and build time; `*` = uncommitted changes), so you can tell a
reload picked up new code; store builds show only the version.

The store accepts only a higher version than the last one. Versions before 1.0.0 (0.95) came
from the commit count. Details for the store listing: [docs/chrome-web-store.md](docs/chrome-web-store.md).

## Development

```bash
cd extension && npm test && npx tsc --noEmit   # extension: vitest + types
python3 -m pytest -q                          # CLI, store and installer (from the repo root)
node extension/icons/render.js                # re-render the icon PNGs from icon.svg
```

Design and findings about the SPP page: [docs/design.md](docs/design.md).
Publishing for colleagues (unlisted store listing): [docs/chrome-web-store.md](docs/chrome-web-store.md).
Privacy: [PRIVACY.md](PRIVACY.md).
The `recorder/` extension is the throwaway tool used to learn how SPP saves.
