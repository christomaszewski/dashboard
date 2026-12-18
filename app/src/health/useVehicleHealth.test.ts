// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildGraph } from "../ros/graph";
import type { Transport } from "../transport/types";
import { VehicleStateClient } from "../vstate/client";
import type { ViewSpec } from "../vstate/protocol";
import { VehicleStateServer } from "../vstate/server";
import { FakeStore, LoopbackTransport } from "../vstate/testkit";
import { HealthDiscovery } from "./discovery";
import type { HealthService } from "./types";
import { useVehicleHealth } from "./useVehicleHealth";

const topic = buildGraph([
  "@ros2_lv/0/z/1/1/MP/%/%/sensors/%diagnostics/diagnostic_msgs::msg::dds_::DiagnosticArray_/RIHS01_aa/2:2:1,10",
]).topics[0];
let discovery: HealthDiscovery;
let server: VehicleStateServer;
let client: VehicleStateClient;
let services: HealthService[];
let changed: () => void;
const settle = () => act(() => vi.advanceTimersByTimeAsync(600));

beforeEach(() => {
  vi.useFakeTimers();
  services = [];
  changed = () => {};
  discovery = new HealthDiscovery({} as Transport);
  discovery.observe((all) => { services = all; changed(); });
  server = new VehicleStateServer({
    store: new FakeStore(),
    health: {
      retain() {}, release() {}, list: () => services,
      subscribe(cb) { changed = cb; return () => { changed = () => {}; }; },
    },
  });
  client = new VehicleStateClient({ transport: new LoopbackTransport(server), base: "fleet/r1/dash/d/state" });
});

afterEach(async () => {
  cleanup();
  client.close();
  server.close();
  await discovery.stop();
  vi.useRealTimers();
});

it("carries a non-fleet diagnostic fault and its recovery to the browser, scoped by domain", async () => {
  const publish = (domainId: number, level: number) => discovery.ingestRos({ ...topic, domainId }, {
    status: [{ name: "Drive / left: °C", level, message: level ? "overheated" : "OK", values: [] }],
  });
  publish(1, 2);
  publish(2, 0);
  const { result } = renderHook(() => useVehicleHealth(client));
  await settle();
  expect(result.current.errors).toEqual([]);
  expect(result.current.services.map(s => [s.vehicleId, s.snapshot.status[0].level])).toEqual([
    ["ROS domain 1", 2], ["ROS domain 2", 0],
  ]);
  expect(result.current.events[0]).toMatchObject({ message: "overheated", level: 2 });
  publish(1, 0);
  await settle();
  expect(result.current.services[0].snapshot.status[0]).toMatchObject({ message: "OK", level: 0 });
});

it("surfaces a rejected health item and clears its error when it leaves the index", async () => {
  discovery.ingestRos(topic, { status: [
    { name: "x".repeat(256), level: 2, values: [] },
    { name: "battery", level: 0, values: [] },
  ] });
  const { result } = renderHook(() => useVehicleHealth(client));
  await settle();
  expect(result.current.services.map(s => s.instance)).toEqual(["battery"]);
  expect(result.current.errors[0]).toMatch(/health key/);
  services = services.filter(s => s.instance === "battery");
  changed();
  await settle();
  expect(result.current.errors).toEqual([]);
});

it.each([false, true])("keeps fleet health working with a legacy diagnostics index (rollback: %s)", async (rollback) => {
  discovery.ingestRos(topic, { status: [
    { name: "motor", level: 2, values: [] },
    { name: "cam", level: 0, values: [
      { key: "health.vehicle_id", value: "r1" }, { key: "health.instance", value: "cam" },
    ] },
  ] });
  const { result } = renderHook(() => useVehicleHealth(client));
  if (rollback) {
    await settle();
    expect(result.current.services).toHaveLength(2);
  }
  const register = server.register.bind(server);
  vi.spyOn(server, "register").mockImplementation(raw => {
    if ((raw as ViewSpec).items.some(item => item.health?.startsWith("ros2/")))
      throw new Error('items[2].health must be "*" or a health key');
    return register(raw);
  });
  const poll = server.poll.bind(server);
  vi.spyOn(server, "poll").mockImplementation(async (raw) => {
    const reply = await poll(raw);
    if ("items" in reply) {
      for (const [, state] of reply.items) delete state.ros_health;
    }
    return reply;
  });
  if (rollback) client.acquire({ node: "/extra" }); // a changed view forces re-registration
  await settle();
  expect(result.current.errors[0]).toMatch(/Update dashboard-state/);
  expect(result.current.services.map(s => s.key)).toEqual(["fleet/r1/svc/cam/health"]);
});
