import { describe, expect, test } from "vitest";
import { hintOf, syncButton } from "../src/sidepanel/syncButton";
import type { CellPlan, CellState, Problem } from "../src/core/types";
import { CATALOG } from "./fixtures/catalog";

const P = "Acme Corp : Acme Impl", T = "15: Testing Support [Validate]", Y = "Billable";
const p = (state: CellState, problem?: Problem, reason?: string): CellPlan => ({
  key: "k", project: P, task: T, timeType: Y, date: "2026-10-12", state,
  ...(problem ? { problem, reason } : {}), spp: null, local: null, base: null,
});
const idle = { locked: false, unsaved: false, busy: false, loading: false, removals: 0 };

describe("syncButton", () => {
  test.each([
    ["locked wins, even with a conflict", [p("sppChanged")], { ...idle, locked: true },
      { look: "neutral", label: "Sync", reason: "Locked: submitted or approved. Nothing will be written.", enabled: false }],
    ["unsaved SPP edits", [p("toSpp")], { ...idle, unsaved: true },
      { look: "neutral", label: "Sync", reason: "Unsaved changes in SPP — save or discard them first.", enabled: false }],
    ["busy", [p("toSpp")], { ...idle, busy: true }, { look: "neutral", label: "Syncing…", reason: null, enabled: false }],
    ["loading", [p("toSpp")], { ...idle, loading: true }, { look: "neutral", label: "Loading…", reason: null, enabled: false }],
    ["conflicts and invalid", [p("sppChanged"), p("sppChanged"), p("invalid", "notes"), p("toSpp")], idle,
      { look: "blocked", label: "⚠ 2 conflicts, 1 invalid", reason: null, enabled: false }],
    ["one conflict", [p("sppChanged")], idle, { look: "blocked", label: "⚠ 1 conflict", reason: null, enabled: false }],
    ["only invalid", [p("invalid", "notes")], idle, { look: "blocked", label: "⚠ 1 invalid", reason: null, enabled: false }],
    ["ready, several", [p("toSpp"), p("toSpp"), p("same")], idle, { look: "ready", label: "← Sync 2 entries to SPP", reason: null, enabled: true }],
    ["ready, one", [p("toSpp")], idle, { look: "ready", label: "← Sync 1 entry to SPP", reason: null, enabled: true }],
    ["in sync", [p("same")], idle, { look: "same", label: "✓ In sync with SPP", reason: null, enabled: false }],
    ["only empty rows to remove", [p("same")], { ...idle, removals: 2 }, { look: "ready", label: "← Sync: remove 2 empty rows", reason: null, enabled: true }],
    ["one empty row to remove", [], { ...idle, removals: 1 }, { look: "ready", label: "← Sync: remove 1 empty row", reason: null, enabled: true }],
    ["entries and an empty row", [p("toSpp")], { ...idle, removals: 1 }, { look: "ready", label: "← Sync 1 entry to SPP", reason: null, enabled: true }],
    ["a conflict blocks removing too", [p("sppChanged")], { ...idle, removals: 1 }, { look: "blocked", label: "⚠ 1 conflict", reason: null, enabled: false }],
    ["empty week is in sync", [], idle, { look: "same", label: "✓ In sync with SPP", reason: null, enabled: false }],
  ] as const)("%s", (_, plans, s, want) => {
    expect(syncButton([...plans], s)).toEqual(want);
  });
});

describe("hintOf", () => {
  const W = "2026-10-11";
  test("a conflict: says so, with the command that settles it", () => {
    expect(hintOf(p("sppChanged"), ["e1"], W, CATALOG)).toBe(
      "SPP changed since your last Sync. Take SPP's value or keep yours:\ntimelog spp --week 2026-10-11");
  });
  test("missing texts: the edit command for each entry", () => {
    expect(hintOf(p("invalid", "notes"), ["e1", "e2"], W, CATALOG)).toBe(
      'timelog edit e1 --description "…" --note "…"\ntimelog edit e2 --description "…" --note "…"');
  });
  test("wrong time type: the command and the task's allowed types", () => {
    expect(hintOf(p("invalid", "time_type"), ["e1"], W, CATALOG)).toBe(
      'timelog edit e1 --time-type "…" (allowed for this task: Billable)');
  });
  test("not in the project list", () => {
    expect(hintOf(p("invalid", "unknown_line"), ["e1"], W, CATALOG)).toBe(
      'Not in your project list: ⚙ → Project list → Sync now, or timelog edit e1 --project "…" --task "…"');
  });
  test("duplicate SPP lines are fixed in SPP", () => {
    expect(hintOf(p("invalid", "duplicate"), [], W, CATALOG)).toBe(
      "Several SPP lines for this task hold hours: merge them into one line in SPP.");
  });
  test("nothing to fix", () => {
    expect([hintOf(p("same"), [], W, CATALOG), hintOf(p("toSpp"), ["e1"], W, CATALOG)]).toEqual([null, null]);
  });
});
