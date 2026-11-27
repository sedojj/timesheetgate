// Isolated-world content script on SPP timesheet pages: reads the week, loads the
// project catalog through page.ts, and saves with the page's own Save request.
import { buildCatalog } from "./core/catalog";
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

function loadCatalog(): Promise<Catalog> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("loading projects timed out")), 60_000);
    document.addEventListener(
      "timelog:catalog-response",
      (e) => {
        clearTimeout(timer);
        const { projectOptions, tasks, timeTypes, error } = JSON.parse((e as CustomEvent).detail);
        if (error) reject(new Error(error));
        else resolve(buildCatalog(projectOptions, tasks, timeTypes, new Date().toISOString()));
      },
      { once: true },
    );
    document.dispatchEvent(new CustomEvent("timelog:catalog-request"));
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

/** SPP's own "Add rows" dropdown: choosing an option submits the form, and the page comes back
 *  with that many more empty rows (the options are 3, 6, 10, 20). This is not a timesheet
 *  submission: the page does exactly this when you pick "3 rows". */
export function addRows(doc: Document, needed: number): { option: string; submit: () => void } {
  const select = doc.querySelector<HTMLSelectElement>('select[name="_add_rows"]');
  const form = select?.form;
  if (!select || !form) throw new Error("SPP's Add rows control was not found on the page");
  const options = [...select.options].map((o) => o.value).filter((v) => /^\d+$/.test(v)).map(Number).sort((a, b) => a - b);
  if (!options.length) throw new Error("SPP's Add rows control has no options");
  const option = String(options.find((n) => n >= needed) ?? options[options.length - 1]);
  // Checked and chosen now (errors reach the panel); submitted after the reply, since the page navigates.
  return { option, submit: () => { select.value = option; form.submit(); } };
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

type Msg = { type: "week" } | { type: "unsaved" } | { type: "catalog" } | { type: "save"; writes: Write[]; catalog: Catalog }
  | { type: "addRows"; count: number } | { type: "whyUnsaved" };

if (typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((msg: Msg, _sender, reply) => {
    const run = async () => {
      if (msg.type === "week") return { week: await waitForWeek(document) };
      if (msg.type === "unsaved") return { unsaved: hasUnsaved() };
      if (msg.type === "whyUnsaved")
        return { fields: document.getElementById(MODEL_ID) ? unsavedChanges(formFields(document), readWeek(document)).slice(0, 10) : [] };
      if (msg.type === "catalog") return { catalog: await loadCatalog() };
      if (msg.type === "save") return await save(msg.writes, msg.catalog);
      if (msg.type === "addRows") {
        const { option, submit } = addRows(document, msg.count);
        setTimeout(submit, 0); // reply first: the page navigates away
        return { option };
      }
      throw new Error("unknown message");
    };
    run().then(reply, (e) => reply({ error: String(e?.message ?? e) }));
    return true; // async reply
  });
  document.addEventListener("input", pushUnsaved, true);
  document.addEventListener("change", pushUnsaved, true);
}
