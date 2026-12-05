// MAIN-world script: asks the SPP page's own functions for tasks and time types, so we
// use exactly the parameters (user id, filters) the page uses itself.
type Pair = [string, string];
declare const project_tasks: (projectId: string) => (Pair | null)[];
declare const pt_to_timetype: (taskId: string) => (Pair | undefined)[];

const items = (arr: (Pair | null | undefined)[]): Pair[] =>
  arr.filter((x): x is Pair => Array.isArray(x)).map(([name, id]) => [String(name), String(id)]);

// The page's lookups are synchronous requests to find.pl, one per project and one per task.
// Yielding after each one lets SPP handle input and paint between requests instead of
// freezing the tab for the whole list (hundreds of requests for a dozen projects).
// A MessageChannel message, not setTimeout: Chrome throttles timers in hidden tabs (1 s, later
// 1 min per wake), which would stretch the load past content.ts's 60 s limit.
function yieldToPage(): Promise<void> {
  return new Promise((r) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      r();
    };
    ch.port2.postMessage(null);
  });
}
let running = false; // a request while a load runs gets that load's response

// The request may name the projects to look up and the tasks whose time types are known already
// (the panel's cheap and daily updates); without it, everything. A progress event after each project.
const progress = (done: number, total: number) =>
  document.dispatchEvent(new CustomEvent("timelog:catalog-progress", { detail: JSON.stringify({ done, total }) }));

document.addEventListener("timelog:catalog-request", async (e) => {
  if (running) return;
  running = true;
  let detail: string;
  try {
    const ask: { projects?: string[]; knownTasks?: Record<string, string[]> } = (e as CustomEvent).detail ? JSON.parse((e as CustomEvent).detail) : {};
    const select = document.querySelector<HTMLSelectElement>('select[name^="_c1_r"]');
    if (!select) throw new Error("project list not found on the page");
    const projectOptions: Pair[] = [...select.options]
      .filter((o) => o.value && o.value !== ":")
      .map((o) => [o.value, o.text.trim()]);
    const wanted = ask.projects ?? projectOptions.map(([id]) => id);
    const tasks: Record<string, Pair[]> = {};
    const timeTypes: Record<string, Pair[]> = {};
    progress(0, wanted.length);
    for (const [i, id] of wanted.entries()) {
      tasks[id] = items(project_tasks(id.slice(id.indexOf(":") + 1)));
      await yieldToPage();
      const known = new Set(ask.knownTasks?.[id] ?? []);
      for (const [, taskId] of tasks[id]) {
        if (timeTypes[taskId] || known.has(taskId)) continue;
        timeTypes[taskId] = items(pt_to_timetype(taskId));
        await yieldToPage();
      }
      progress(i + 1, wanted.length);
    }
    detail = JSON.stringify({ projectOptions, tasks, timeTypes });
  } catch (err) {
    detail = JSON.stringify({ error: String((err as Error)?.message ?? err) });
  } finally {
    running = false;
  }
  document.dispatchEvent(new CustomEvent("timelog:catalog-response", { detail }));
});
