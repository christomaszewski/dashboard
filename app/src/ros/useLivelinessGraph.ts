import { useEffect, useMemo, useState } from "react";
import { useTransportContext } from "../transport/TransportContext";
import { useTabActive } from "../shell/TabActivity";
import { EMPTY_GRAPH, buildGraph, type RosGraph } from "./graph";
import { useRosGraphContext } from "./RosGraphContext";
import { useViaVehicle } from "../vstate/VehicleStateContext";

// Narrow liveliness queries instead of the whole `@ros2_lv/**` graph, for widgets that need a few
// entities (a service button, a recorder, the image topics): a one-shot `get` per pattern, refreshed
// while the view is visible. Token layout (rmw_zenoh):
//   @ros2_lv/<domain>/<zid>/<nid>/<eid>/<kind>/<enclave>/<namespace>/<node>/<name>/<type>/<hash>/<qos>…
const mangle = (name: string) => name.replaceAll("/", "%");

/** The servers of one service, by its full name. */
export const serviceQuery = (name: string) => `@ros2_lv/*/*/*/*/SS/*/*/*/${mangle(name)}/**`;
/** Servers of every service whose name ends with `/<leaf>` (a recorder's `is_paused`, say). */
export const serviceLeafQuery = (leaf: string) => `@ros2_lv/*/*/*/*/SS/*/*/*/$*%${mangle(leaf)}/**`;
/** Every service under one node base (`/bag_logger/rosbag2_recorder` → its pause, is_paused, …). */
export const servicePrefixQuery = (base: string) => `@ros2_lv/*/*/*/*/SS/*/*/*/${mangle(base)}%$*/**`;
const PUBLISHER_PREFIX = "@ros2_lv/*/*/*/*/MP/*/*/*/*/";
/** Publishers of every topic of one DDS type (`sensor_msgs::msg::dds_::Image_`). */
export const publisherTypeQuery = (ddsType: string) => `${PUBLISHER_PREFIX}${ddsType}/**`;

const REFRESH_MS = 15_000;

/**
 * A RosGraph built from `queries` (null = none). `withServerNodes` also fetches every service of
 * each server's node, so its `~/get_type_description` is known (vendor service types).
 */
export function useLivelinessGraph(queries: readonly string[] | null, opts: { withServerNodes?: boolean } = {}): RosGraph {
  const { transport, status, locator } = useTransportContext();
  const active = useTabActive();
  const key = queries ? JSON.stringify(queries) : null;
  const withServerNodes = opts.withServerNodes ?? false;
  const source = useMemo(() => ({ key, transport, locator, withServerNodes }), [key, transport, locator, withServerNodes]);
  const [snapshot, setSnapshot] = useState<{ source: typeof source; graph: RosGraph }>();

  useEffect(() => {
    const { key, transport, withServerNodes } = source;
    if (!key || !transport || !active || status !== "connected") return;
    const patterns = JSON.parse(key) as string[];
    const publishersOnly = patterns.every((q) => q.startsWith(PUBLISHER_PREFIX));
    let cancelled = false;
    let latest = 0;
    const run = async () => {
      const request = ++latest;
      const tokens = new Set<string>();
      const results = await Promise.allSettled(patterns.map((q) => transport.liveliness.get(q)));
      if (cancelled || request !== latest) return;
      // A partial publisher refresh can hide an image or make an ambiguous source look unique.
      // Keep the last complete publisher graph. Service controls still require fresh results.
      if (publishersOnly && results.some((r) => r.status === "rejected")) return;
      for (const r of results) if (r.status === "fulfilled") for (const t of r.value) tokens.add(t);
      if (withServerNodes) {
        const nodes = new Set<string>();
        for (const s of buildGraph(tokens).services) for (const e of s.servers) nodes.add(`@ros2_lv/${e.domainId}/${e.zid}/${e.nid}/*/SS/**`);
        const more = await Promise.allSettled([...nodes].map((q) => transport.liveliness.get(q)));
        for (const r of more) if (r.status === "fulfilled") for (const t of r.value) tokens.add(t);
      }
      if (!cancelled && request === latest) setSnapshot({ source, graph: buildGraph(tokens) });
    };
    void run();
    const timer = setInterval(() => void run(), REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [source, active, status]);

  return snapshot?.source === source ? snapshot.graph : EMPTY_GRAPH;
}

/**
 * The graph a widget needs: the shared full graph, or — on Home with vehicle state, where the whole
 * graph is never pulled — one built from `queries`.
 */
export function useScopedGraph(queries: readonly string[], opts: { withServerNodes?: boolean } = {}): RosGraph {
  const via = useViaVehicle();
  const { graph } = useRosGraphContext(!via);
  const targeted = useLivelinessGraph(via ? queries : null, opts);
  return via ? targeted : graph;
}
