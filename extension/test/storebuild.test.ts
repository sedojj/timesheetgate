// The Chrome Web Store build: same code, no "key" (the store assigns its own ID), zipped.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const root = join(__dirname, "..");

test("npm run build:store writes dist-store without the key, and its zip", () => {
  execFileSync("node", ["build.js", "--store"], { cwd: root, stdio: "pipe" });
  const m = JSON.parse(readFileSync(join(root, "dist-store", "manifest.json"), "utf8"));
  expect(m.key).toBeUndefined();
  const source = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
  expect(source.version).toMatch(/^\d+\.\d+\.\d+$/); // major.minor.fix, set by hand for a release
  expect(m.version).toBe(source.version); // the build keeps it: one version in the store, the zip and the tag
  expect(existsSync(join(root, "dist-store", "sidepanel", "index.js"))).toBe(true);
  const zip = join(root, `timesheetgate-${m.version}.zip`);
  expect(execFileSync("unzip", ["-Z1", zip]).toString().split("\n")).toContain("manifest.json"); // at the zip's root
  expect(JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")).key).toBeTruthy(); // the unpacked build keeps its ID
  expect(m.version_name).toBeUndefined(); // the store shows exactly the release version
}, 30000);

test("an unpacked build shows its commit and build time, so a reload shows the new code", () => {
  execFileSync("node", ["build.js"], { cwd: root, stdio: "pipe" });
  const m = JSON.parse(readFileSync(join(root, "dist", "manifest.json"), "utf8"));
  const source = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
  const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root }).toString().trim();
  expect(m.version).toBe(source.version);
  expect(m.version_name).toMatch(new RegExp(`^${source.version.replace(/\./g, "\\.")} dev · ${sha}\\*? · \\d+ \\w{3} \\d{2}:\\d{2}$`));
}, 30000);
