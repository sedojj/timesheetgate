import { expect, test } from "vitest";
import { popupPosition } from "../src/sidepanel/CellPopup";

const view = { width: 400, height: 700 };
const size = { width: 300, height: 90 };

test("under the cell, centred on it", () => {
  expect(popupPosition({ top: 100, bottom: 126, left: 150, width: 60 }, view, size)).toEqual({ top: 132, left: 30 });
});

test("above the cell when there is no room below", () => {
  expect(popupPosition({ top: 600, bottom: 626, left: 150, width: 60 }, view, size)).toEqual({ top: 504, left: 30 });
});

test("kept inside the panel at the right and the left edge", () => {
  expect(popupPosition({ top: 100, bottom: 126, left: 350, width: 50 }, view, size).left).toBe(92);
  expect(popupPosition({ top: 100, bottom: 126, left: 0, width: 50 }, view, size).left).toBe(8);
});

test("never above the panel's top", () => {
  expect(popupPosition({ top: 40, bottom: 66, left: 150, width: 60 }, { width: 400, height: 120 }, size).top).toBe(8);
});

test("never below the panel's bottom when the cell itself is off-screen", () => {
  expect(popupPosition({ top: 900, bottom: 926, left: 150, width: 60 }, view, size).top).toBe(602);
});
