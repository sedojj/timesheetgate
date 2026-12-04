// The one Sync button's look, and what to do about a cell that blocks it. Conflicts and invalid
// cells are fixed through the agent or the timelog command, never in the panel.
import type { Catalog, CellPlan } from "../core/types";

export type Look = "blocked" | "same" | "ready" | "neutral";

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function syncButton(
  plans: CellPlan[],
  s: { locked: boolean; unsaved: boolean; busy: boolean; loading: boolean },
): { look: Look; label: string; reason: string | null; enabled: boolean } {
  const off = (label: string, reason: string | null) => ({ look: "neutral" as const, label, reason, enabled: false });
  if (s.locked) return off("Sync", "Locked: submitted or approved. Nothing will be written.");
  if (s.unsaved) return off("Sync", "Unsaved changes in SPP — save or discard them first.");
  if (s.busy) return off("Syncing…", null);
  if (s.loading) return off("Loading…", null); // Sync would act on a week that is about to change
  const n = (state: CellPlan["state"]) => plans.filter((p) => p.state === state).length;
  const [conflicts, invalid, toSpp] = [n("sppChanged"), n("invalid"), n("toSpp")];
  if (conflicts || invalid) {
    const parts = [conflicts && count(conflicts, "conflict", "conflicts"), invalid && `${invalid} invalid`].filter(Boolean);
    return { look: "blocked", label: `⚠ ${parts.join(", ")} — ask your agent`, reason: null, enabled: false };
  }
  if (toSpp) return { look: "ready", label: `← Sync ${count(toSpp, "entry", "entries")} to SPP`, reason: null, enabled: true };
  return { look: "same", label: "✓ In sync with SPP", reason: null, enabled: false };
}

/** What fixes a blocked cell: words for the agent, or the command (one line per entry id). */
export function hintOf(p: CellPlan, ids: string[], weekStart: string, catalog: Catalog): string | null {
  const each = (cmd: (id: string) => string) => ids.map(cmd).join("\n");
  if (p.state === "sppChanged")
    return `Ask your agent to take SPP's value or keep yours. It sees this cell with: timelog spp --week ${weekStart}`;
  switch (p.state === "invalid" ? p.problem : undefined) {
    case "notes":
      return each((id) => `timelog edit ${id} --description "…" --note "…"`);
    case "time_type": {
      const project = catalog.projects.find((x) => x.name === p.project);
      const allowed = project?.tasks.find((t) => t.name === p.task)?.time_types ?? project?.time_types ?? [];
      return each((id) => `timelog edit ${id} --time-type "…" (allowed for this task: ${allowed.join(", ")})`);
    }
    case "unknown_line":
      return each((id) => `Not in your project list: ⚙ → Sync project list, or timelog edit ${id} --project "…" --task "…"`);
    case "duplicate":
      return "Several SPP lines for this task hold hours: merge them into one line in SPP.";
    default:
      return null;
  }
}
