# Panel look — design (2.0.0, pieces 3 and 4: Sync progress, heartbeat, and the visual revision)

## Why

After piece 1 the panel only shows the week and syncs it. Its look was still the old editor's:
a plain grid, a small button somewhere below, a 2 px poll line at the top. The user shaped a new
look in a throwaway try-out (2026-12-04/05, uncommitted in `App.tsx`, `Heartbeat.tsx`,
`sidepanel.css`); this piece builds it properly, with tests, and folds in pieces 3 (Sync progress)
and 4 (heartbeat) as far as they were decided.

## Decided with the user (all seen in the try-out)

**Footer, always at the bottom of the panel** (also on the no-timesheet and setup screens); the
table scrolls above it.
- A round **launch button**, 84 px (68 px on panels lower than 700 px). Looks: ready = red,
  glossy, pulsing ring, "SYNC"; blocked = yellow-black striped cover with ⚠; in sync = green ✓;
  locked = 🔒; neutral/grey otherwise. While a load or Sync runs longer than 0.3 s, the ring spins.
- The footer's divider runs through the middle of the button and bends around it in a half
  circle: the button pokes out of the footer.
- Under the button two fixed lines (space reserved, so nothing jumps): **line 1** the caption
  (what the button does or why not: "← Sync 5 entries to SPP", "⚠ 2 conflicts, 1 invalid",
  "✓ In sync with SPP", "🔒 Submitted or approved", "Save or discard your edits in SPP first");
  **line 2**, one text, in this order: what is running now → what to do next / what Sync will do
  ("Thu 15 · Sales Support: 0.5 h → SPP · +2 more · removes 1 empty row"; for a blocked week the
  first problem cell, clickable, "· +N more"; "Submit in SPP when the week is complete";
  "Nothing will be written.") → the last result ("Saved to SPP (not submitted).").
- No "ask your agent": the button says what is wrong, not who fixes it.
- **Heartbeat** right under the lines: a canvas sweep, a leading dot crossing the panel in exactly
  one poll interval (5 s), drawing a flat line with one beat in the middle — the moment of the
  check — and the trace fading out about 2.5 s behind the dot. One continuous animation, re-anchored
  on each check. While Sync saves: quick green beats. **Flatline** (grey) when nothing syncs:
  unsaved SPP edits, folder access lost, locked week, no timesheet open, no folder chosen.
  The old 2 px line at the top goes.
- **⚙** in the footer's top-right corner (below the divider), 20 px.

**Settings: a sheet over the whole panel** (✕, Esc or a click outside closes it), grouped and
ordered: DATA (Folder — "Change…" / blue "Choose…" when none; Project list — "updated …",
"Sync now"), CALENDAR (Script address + Save; Last fetch + Refresh), DIAGNOSTICS (Sync log, Copy,
the log itself). Rows: name · value · button, a grey help line under each. The calendar line and
the Sync log leave the main screen; "Show Sync log" goes.

**Setup screen** (no folder yet): a large round ⚙ in the middle with "Set up Timesheetgate" and the
folder hint, opening Settings; the footer below ("Set up first", flatline).

**Table** (same density as before): one frame with rounded corners, light 1 px lines, light grey
header and project rows, project names in small grey capitals, tabular numbers; in-sync cells
plain; a cell Sync changes shows its value in a coloured pill (blue to SPP, amber SPP changed, red
invalid); no legend. Totals: day totals plain; the first cell "Total · 30.5 h", green at exactly
40 h (fixed for now). Rows Sync deletes (empty lines, empty copies, lines whose last hours it
clears) show greyed and struck through with why. No day view: header clicks do nothing; a
holiday's name shows on hover.

**Cell details: a popup** under the clicked cell (above it when there is no room), closed by a
click elsewhere, Esc or scrolling: one line `2 h · description · note`; for a conflict two lines
(Timelog / SPP); the fix hint for a blocked cell.

## Non-goals

- Piece 2's catalog progress (its own design; this piece leaves line 2 and the ring ready for it).
- A configurable weekly target.

## Left to the builder

- Splitting `App.tsx` (the footer, the settings sheet and the popup are good candidates).
- Which try-out CSS survives as is; the `SPIKE` markers go.

## Tests

- Panel tests that the try-out broke (about 40) are rewritten to the new layout; the behaviour
  they guard stays (sync, folder access, calendar fetch, unsaved, locked, live reload).
- New: footer on every screen; line 2 order; popup open / close; settings sheet open / Esc /
  outside click; setup screen; greyed rows for rows Sync deletes; week total green at 40.
- Heartbeat: the mode per state (calm / fast / flat); drawing is not tested (jsdom has no canvas).

## Docs

README (daily use: the button's looks, the cell popup, settings), AGENTS.md ("ask your agent"
wording), store screenshots and the demo page's text (`extension/demo/`), `docs/chrome-web-store.md`.
