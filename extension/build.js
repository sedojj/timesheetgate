// Bundles the extension into dist/ (load unpacked). The version is manifest.json's, set by hand
// for each release (major.minor.fix); the GitHub release tag is v<version>.
// --store: into dist-store/ without the "key" (the Chrome Web Store assigns its own ID), then
// timesheetgate-<version>.zip for upload. dist/ keeps the fixed ID of the unpacked install.
const esbuild = require("esbuild");
const { execSync } = require("child_process");
const { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require("fs");

const watch = process.argv.includes("--watch");
const store = process.argv.includes("--store");
const out = store ? "dist-store" : "dist";
rmSync(out, { recursive: true, force: true });
mkdirSync(`${out}/sidepanel`, { recursive: true });

const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
if (store) delete manifest.key;
else {
  // Unpacked builds: chrome://extensions shows version_name, so a reload tells which code is loaded.
  const sha = execSync("git rev-parse --short HEAD").toString().trim();
  const dirty = execSync("git status --porcelain").toString().trim() ? "*" : ""; // uncommitted changes
  const now = new Date();
  const when = `${now.getDate()} ${now.toLocaleString("en-GB", { month: "short" })} ${now.toTimeString().slice(0, 5)}`;
  manifest.version_name = `${manifest.version} dev · ${sha}${dirty} · ${when}`;
}
writeFileSync(`${out}/manifest.json`, JSON.stringify(manifest, null, 2) + "\n");
cpSync("src/sidepanel/sidepanel.html", `${out}/sidepanel/sidepanel.html`);
cpSync("src/sidepanel/sidepanel.css", `${out}/sidepanel/sidepanel.css`);
mkdirSync(`${out}/icons`, { recursive: true });
for (const size of [16, 32, 48, 128]) cpSync(`icons/icon-${size}.png`, `${out}/icons/icon-${size}.png`);

const options = {
  entryPoints: {
    background: "src/background.ts",
    content: "src/content.ts",
    page: "src/page.ts",
    "sidepanel/index": "src/sidepanel/index.tsx",
  },
  bundle: true,
  outdir: out,
  format: "iife",
  target: "chrome114",
  jsx: "automatic",
  jsxImportSource: "preact",
  logLevel: "info",
};

function zipForStore() {
  const zip = `timesheetgate-${manifest.version}.zip`;
  rmSync(zip, { force: true });
  execSync(`cd ${out} && zip -qr ../${zip} .`); // manifest.json at the zip's root, as the store wants
  console.log(zip);
}

if (watch) esbuild.context(options).then((c) => c.watch());
else esbuild.build(options).then(() => store && zipForStore()).catch(() => process.exit(1));
