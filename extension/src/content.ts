// Isolated-world content script on SPP timesheet pages: reads the week, updates the project list
// (catalogLoad.ts; page.ts as the fallback), and saves with the page's own Save request.
import { type Answer, loadAnswer, type Progress } from "./catalogLoad";
import type { Known, Mode, PageAnswer } from "./core/catalogUpdate";
import { parseModel } from "./core/parseModel";
import { describeSave } from "./core/describeSave";
import { saveBody } from "./core/saveBody";
import { unsavedChanges } from "./core/unsaved";
import type { Catalog, SaveResult, SppWeek, Write } from "./core/types";

const MODEL_ID = "oa_model_timesheet";

function form(doc: Document): HTMLFormElement {
  const f = doc.getElementById("timesheet_main_form");
  if (!f || f.tagName !== "FORM") throw new Error("timesheet form not found");
  return f as HTMLFormElement;
}

/** The form has a hidden input named "action", which hides `form.action`; read the attribute. */
export function formAction(doc: Document, pageUrl: string): string {
  return new URL(form(doc).getAttribute("action") ?? "", pageUrl).href;
}

/** This timesheet by a normal page load (GET). After "Add rows" or SPP's own Save the tab shows
 *  a form answer, and reloading that makes Chrome re-send the old form, which overwrote a save
 *  (2026-11-27). Order: the tab's own address if it names the timesheet, else the one remembered
 *  for it in this tab, else one built from the form. */
export function timesheetUrl(doc: Document, pageUrl: string, remembered: string | null): string {
  if (/[?;&]timesheet_id=/.test(new URL(pageUrl).search)) return pageUrl;
  if (remembered) return remembered;
  const field = (n: string) => (form(doc).elements.namedItem(n) as HTMLInputElement | null)?.value ?? "";
  const action = formAction(doc, pageUrl);
  const extra = ["app", "timesheet_id"]
    .filter((n) => field(n) && !new RegExp(`[?;&]${n}=`).test(action))
    .map((n) => `${n}=${encodeURIComponent(field(n))}`);
  return extra.length ? `${action}${action.includes("?") ? ";" : "?"}${extra.join(";")}` : action;
}

const remembered = (id: string) => `timelog.timesheetUrl:${id}`;

export function readWeek(doc: Document): SppWeek {
  const el = doc.getElementById(MODEL_ID);
  if (!el) throw new Error("timesheet model not found");
  return parseModel(JSON.parse(el.textContent ?? ""), !!doc.getElementById("timesheet_savebutton"));
}

/** SPP draws the Save button with JavaScript after the page loads; wait for it before
 *  deciding the week is locked (submitted or approved weeks never get one). */
export async function waitForWeek(doc: Document, timeoutMs = 3000): Promise<SppWeek | null> {
  if (!doc.getElementById(MODEL_ID)) return null;
  const until = Date.now() + timeoutMs;
  while (!doc.getElementById("timesheet_savebutton") && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 100));
  }
  return readWeek(doc);
}

export function formFields(doc: Document): [string, string][] {
  return [...new FormData(form(doc)).entries()].map(([k, v]) => [k, String(v)]);
}

/** SPP answers a save with the full timesheet page; its model is the new state. The raw
 *  answer has no Save button (the page draws it with JavaScript), so the caller says
 *  whether the week is locked — it was not, since the save went through. */
export function parseResponse(html: string, locked: boolean): SaveResult {
  const doc = new DOMParser().parseFromString(html, "text/html");
  if (!doc.getElementById(MODEL_ID)) {
    return { errors: ["SPP did not return a timesheet (session expired?)"], message: null, week: null };
  }
  const week = { ...readWeek(doc), locked };
  return { errors: week.errors, message: week.message, week };
}

const IDLE_MS = 30_000; // the fallback gives up after this long without progress

const sendProgress = (p: Progress) => chrome.runtime.sendMessage({ type: "timelog:catalog-progress", ...p }).catch(() => {});

/** SPP's own functions through page.ts (MAIN world); progress events keep it alive. */
function pageLookup(projects: string[], knownTasks: Record<string, string[]>): Promise<PageAnswer> {
  return new Promise((resolve, reject) => {
    let timer = setTimeout(() => stop(new Error("loading projects stopped answering")), IDLE_MS);
    const onProgress = (e: Event) => {
      clearTimeout(timer);
      timer = setTimeout(() => stop(new Error("loading projects stopped answering")), IDLE_MS);
      sendProgress(JSON.parse((e as CustomEvent).detail));
    };
    const onResponse = (e: Event) => {
      const r = JSON.parse((e as CustomEvent).detail);
      stop(r.error ? new Error(r.error) : null, r);
    };
    function stop(err: Error | null, r?: PageAnswer) {
      clearTimeout(timer);
      document.removeEventListener("timelog:catalog-progress", onProgress);
      document.removeEventListener("timelog:catalog-response", onResponse);
      if (err) reject(err);
      else resolve(r!);
    }
    document.addEventListener("timelog:catalog-progress", onProgress);
    document.addEventListener("timelog:catalog-response", onResponse);
    document.dispatchEvent(new CustomEvent("timelog:catalog-request", { detail: JSON.stringify({ projects, knownTasks }) }));
  });
}

