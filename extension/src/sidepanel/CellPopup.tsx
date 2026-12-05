// A cell's details in a popup next to the cell: one line `2 h · description · note`, for a
// conflict the timelog's and SPP's, and the fix for a blocked cell. A click elsewhere, Esc or
// scrolling closes it.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { CellPlan } from "../core/types";

type Box = { top: number; bottom: number; left: number; width: number };
const GAP = 6, EDGE = 8;

/** Under the cell, or above it when there is no room below; centred on it, inside the panel. */
export function popupPosition(cell: Box, view: { width: number; height: number }, size: { width: number; height: number }) {
  const below = cell.bottom + GAP;
  const above = cell.top - GAP - size.height;
  const want = below + size.height <= view.height - EDGE ? below : above;
  const top = Math.max(EDGE, Math.min(want, view.height - size.height - EDGE)); // inside the panel, even for an off-screen cell
  const left = Math.max(EDGE, Math.min(cell.left + cell.width / 2 - size.width / 2, view.width - size.width - EDGE));
  return { top, left };
}

const fmt = (h: number) => String(Math.round(h * 100) / 100);

/** One cell in one line: hours · description · note; `who` labels it when two are shown. */
function Entry(props: { who?: string; cell: CellPlan["spp"] }) {
  const c = props.cell;
  return (
    <div class="entry">
      {props.who && <span class="who">{props.who} </span>}
      {c ? (
        <>
          <b>{fmt(c.hours)} h</b>
          {c.description && ` · ${c.description}`}
          {c.note && <span class="note">{` · ${c.note}`}</span>}
        </>
      ) : (
        <span class="none">none</span>
      )}
    </div>
  );
}

export function CellPopup(props: { plan: CellPlan; hint: string | null; onClose(): void }) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const { plan, hint } = props;
  // Placed once it is drawn (its height depends on the content); again when another cell opens.
  useLayoutEffect(() => {
    const td = document.querySelector("td.cell.selected") as HTMLElement | null;
    if (!td || !box.current) return;
    // The panel's inner size, without its scrollbar
    const view = { width: document.documentElement.clientWidth || window.innerWidth, height: document.documentElement.clientHeight || window.innerHeight };
    const width = Math.min(300, view.width - 2 * EDGE);
    setPos(popupPosition(td.getBoundingClientRect(), view,
      { width, height: box.current.offsetHeight || 90 }));
  }, [plan.key]);
  useEffect(() => {
    // Line 2's problem opens another cell: not a click elsewhere.
    const click = (e: Event) => { if (!(e.target as HTMLElement).closest?.("td.cell:not(.empty), .popup, .next.problem")) props.onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") props.onClose(); };
    // Scrolling closes it, except the scroll that brings its cell into view as it opens.
    const opened = Date.now();
    const scroll = () => { if (Date.now() - opened > 400) props.onClose(); };
    document.addEventListener("click", click);
    document.addEventListener("keydown", key);
    window.addEventListener("scroll", scroll, { capture: true });
    return () => {
      document.removeEventListener("click", click);
      document.removeEventListener("keydown", key);
      window.removeEventListener("scroll", scroll, { capture: true });
    };
  }, [props.onClose]);
  return (
    <div
      class="details cell-details popup"
      ref={box}
      style={pos ? { top: `${pos.top}px`, left: `${pos.left}px` } : { visibility: "hidden" }}
      onClick={(e) => e.stopPropagation()}
    >
      {/* The timelog's entry; for a conflict also SPP's, so the difference is visible. */}
      {plan.state === "sppChanged" ? (
        <>
          <Entry who="Timelog" cell={plan.local} />
          <Entry who="SPP" cell={plan.spp} />
        </>
      ) : (
        <Entry cell={plan.local ?? plan.spp} />
      )}
      {hint && (
        <p class="hint">
          {hint.split("\n").map((h) => (h.startsWith("timelog ") ? <code>{h}</code> : h)).flatMap((x, i) => (i ? [<br />, x] : [x]))}
        </p>
      )}
    </div>
  );
}
