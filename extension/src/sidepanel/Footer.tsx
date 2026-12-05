// The footer at the bottom of every screen: ⚙, the launch button, line 1 (its caption), line 2
// (one text, see footerText.ts) and the heartbeat. Its place and size never change.
import type { Line2 } from "./footerText";
import { Heartbeat, type HeartbeatMode } from "./Heartbeat";
import type { Look } from "./syncButton";

export function Footer(props: {
  look: Look;
  icon: string;
  label: string;
  enabled: boolean;
  spinning: boolean; // a load or Sync running longer than 0.3 s: the ring spins
  progress?: number | null; // 0–1 while the project list updates: the ring fills
  locked: boolean;
  line2: Line2;
  heartbeat: { mode: HeartbeatMode; tick: number; periodMs: number };
  onSync(): void;
  onCell(key: string): void;
  onSettings(): void;
}) {
  const l = props.line2;
  return (
    <div class="footer">
      <button class="gear" title="Settings" onClick={props.onSettings}>⚙</button>
      <div class="launch">
        <button
          class={`sync ${props.look}${props.progress != null ? " filling" : props.spinning ? " busy" : ""}${props.locked ? " locked" : ""}`}
          style={props.progress != null ? { "--p": String(props.progress) } : undefined}
          data-icon={props.icon}
          disabled={!props.enabled}
          onClick={props.onSync}
        >
          {props.label}
        </button>
        {l.kind === "problem" && l.cell ? (
          <p class="next problem" title="Show this cell" onClick={() => props.onCell(l.cell!)}>{l.text}</p>
        ) : (
          <p class={`next${l.kind === "activity" ? " activity" : ""}`}>{l.text}</p>
        )}
      </div>
      <Heartbeat mode={props.heartbeat.mode} tick={props.heartbeat.tick} periodMs={props.heartbeat.periodMs} />
      <p class="pulse-caption">waiting for timesheet changes</p>
    </div>
  );
}
