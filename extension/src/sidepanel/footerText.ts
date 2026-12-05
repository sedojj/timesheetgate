// The footer's texts: line 2 under the button (one text, in a fixed order) and the button's icon.
import type { CellPlan, SppWeek } from "../core/types";
import type { Look } from "./syncButton";

export type Stopped = "unsaved" | "access" | "locked" | "noSheet" | "noFolder" | null;
export type Line2 = { text: string; kind: "activity" | "next" | "problem" | "result" | "empty"; cell?: string };

const STOPPED: Record<Exclude<Stopped, null>, string> = {
  unsaved: "Nothing syncs until SPP's page has no unsaved edits.",
  access: "Click anywhere to get it back",
  locked: "Nothing will be written.",
  noSheet: "The panel follows the timesheet open in the SPP tab.",
  noFolder: "⚙ → Data → Folder → Choose…",
};

const fmt = (h: number) => String(Math.round(h * 100) / 100);
const day = (d: string) => new Date(d + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric" });
/** "4: Client Issue/Ticket Support - Non-Billable [Prof. Services]" → "Client Issue/Ticket Support". */
const short = (task: string) => task.replace(/^\d+:\s*/, "").replace(/\s+[-[(].*$/, "");
const hours = (c: CellPlan["spp"]) => (c ? `${fmt(c.hours)} h` : "none");
const more = (n: number) => (n > 0 ? ` · +${n} more` : "");
const rows = (n: number) => `${n} empty row${n === 1 ? "" : "s"}`;

/** Order: a notice (SPP's own page message, or "SPP saved, click to finish") → stopped → the
 *  project list update → other running work → what to do next / what Sync will do → the last result. */
export function line2(s: {
  stopped: Stopped; busy: boolean; activity: string | null; look: Look;
  plans: CellPlan[]; removing: number[]; week: SppWeek | null; status: string | null; notice?: string | null;
  catalog?: { done: number; total: number } | null; // a project list update running
  catalogError?: string | null; // the last update failed (until one succeeds)
}): Line2 {
  if (s.notice) return { text: s.notice, kind: "result" };
  if (s.stopped) return { text: STOPPED[s.stopped], kind: "next" };
  // A blocked week keeps its problem in view: it cannot sync anyway.
  if (s.catalog && s.look !== "blocked") {
    const n = `${s.catalog.done} / ${s.catalog.total}`;
    return s.look === "ready"
      ? { text: `Sync waits for the project list update · ${n}`, kind: "activity" }
      : { text: `Updating project list · ${n}`, kind: "activity" };
  }
  if (s.activity) return { text: s.activity, kind: "activity" };
  if (s.catalogError) return { text: `Project list not updated: ${s.catalogError}`, kind: "result" };
  if (s.look === "ready") {
    const todo = s.plans.filter((p) => p.state === "toSpp");
    const first = todo[0];
    if (!first) {
      const gone = (s.week?.lines ?? []).filter((l) => s.removing.includes(l.row) && !Object.keys(l.cells).length).map((l) => short(l.task));
      // Names only when every row has one (blank rows have none)
      return gone.length === s.removing.length
        ? { text: `Removes the empty ${gone.join(", ")} row${gone.length === 1 ? "" : "s"}`, kind: "next" }
        : { text: `Removes ${rows(s.removing.length)}`, kind: "next" };
    }
    const removes = s.removing.length ? ` · removes ${rows(s.removing.length)}` : "";
    // One or two changes by name; more as a summary (the table's pills show each one).
    if (todo.length <= 2) {
      const named = todo.map((p) => `${day(p.date)} · ${short(p.task)}: ${p.local ? `${fmt(p.local.hours)} h` : "cleared"}`);
      return { text: named.join("; ") + removes, kind: "next" };
    }
    const writes = todo.filter((p) => p.local), clears = todo.length - writes.length;
    const hoursTotal = fmt(writes.reduce((t, p) => t + p.local!.hours, 0));
    const parts = [writes.length && `${writes.length} entries · ${hoursTotal} h → SPP`, clears && `${clears} cleared`].filter(Boolean);
    return { text: parts.join(" · ") + removes, kind: "next" };
  }
  if (s.look === "blocked") {
    const bad = s.plans.filter((p) => p.state === "sppChanged" || p.state === "invalid");
    const first = bad[0];
    if (first) {
      const why = first.state === "sppChanged" ? `SPP ${hours(first.spp)}, timelog ${hours(first.local)}` : first.reason;
      return { text: `${day(first.date)} · ${short(first.task)}: ${why}${more(bad.length - 1)}`, kind: "problem", cell: first.key };
    }
  }
  if (s.look === "same") return { text: "Submit in SPP when the week is complete.", kind: "next" };
  return s.status ? { text: s.status, kind: "result" } : { text: "", kind: "empty" };
}

/** The button's face: a word for "you can press it", a symbol for every other state. */
export function iconOf(look: Look, s: { locked: boolean; busy: boolean; setup: boolean }): string {
  if (s.locked) return "🔒";
  if (s.setup) return "⚙";
  if (s.busy) return "SYNC";
  return { ready: "SYNC", blocked: "⚠", same: "✓", neutral: "…" }[look];
}
