// An ECG-style sweep at the bottom of the panel. A leading dot crosses the panel from left
// to right in exactly one poll interval, drawing the trace; what it drew fades out behind it. A
// new sweep starts at the left edge on every check (`tick`), so the dot is the poll timer, and
// each sweep beats once, in the middle — the moment the check runs.
import { useEffect, useRef } from "preact/hooks";

export type HeartbeatMode = "calm" | "fast" | "flat"; // flat: nothing is syncing

/** A flatline while nothing syncs (it wins even during a Sync); quick beats while Sync saves. */
export function heartbeatMode(s: { stopped: string | null; busy: boolean }): HeartbeatMode {
  return s.stopped ? "flat" : s.busy ? "fast" : "calm";
}

const H = 44; // canvas height (px)
const BASE = 30; // baseline y
const AMP = 24; // R peak height above the baseline

/** One heartbeat (P, QRS, T) over 48 px: the offset from the baseline (negative = up). */
function beat(x: number): number {
  if (x < 0 || x > 48) return 0;
  if (x < 8) return -3 * Math.sin((Math.PI * x) / 8); // P
  if (x < 11) return 0;
  if (x < 13) return ((x - 11) / 2) * 4; // Q
  if (x < 16) return 4 - ((x - 13) / 3) * (AMP + 4); // R up
  if (x < 19) return -AMP + ((x - 16) / 3) * (AMP + 8); // S down
  if (x < 22) return 8 - ((x - 19) / 3) * 8; // back
  if (x < 30) return 0;
  if (x < 42) return -5 * Math.sin((Math.PI * (x - 30)) / 12); // T
  return 0;
}

const COLOR: Record<HeartbeatMode, string> = { calm: "#2e9b53", fast: "#2e9b53", flat: "#9aa0a6" }; // fast: busy, not alarm

export function Heartbeat(props: { mode: HeartbeatMode; tick: number; periodMs: number }) {
  const trail = useRef<HTMLCanvasElement>(null);
  const dot = useRef<HTMLCanvasElement>(null);
  const mode = useRef(props.mode);
  mode.current = props.mode;
  // When the last check ran. The animation never restarts (that redrew and skipped); each check
  // only re-anchors it, so the dot is in the middle — on the beat — when the check runs.
  const checkedAt = useRef<number | null>(null);
  useEffect(() => {
    checkedAt.current = performance.now();
  }, [props.tick]);

  useEffect(() => {
    const t = trail.current, d = dot.current;
    const tc = t?.getContext("2d"), dc = d?.getContext("2d");
    if (!t || !d || !tc || !dc || typeof requestAnimationFrame !== "function") return; // jsdom: no canvas
    const dpr = window.devicePixelRatio || 1;
    let w = 0;
    const size = () => {
      w = t.clientWidth;
      for (const c of [t, d]) {
        c.width = Math.round(w * dpr);
        c.height = Math.round(H * dpr);
      }
      tc.setTransform(dpr, 0, 0, dpr, 0, 0);
      dc.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    size();
    const ro = new ResizeObserver(size);
    ro.observe(t);

    // One beat per sweep: the check, in the middle of the line.
    // While Sync saves, quick green beats (busy, not an alarm); with nothing syncing, a flatline.
    const yAt = (x: number) => {
      const m = mode.current;
      if (m === "flat") return BASE;
      if (m === "fast") return BASE + beat((x - 8) % 64);
      return BASE + beat(x - (w / 2 - 16)); // the beat in the middle of the line
    };
    // The trace is redrawn each frame from the points of the last FADE_MS, each by its age, so it
    // fades out completely (fading the canvas itself leaves ghost pixels that never go).
    const FADE_MS = 2500;
    type Pt = { x: number; y: number; t: number; color: string };
    let pts: Pt[] = [];
    let last = 0; // x already drawn this sweep
    let frame = 0;
    const draw = (now: number) => {
      const anchor = checkedAt.current ?? now;
      const color = COLOR[mode.current];
      // Half a turn ahead of the check: in the middle when it runs, at the left edge between checks.
      const phase = ((((now - anchor + props.periodMs / 2) % props.periodMs) + props.periodMs) % props.periodMs) / props.periodMs;
      const x = phase * w;
      if (x < last - w / 2) { last = 0; pts.push({ x: NaN, y: NaN, t: now, color }); } // wrapped: break the line
      if (x >= last) {
        for (let px = Math.floor(last) + 1; px <= x; px++) pts.push({ x: px, y: yAt(px), t: now, color });
        last = x;
      } // else a check re-anchored it a hair back: the dot waits
      pts = pts.filter((p) => now - p.t < FADE_MS);
      tc.clearRect(0, 0, w, H);
      tc.lineWidth = 2;
      tc.lineJoin = tc.lineCap = "round";
      for (let i = 1; i < pts.length; i++) {
        const [a, b] = [pts[i - 1], pts[i]];
        if (Number.isNaN(a.x) || Number.isNaN(b.x)) continue;
        tc.globalAlpha = Math.max(0, 1 - (now - b.t) / FADE_MS);
        tc.strokeStyle = b.color;
        tc.beginPath();
        tc.moveTo(a.x, a.y);
        tc.lineTo(b.x, b.y);
        tc.stroke();
      }
      tc.globalAlpha = 1;
      // The leading dot, with a glow.
      dc.clearRect(0, 0, w, H);
      dc.fillStyle = color;
      dc.shadowColor = color;
      dc.shadowBlur = 8;
      dc.beginPath();
      dc.arc(Math.min(x, last), yAt(Math.min(x, last)), 3, 0, 2 * Math.PI);
      dc.fill();
      dc.shadowBlur = 0;
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
    };
  }, [props.periodMs]);

  return (
    <div class={`heartbeat ${props.mode}`} aria-hidden="true">
      <canvas ref={trail} />
      <canvas ref={dot} />
    </div>
  );
}