/** The project search URLs in the page model; one carries the user id the task filter needs. */
function searchUrls(doc: Document): string[] {
  const el = doc.getElementById(MODEL_ID);
  if (!el) return [];
  const model = JSON.parse(el.textContent ?? "{}");
  return [...(model.rows ?? []), ...(model.empty_rows ?? [])]
    .flatMap((r: any) => r.fields ?? []).map((f: any) => f.search_url).filter((u: unknown): u is string => typeof u === "string");
}

/** One update at a time on this page: a second panel asking meanwhile gets the running one's answer. */
let running: Promise<Answer> | null = null;
function loadCatalog(mode: Mode, known: Known): Promise<Answer> {
  running ??= loadCatalogNow(mode, known).finally(() => { running = null; });
  return running;
}

function loadCatalogNow(mode: Mode, known: Known): Promise<Answer> {
  const select = document.querySelector<HTMLSelectElement>('select[name^="_c1_r"]');
  const options: [string, string][] = select
    ? [...select.options].filter((o) => o.value && o.value !== ":").map((o) => [o.value, o.text.trim()])
    : [];
  return loadAnswer(mode, known, {
    options, href: location.href, searchUrls: searchUrls(document), fetchFn: fetch.bind(window),
    onProgress: sendProgress, pageLookup,
  });
}

async function save(writes: Write[], catalog: Catalog): Promise<SaveResult> {
  const before = readWeek(document);
  const page = formFields(document);
  const body = saveBody(page, before, writes, catalog);
  const res = await fetch(formAction(document, location.href), {
    method: "POST",
    body: new URLSearchParams(body),
    credentials: "same-origin",
  });
  const text = await res.text();
  const result = parseResponse(text, readWeek(document).locked);
  if (!res.ok) result.errors.unshift(`SPP answered HTTP ${res.status}`);
  result.debug = describeSave(body, before, result.week, page);
  if (!result.week) {
    // Evidence for debugging: what did SPP answer instead of the timesheet page?
    const title = /<title>([^<]*)/i.exec(text)?.[1]?.trim() ?? "";
    result.errors.push(
      `details: HTTP ${res.status}, redirected=${res.redirected}, url=${res.url.replace(/[?#].*/, "")}, ` +
        `length=${text.length}, title="${title}", mentions model=${text.includes(MODEL_ID)}`,
    );
  }
  return result;
}

function hasUnsaved(): boolean {
  return !!document.getElementById(MODEL_ID) && unsavedChanges(formFields(document), readWeek(document)).length > 0;
}

// Tell the side panel at once when the user types in the grid (it also checks every 5 s).
let pushTimer: ReturnType<typeof setTimeout> | undefined;
function pushUnsaved() {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    chrome.runtime.sendMessage({ type: "timelog:unsaved", unsaved: hasUnsaved() }).catch(() => {});
  }, 100);
}

type Msg = { type: "week" } | { type: "unsaved" } | { type: "catalog"; mode: Mode; known: Known } | { type: "save"; writes: Write[]; catalog: Catalog }
  | { type: "whyUnsaved" } | { type: "reload" };

if (typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((msg: Msg, _sender, reply) => {
    const run = async () => {
      if (msg.type === "week") return { week: await waitForWeek(document) };
      if (msg.type === "unsaved") return { unsaved: hasUnsaved() };
      if (msg.type === "whyUnsaved")
        return { fields: document.getElementById(MODEL_ID) ? unsavedChanges(formFields(document), readWeek(document)).slice(0, 10) : [] };
      if (msg.type === "catalog") return await loadCatalog(msg.mode ?? "full", msg.known ?? {});
      if (msg.type === "save") return await save(msg.writes, msg.catalog);
      if (msg.type === "reload") {
        const id = (form(document).elements.namedItem("timesheet_id") as HTMLInputElement | null)?.value ?? "";
        const url = timesheetUrl(document, location.href, sessionStorage.getItem(remembered(id)));
        setTimeout(() => location.assign(url), 0); // reply first: the page navigates away
        return { ok: true };
      }
      throw new Error("unknown message");
    };
    run().then(reply, (e) => reply({ error: String(e?.message ?? e) }));
    return true; // async reply
  });
  // Remember this tab's normal address of the timesheet, for reloads after a form answer.
  const id = /[?;&]timesheet_id=(\d+)/.exec(location.search)?.[1];
  if (id) sessionStorage.setItem(remembered(id), location.href);
  document.addEventListener("input", pushUnsaved, true);
  document.addEventListener("change", pushUnsaved, true);
}
