// The week as a table: SPP's lines in SPP's order (empty ones too), then lines only in the
// timelog; a cell Sync changes shows its value in a pill; rows Sync deletes are greyed with why;
// the week total is green at WEEK_TARGET (days may be 7.5 or 8.5 h, only the week counts).
import { writesOf } from "../core/plan";
import type { Holiday } from "../core/holidays";
import { rowsToDelete } from "../core/saveBody";
import type { CellPlan, SppWeek } from "../core/types";

const SEP = "\u001f";
const WEEK_TARGET = 40;
const fmt = (h: number) => String(Math.round(h * 100) / 100);
const isWeekend = (d: string) => [0, 6].includes(new Date(d + "T12:00:00").getDay());
/** Totals count the timelog: it is what goes to SPP. */
const afterSync = (p: CellPlan): number => p.local?.hours ?? 0;

function label(p: CellPlan): string {
  const v = (c: CellPlan["spp"]) => (c ? fmt(c.hours) : "–");
  switch (p.state) {
    case "same": return v(p.spp);
    case "toSpp": return `←${v(p.local)}`; // the panel sits right of SPP: "to SPP" points at it
    case "sppChanged": return `SPP ${v(p.spp)}`;
    case "invalid": return `!${v(p.local)}`;
  }
}

export function WeekTable(props: { week: SppWeek; plans: CellPlan[]; holidays: Holiday[]; selected: string | null; onCell(key: string): void }) {
  const { week, plans, selected } = props;
  // Weekends only when they hold hours, so nothing Sync would change is ever hidden.
  const days = week.days.filter((d) => !isWeekend(d) || plans.some((p) => p.date === d));
  // Every SPP line in SPP's order (empty ones too), then lines that exist only locally.
  // Rows Sync deletes (empty lines, empty copies) keep their own row, greyed, so you see them go.
  const removedRows = rowsToDelete(week, writesOf(plans));
  const lines = new Map<string, CellPlan[]>(
    [...week.lines].sort((a, b) => a.row - b.row).map((l) => [
      [l.project, l.task, l.timeType, ...(removedRows.includes(l.row) && !Object.keys(l.cells).length ? [`#${l.row}`] : [])].join(SEP), [],
    ]),
  );
  for (const p of plans) {
    const k = [p.project, p.task, p.timeType].join(SEP);
    lines.set(k, [...(lines.get(k) ?? []), p]);
  }
  // Each project's lines together, projects in the order they first appear.
  const projectOrder = [...new Set([...lines.keys()].map((k) => k.split(SEP)[0]))];
  const rows = [...lines].sort(([a], [b]) => projectOrder.indexOf(a.split(SEP)[0]) - projectOrder.indexOf(b.split(SEP)[0]));
  return (
      <table>
        <thead>
          <tr>
            <th class="corner" />
            {days.map((d) => {
              const label = new Date(d + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric" });
              const h = props.holidays.find((x) => x.date === d);
              return (
                <th class={`day${h ? " holiday" : ""}`} title={h ? `Public holiday ${h.country}: ${h.title}` : undefined}>
                  {h ? `${label} ${h.flag}🎉` : label}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map(([k, ps], i) => {
            const [project, task, timeType, empty] = k.split(SEP);
            // An empty row, or a line whose last hours this Sync clears: Sync deletes the row.
            // (only the line's own row with hours counts: an empty copy of it is its own greyed row)
            const cleared = !empty && week.lines.some((l) => Object.keys(l.cells).length && removedRows.includes(l.row) && [l.project, l.task, l.timeType].join(SEP) === k);
            const removed = !!empty || cleared;
            const header = i === 0 || rows[i - 1][0].split(SEP)[0] !== project;
            return [
              header && (
                <tr class="group">
                  <td colSpan={days.length + 1}>
                    <span class="project">{project}</span>
                  </td>
                </tr>
              ),
              <tr class={removed ? "removing" : ""}>
                <td class="line">
                  <b>{task}</b>
                  <br />
                  <small>{empty ? "empty — Sync removes it" : cleared ? `${timeType} · Sync clears it and removes the row` : timeType}</small>
                </td>
                {days.map((d) => {
                  const p = ps.find((x) => x.date === d);
                  if (!p) return <td class="cell empty" />;
                  return (
                    <td class={`cell ${p.state}${p.key === selected ? " selected" : ""}`} data-key={p.key} onClick={() => props.onCell(p.key)}>
                      {p.state === "same" ? label(p) : <span class="pill">{label(p)}</span>}
                    </td>
                  );
                })}
              </tr>,
            ];
          })}
          <tr class="totals">
            {(() => {
              // Days may be 7.5 or 8.5 h: only the week counts, green at WEEK_TARGET.
              const week = Math.round(plans.reduce((t, p) => t + afterSync(p), 0) * 100) / 100;
              return <td class={`week-total${Math.abs(week - WEEK_TARGET) < 0.005 ? " ok" : ""}`}>Total · {fmt(week)} h</td>;
            })()}
            {days.map((d) => {
              const sum = Math.round(plans.filter((p) => p.date === d).reduce((t, p) => t + afterSync(p), 0) * 100) / 100;
              return <td class="total">{fmt(sum)}</td>;
            })}
          </tr>
        </tbody>
      </table>
  );
}
