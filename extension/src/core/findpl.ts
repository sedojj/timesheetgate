// SPP's two read-only project lookups, sent by us instead of the page's synchronous functions
// (recorded 2026-12-05: POST find.pl, ";"-separated bodies). Bodies and parsers only; strict, so
// anything unexpected (a login page, a changed format) makes the caller fall back to SPP's own.

const ptArgs = (userId: string) => ({
  "-all_tasks": null, "-include_closed": 0, "-exclude_closed_pta": "timesheet", "-exclude_tasks": [],
  "-include_id_number": 1, "-include_bookings": 1, "-exclude_non_billable": 0, "-none_option": 0, "-user_id": Number(userId),
});

/** Tasks of one project; `projectId` is the part after ":" of the select's "cust:proj" value. */
export function projectTasksBody(uid: string, projectId: string, userId: string): string {
  return [
    "action=project_tasks", `uid=${uid}`, "app=ta", `project=${projectId}`, "language=",
    `pt_args=${encodeURIComponent(JSON.stringify(ptArgs(userId)))}`, "must_have=undefined", "must_have_only=",
  ].join(";");
}

/** Time types one task allows. */
export function timeTypesBody(uid: string, taskId: string): string {
  return ["action=pt_to_timetype", `uid=${uid}`, "app=ta", `pt_id=${taskId}`].join(";");
}

/** `[null, ["<name>", <id>], …]` → [name, id] pairs; null for anything else. */
export function parseProjectTasks(text: string): [string, string][] | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(data)) return null;
  const out: [string, string][] = [];
  for (const item of data) {
    if (item === null) continue;
    if (!Array.isArray(item) || item.length < 2 || typeof item[0] !== "string" || (typeof item[1] !== "number" && typeof item[1] !== "string")) return null;
    out.push([item[0], String(item[1])]);
  }
  return out;
}

/** `o[++i]=['<name>','<id>'];` lines → [name, id] pairs; [] for an empty answer, null for anything else. */
export function parseTimeTypes(text: string): [string, string][] | null {
  if (!text.trim()) return [];
  const out: [string, string][] = [];
  const line = /o\[\+\+i\]=\['((?:[^'\\]|\\.)*)','((?:[^'\\]|\\.)*)'\];/g;
  for (const m of text.matchAll(line)) out.push([m[1].replace(/\\(.)/g, "$1"), m[2].replace(/\\(.)/g, "$1")]);
  // Strict: nothing but those lines (a line in another form must not be dropped silently).
  return out.length && !text.replace(line, "").trim() ? out : null;
}

/** The session's uid (in the timesheet page's own address) and the user id the task filter needs
 *  (in the model's project search URL). Both, or null. */
export function pageIds(href: string, searchUrls: string[]): { uid: string; userId: string } | null {
  const uid = /[?;&]uid=([^;&#]+)/.exec(href)?.[1];
  const userId = searchUrls.map((u) => /projects_with_tasks_user=(\d+)/.exec(u)?.[1]).find(Boolean);
  return uid && userId ? { uid, userId } : null;
}
