import { describe, expect, test } from "vitest";
import { pageIds, parseProjectTasks, parseTimeTypes, projectTasksBody, timeTypesBody } from "../src/core/findpl";

describe("request bodies, as SPP's page sends them (recorded 2026-12-05)", () => {
  test("tasks of a project", () => {
    expect(projectTasksBody("UID", "11371", "1000")).toBe(
      "action=project_tasks;uid=UID;app=ta;project=11371;language=;" +
      "pt_args=%7B%22-all_tasks%22%3Anull%2C%22-include_closed%22%3A0%2C%22-exclude_closed_pta%22%3A%22timesheet%22%2C" +
      "%22-exclude_tasks%22%3A%5B%5D%2C%22-include_id_number%22%3A1%2C%22-include_bookings%22%3A1%2C" +
      "%22-exclude_non_billable%22%3A0%2C%22-none_option%22%3A0%2C%22-user_id%22%3A1000%7D;must_have=undefined;must_have_only=");
  });
  test("time types of a task", () => {
    expect(timeTypesBody("UID", "259828")).toBe("action=pt_to_timetype;uid=UID;app=ta;pt_id=259828");
  });
});

describe("answers", () => {
  test("tasks: the JSON list, ids as text, names as they are", () => {
    expect(parseProjectTasks('[null,["2: Analysis - Non-Billable [Prof. Services]",259828],["3: Q&A — ověření",259829]]'))
      .toEqual([["2: Analysis - Non-Billable [Prof. Services]", "259828"], ["3: Q&A — ověření", "259829"]]);
    expect(parseProjectTasks("[null]")).toEqual([]);
  });
  test("tasks: anything else is no answer", () => {
    for (const t of ["<html><body>Log in</body></html>", "", "{}", '[null,["x"]]']) expect(parseProjectTasks(t)).toBeNull();
  });
  test("time types: every o[++i]=[name, id] line, escaped quotes included", () => {
    expect(parseTimeTypes("  o[++i]=['Non-Billable','7'];\n  o[++i]=['Client\\'s','12'];")).toEqual([["Non-Billable", "7"], ["Client's", "12"]]);
    expect(parseTimeTypes("  ")).toEqual([]);
    expect(parseTimeTypes("<html>Log in</html>")).toBeNull();
  });
});

describe("pageIds", () => {
  const search = ["find.pl?uid=UID;app=ta;action=cp_dynamic_search;timesheet_id=1;projects_only=1;projects_with_tasks_user=1000;where=TOKEN"];
  test("uid from the page address, the user id from the project search", () => {
    expect(pageIds("https://x.example/timesheet.pl?uid=UID;app=ta;action=grid;timesheet_id=1", search)).toEqual({ uid: "UID", userId: "1000" });
  });
  test("either missing: none", () => {
    expect(pageIds("https://x.example/timesheet.pl?app=ta", search)).toBeNull();
    expect(pageIds("https://x.example/timesheet.pl?uid=UID", [])).toBeNull();
  });
});

test("time types: an answer with lines we do not know is no answer (strict)", () => {
  expect(parseTimeTypes("  o[++i]=['Billable','9'];\n  o[++i] = [\"Other\", \"7\"];")).toBeNull();
});
