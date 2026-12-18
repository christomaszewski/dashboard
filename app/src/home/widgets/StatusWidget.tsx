import { useContext } from "react";
import type { StatusWidgetConfig } from "../../config/schema";
import { useNow } from "../../health/useHealth";
import { useTransportContext } from "../../transport/TransportContext";
import { TopicSourceCtx, useVehicleState } from "../../vstate/VehicleStateContext";
import { useVehicleItem } from "../../vstate/useVehicleItem";
import { useStreamsContext } from "../../streams/StreamsContext";
import { useRosGraphContext } from "../../ros/RosGraphContext";
import { useTopic } from "../../ros/useTopic";
import { resolveStreamRef } from "../resolveStream";

type Level = "ok" | "warn" | "err" | "idle";

function StatusCard({
  label,
  level,
  detail,
  mono,
  compact,
}: {
  label: string;
  level: Level;
  detail: string;
  mono?: string;
  compact?: boolean;
}) {
  if (compact) {
    return (
      <div className="panel-row" title={mono}>
        <span className="row-label">{label}</span>
        <span className={`pill ${level}`}>{detail}</span>
      </div>
    );
  }
  return (
    <div className="widget-card">
      <span className="widget-label">{label}</span>
      <span className={`pill ${level}`}>{detail}</span>
      {mono && <span className="dim mono widget-sub">{mono}</span>}
    </div>
  );
}

function StreamStatus({ widget, compact }: { widget: StatusWidgetConfig; compact?: boolean }) {
  const { streams } = useStreamsContext();
  const s = resolveStreamRef(streams, widget.stream ?? "");
  if (!s) return <StatusCard label={widget.label} level="err" detail="not discovered" mono={widget.stream} compact={compact} />;
  return (
    <StatusCard
      label={widget.label}
      level={s.alive ? "ok" : "warn"}
      detail={s.alive ? "live" : "offline"}
      mono={s.descriptor.codec && s.descriptor.width ? `${s.descriptor.codec} ${s.descriptor.width}×${s.descriptor.height}` : s.key}
      compact={compact}
    />
  );
}

function NodeStatus({ widget, compact }: { widget: StatusWidgetConfig; compact?: boolean }) {
  // With vehicle state the vehicle answers from its own graph (docs/VEHICLE_STATE.md).
  const source = useContext(TopicSourceCtx);
  const vehicle = useVehicleState();
  const viaVehicle = source === "vehicle" && vehicle.enabled;
  const { graph } = useRosGraphContext(!viaVehicle);
  const fromVehicle = useVehicleItem(viaVehicle && widget.node ? { node: widget.node } : null);
  if (viaVehicle && fromVehicle?.error)
    return <StatusCard label={widget.label} level="err" detail="!" mono={fromVehicle.error} compact={compact} />;
  if (viaVehicle && fromVehicle?.alive === undefined)
    return <StatusCard label={widget.label} level="idle" detail="checking…" mono={widget.node} compact={compact} />;
  const present = viaVehicle ? fromVehicle?.alive === true : graph.nodes.some((n) => n.nodeFq === widget.node);
  return (
    <StatusCard label={widget.label} level={present ? "ok" : "err"} detail={present ? "up" : "down"} mono={widget.node} compact={compact} />
  );
}

// Allow one full vehicle poll deadline (8 s) and a retry before marking a silent link stale.
const RATE_POLL_STALE_MS = 10_000;

/** Rate-only watch off the shared TopicStore — never resolves/decodes the type (decode: false). */
function TopicHzStatus({ widget, compact }: { widget: StatusWidgetConfig; compact?: boolean }) {
  const { topic, snapshot, via } = useTopic(widget.topic, {
    windowMs: (widget.window_s ?? 5) * 1000,
    decode: false,
  });
  const { status } = useTransportContext();
  const { client } = useVehicleState();
  useNow(); // Transport errors can leave the last snapshot unchanged.
  if (via === "vehicle" && snapshot?.error)
    return <StatusCard label={widget.label} level="err" detail="!" mono={snapshot.error} compact={compact} />;
  if (!topic)
    return <StatusCard label={widget.label} level="idle" detail="waiting for topic" mono={widget.topic} compact={compact} />;
  const lastPoll = via === "vehicle" ? client?.lastResponseMonoMs() : undefined;
  const silent = lastPoll !== undefined && performance.now() - lastPoll > RATE_POLL_STALE_MS;
  if (status !== "connected" || silent || snapshot?.stale)
    return <StatusCard label={widget.label} level="warn" detail={status !== "connected" ? "offline" : "stale"} mono={widget.topic} compact={compact} />;
  const hz = snapshot?.hz;
  const level: Level =
    hz === undefined ? "err" : widget.min_hz !== undefined && hz < widget.min_hz ? "warn" : "ok";
  const detail = hz === undefined ? "no data" : `${hz.toFixed(1)} Hz`;
  const target = widget.min_hz !== undefined ? `${widget.topic} ≥ ${widget.min_hz} Hz` : widget.topic;
  return <StatusCard label={widget.label} level={level} detail={detail} mono={target} compact={compact} />;
}

export function StatusWidget({ widget, compact = false }: { widget: StatusWidgetConfig; compact?: boolean }) {
  if (widget.source === "stream") return <StreamStatus widget={widget} compact={compact} />;
  if (widget.source === "node") return <NodeStatus widget={widget} compact={compact} />;
  return <TopicHzStatus widget={widget} compact={compact} />;
}
