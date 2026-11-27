import { describe, expect, test } from "vitest";
import model from "./fixtures/model.json";
import formFieldsJson from "./fixtures/form-fields.json";
import { addRows, formAction, timesheetUrl, waitForWeek, formFields, parseResponse, readWeek } from "../src/content";

function page(withSave = true): Document {
  const doc = document.implementation.createHTMLDocument("t");
  const script = doc.createElement("script");
  script.type = "text/html";
  script.id = "oa_model_timesheet";
  script.textContent = JSON.stringify(model);
  doc.body.appendChild(script);
  const form = doc.createElement("form");
  form.id = "timesheet_main_form";
  form.setAttribute("action", "/timesheet.pl?uid=UID;action=grid;r=TOKEN");
  for (const [name, value] of formFieldsJson as [string, string][]) {
    const input = doc.createElement("input");
    input.type = "hidden";
    input.name = name;
    input.value = value;
    form.appendChild(input);
  }
  if (withSave) {
    const save = doc.createElement("input");
    save.type = "submit";
    save.id = "timesheet_savebutton";
    save.name = "_save_grid";
    save.value = "Save";
    form.appendChild(save);
  }
  doc.body.appendChild(form);
  return doc;
}

describe("content", () => {
  test("readWeek reads the fixture", () => {
    const w = readWeek(page());
    expect(w.lines).toHaveLength(4);
    expect(w.locked).toBe(false);
    expect(readWeek(page(false)).locked).toBe(true);
  });

  test("formFields returns the form fields in order, without the save button", () => {
    expect(formFields(page())).toEqual(formFieldsJson);
  });

  test("parseResponse reads errors and message from a saved page", () => {
    const html = `<html><body><script type="text/html" id="oa_model_timesheet">${JSON.stringify({
      ...model, errors: ["1. Notes are required"], message: null,
    })}</script></body></html>`;
    const r = parseResponse(html, false);
    expect(r.errors).toEqual(["1. Notes are required"]);
    expect(r.message).toBeNull();
    expect(r.week?.lines).toHaveLength(4);
    // SPP draws the Save button with JavaScript, so the raw answer never has it.
    expect(r.week?.locked).toBe(false);
    expect(parseResponse("<html>login</html>", false)).toEqual({
      errors: ["SPP did not return a timesheet (session expired?)"], message: null, week: null,
    });
  });

  test("formAction ignores the hidden field named 'action'", () => {
    const doc = page();
    // In Chrome, form.action returns the hidden <input name="action"> (jsdom does not emulate that).
    expect(formAction(doc, "https://spp.example/timesheet.pl?x=1")).toBe("https://spp.example/timesheet.pl?uid=UID;action=grid;r=TOKEN");
  });

  test("timesheetUrl: a normal page load of this timesheet, never a form answer to re-send", () => {
    const doc = page();
    const get = "https://spp.example/timesheet.pl?uid=UID;app=ta;action=grid;timesheet_id=126795;r=TOKEN";
    expect(timesheetUrl(doc, get, null)).toBe(get); // the tab already shows the timesheet by address
    expect(timesheetUrl(doc, "https://spp.example/timesheet.pl", get)).toBe(get); // a form answer: the remembered address
    expect(timesheetUrl(doc, "https://spp.example/timesheet.pl", null)) // nothing remembered: built from the form
      .toBe("https://spp.example/timesheet.pl?uid=UID;action=grid;r=TOKEN;app=ta;timesheet_id=126795");
  });

  test("waits for the Save button SPP draws after loading", async () => {
    const doc = page(false);
    setTimeout(() => {
      const save = doc.createElement("input");
      save.id = "timesheet_savebutton";
      doc.getElementById("timesheet_main_form")!.appendChild(save);
    }, 30);
    expect((await waitForWeek(doc, 1000))?.locked).toBe(false);
  });

  test("no Save button within the wait means locked", async () => {
    expect((await waitForWeek(page(false), 50))?.locked).toBe(true);
    expect(await waitForWeek(document.implementation.createHTMLDocument("list"), 50)).toBeNull();
  });
});

describe("addRows", () => {
  /** SPP's "Add rows" dropdown: choosing an option submits the form (the page then has more empty rows). */
  function page() {
    const doc = document.implementation.createHTMLDocument("t");
    doc.body.innerHTML = `<form name="timesheet_main_form"><select name="_add_rows">
      <option value="BLANK">[Add]</option><option value="3">3 rows</option><option value="6">6 rows</option>
      <option value="10">10 rows</option><option value="20">20 rows</option></select></form>`;
    const submitted: string[] = [];
    (doc.forms[0] as any).submit = () => submitted.push((doc.querySelector("select") as HTMLSelectElement).value);
    return { doc, submitted };
  }

  test.each([[2, "3"], [3, "3"], [4, "6"], [11, "20"], [25, "20"]])("%i rows needed: chooses %s and submits like the page", (n, option) => {
    const { doc, submitted } = page();
    const { option: chosen, submit } = addRows(doc, n as number);
    expect([chosen, submitted]).toEqual([option, []]); // checked and chosen first; submitted when asked
    submit();
    expect(submitted).toEqual([option]);
  });

  test("no Add rows control: an error at once, nothing submitted", () => {
    const doc = document.implementation.createHTMLDocument("t");
    expect(() => addRows(doc, 2)).toThrow("Add rows");
  });
});
