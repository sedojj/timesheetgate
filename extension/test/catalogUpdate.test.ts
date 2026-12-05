import { describe, expect, test } from "vitest";
import { buildCatalog } from "../src/core/catalog";
import { chooseMode, knownOf, mergeCatalog, type PageAnswer } from "../src/core/catalogUpdate";
import type { Catalog } from "../src/core/types";

const NOW = Date.parse("2026-12-05T12:00:00Z");
const H = 3600e3;
const page = (): PageAnswer => ({
  projectOptions: [["1:10", "Acme : One"], ["2:20", "Beta : Two"]],
  tasks: { "1:10": [["1: Build", "101"], ["2: Test", "102"]], "2:20": [["5: Run", "201"]] },
  timeTypes: { "101": [["Billable", "9"]], "102": [["Non-Billable", "7"]], "201": [["Billable", "9"]] },
});
const old = (more: Partial<Catalog> = {}): Catalog => ({
  ...buildCatalog(page().projectOptions, page().tasks, page().timeTypes, "2026-12-04T12:00:00Z"),
  checked: "2026-12-05T11:00:00Z", ...more,
});

describe("chooseMode", () => {
  test.each([
    ["first run (no list)", null, false, false, "full"],
    ["a list not written by the extension", { ...old(), source: "recording" as any }, false, false, "full"],
    ["checked 25 h ago", old({ checked: new Date(NOW - 25 * H).toISOString() }), false, false, "check"],
    ["never checked", old({ checked: undefined }), false, false, "check"],
    ["checked an hour ago", old(), false, false, "new"],
    ["already tried this panel", old({ checked: undefined }), true, false, "new"],
    ["a first run that failed: no second full on reloads", null, true, false, null],
    ["a recording's list after a failed full: none either", { ...old(), source: "recording" as any }, true, false, null],
    ["Sync now", old(), true, true, "full"],
  ] as const)("%s → %s", (_, c, tried, forced, mode) => {
    expect(chooseMode(c as Catalog | null, { triedThisPanel: tried, now: NOW, forced })).toBe(mode);
  });
});

test("knownOf gives task time types as ids", () => {
  expect(knownOf(old())).toEqual({ "1:10": { "101": ["9"], "102": ["7"] }, "2:20": { "201": ["9"] } });
});

describe("mergeCatalog", () => {
  const T = "2026-12-05T12:00:00Z";
  test("new adds what the page offers newly and drops nothing, even when the page offers fewer", () => {
    const answer: PageAnswer = { projectOptions: [["3:30", "Gamma : Three"]], tasks: { "3:30": [["1: Do", "301"]] }, timeTypes: { "301": [["Billable", "9"]] } };
    const r = mergeCatalog("new", old(), answer, T);
    expect([r.added, r.removed, r.changed]).toEqual([1, 0, true]);
    expect(r.catalog.projects.map((p) => p.name)).toEqual(["Acme : One", "Beta : Two", "Gamma : Three"]);
    expect([r.catalog.checked, r.catalog.updated]).toEqual([old().checked, T]);
  });

  test("new with nothing new changes nothing", () => {
    const r = mergeCatalog("new", old(), { projectOptions: page().projectOptions, tasks: {}, timeTypes: {} }, T);
    expect([r.changed, r.catalog]).toEqual([false, old()]);
  });

  test("check drops what the page no longer offers, keeps known time types, takes new tasks' from the page", () => {
    const answer: PageAnswer = {
      projectOptions: [["1:10", "Acme : One"]],
      tasks: { "1:10": [["1: Build", "101"], ["3: Ship", "103"]] },
      timeTypes: { "103": [["Billable", "9"], ["Non-Billable", "7"]] },
    };
    const r = mergeCatalog("check", old(), answer, T);
    expect([r.added, r.removed]).toEqual([0, 1]);
    expect(r.catalog.projects).toEqual([{ name: "Acme : One", id: "1:10", time_types: ["Billable", "Non-Billable"],
      tasks: [{ name: "1: Build", id: "101", time_types: ["Billable"] }, { name: "3: Ship", id: "103", time_types: ["Billable", "Non-Billable"] }] }]);
    expect(r.catalog.checked).toBe(T);
  });

  test("full is the page's answer as buildCatalog makes it, with checked", () => {
    const r = mergeCatalog("full", null, page(), T);
    expect(r.catalog).toEqual({ ...buildCatalog(page().projectOptions, page().tasks, page().timeTypes, T), checked: T });
    expect([r.added, r.removed]).toEqual([2, 0]);
  });

  test("a project without tasks is kept, with no tasks", () => {
    const r = mergeCatalog("full", null, { projectOptions: [["4:40", "Delta : Four"]], tasks: { "4:40": [] }, timeTypes: {} }, T);
    expect(r.catalog.projects).toEqual([{ name: "Delta : Four", id: "4:40", time_types: [], tasks: [] }]);
  });
});

test("an answer with no tasks for any project, where the list had tasks, is refused", () => {
  const empty = { projectOptions: page().projectOptions, tasks: { "1:10": [], "2:20": [] }, timeTypes: {} };
  expect(() => mergeCatalog("check", old(), empty, "2026-12-05T12:00:00Z")).toThrow("SPP answered no tasks for any project; the list is kept");
  expect(mergeCatalog("full", null, empty, "2026-12-05T12:00:00Z").catalog.projects).toHaveLength(2); // nothing to lose
});

test("the same list in another order is no change", () => {
  const shuffled = { ...page(), projectOptions: [...page().projectOptions].reverse() };
  expect(mergeCatalog("check", old(), shuffled, "2026-12-05T12:00:00Z").changed).toBe(false);
});
