// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildGraph, type TopicEntry } from "../ros/graph";
import { TopicStore } from "../ros/topicStore";
import type { Sample, Transport } from "../transport/types";
import RosImageWidget from "./RosImageWidget";
import { TopicSourceCtx, VehicleStateCtx } from "../vstate/VehicleStateContext";
import type { RosImageWidgetConfig } from "./spec";

const world = vi.hoisted(() => ({ topics: [] as TopicEntry[], store: null as TopicStore | null, status: "connected", active: true,
  frame: { level: 0 } as Record<string, unknown>, frameCalls: [] as unknown[][] }));
vi.mock("../ros/RosGraphContext", () => ({ useRosGraphContext: () => ({ graph: { topics: world.topics }, store: world.store }) }));
vi.mock("../ros/useLivelinessGraph", () => ({
  publisherTypeQuery: (type: string) => type, useLivelinessGraph: () => ({ topics: world.topics }),
}));
vi.mock("../transport/TransportContext", () => ({ useTransportContext: () => ({ status: world.status }) }));
vi.mock("../shell/TabActivity", () => ({ useTabActive: () => world.active }));
vi.mock("../vstate/useVehicleFrame", () => ({ useVehicleFrame: (...args: unknown[]) => { world.frameCalls.push(args); return world.frame; } }));

const topic = (name = "/ouster/nearir_image", domain = 1) => buildGraph([
  `@ros2_lv/${domain}/z/1/1/MP/_/%ouster/driver/${name.replaceAll("/", "%")}/sensor_msgs::msg::dds_::Image_/RIHS01_image/2:2:1,10`,
]).topics[0];
const settings: RosImageWidgetConfig = { type: "ros_image", label: "Lidar", topic: "/ouster/nearir_image", normalize: true, stale_after_s: 3,
  max_hz: 2, max_width: 640, quality: 60, format: "jpeg" };
const frame = { width: 2, height: 1, step: 4, encoding: "mono16", is_bigendian: 0, data: [0, 0, 255, 255] };
let callbacks: Map<string, (sample: Sample) => void>;
let put: ReturnType<typeof vi.fn>;
let subscribe: ReturnType<typeof vi.fn>;
let declareRosSubscriber: ReturnType<typeof vi.fn>;
let announcements: Map<string, { bufferAware: boolean }>;
const tick = (ms = 210) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const publish = async (entry = world.topics[0], message = frame) => {
  // Lyrical buffer-aware publishers need a matching CPU endpoint, not just a Zenoh listener.
  const needsCpu = entry.publishers.some((p) => p.keyexpr.includes("/backends:"));
  if (!needsCpu || announcements.get(`${entry.domainId}:${entry.name}`)?.bufferAware) {
    await act(async () => callbacks.get(entry.dataKeyexpr)?.({ kind: "put", keyexpr: entry.dataKeyexpr, payload: new TextEncoder().encode(JSON.stringify(message)) }));
  }
  await tick();
};
beforeEach(() => {
  vi.useFakeTimers();
  callbacks = new Map(); world.topics = [topic()]; world.status = "connected"; world.active = true;
  world.frame = { level: 0 }; world.frameCalls = [];
  announcements = new Map();
  put = vi.fn();
  const ctx = { createImageData: (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }), putImageData: put };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  subscribe = vi.fn(async (key: string, cb: (sample: Sample) => void) => {
    callbacks.set(key, cb); return { close: async () => { callbacks.delete(key); } };
  });
  declareRosSubscriber = vi.fn(async (info: Parameters<NonNullable<Transport["declareRosSubscriber"]>>[0]) => {
    const id = `${info.domainId}:${info.name}`;
    announcements.set(id, info);
    return { close: async () => { announcements.delete(id); } };
  });
  const transport = { subscribe, declareRosSubscriber, get: async () => [], close: async () => {}, liveliness: { get: async () => [], subscribe: async () => ({ close: async () => {} }) } } as Transport;
  world.store = new TopicStore({ transport, lingerMs: 0, resolver: { resolve: async () => ({ decode: (bytes) => JSON.parse(new TextDecoder().decode(bytes)) }) } });
});
afterEach(() => { cleanup(); world.store?.closeAll(); vi.restoreAllMocks(); vi.useRealTimers(); });

it("starts each buffer-aware image without topic echo and releases its ROS announcement", async () => {
  world.topics = [topic(), topic("/ouster/reflec_image")].map((t) => buildGraph(
    t.publishers.map((p) => `${p.keyexpr}/backends:cpu:`),
  ).topics[0]);
  const view = render(<RosImageWidget widget={settings} />);
  await tick(); await publish();
  expect(screen.getByText("live")).toBeTruthy();
  expect(declareRosSubscriber).toHaveBeenCalledWith(expect.objectContaining({
    domainId: 1, name: "/ouster/nearir_image", typeDds: "sensor_msgs::msg::dds_::Image_",
    typeHash: "RIHS01_image", transientLocal: false, bufferAware: true,
  }));

  // Our own announcement rebuilds the graph; this must not cause a subscribe/announce loop.
  world.topics = world.topics.map((t) => ({ ...t, publishers: [...t.publishers] }));
  view.rerender(<RosImageWidget widget={settings} />); await tick();
  expect(subscribe).toHaveBeenCalledTimes(1);
  expect(declareRosSubscriber).toHaveBeenCalledTimes(1);

  fireEvent.change(screen.getByRole("combobox", { name: "Image topic for Lidar" }), { target: { value: "/ouster/reflec_image" } });
  await tick(); await publish(world.topics[1]);
  expect(screen.getByText("live")).toBeTruthy();
  expect([...announcements.keys()]).toEqual(["1:/ouster/reflec_image"]);
  world.active = false; view.rerender(<RosImageWidget widget={settings} />); await tick();
  expect(announcements.size).toBe(0);
});

it("renders decoded pixels, ages a stopped stream, and does not refresh it on contrast changes", async () => {
  render(<RosImageWidget widget={settings} />);
  await tick(); await publish();
  expect([...put.mock.calls.at(-1)![0].data]).toEqual([0, 0, 0, 255, 255, 255, 255, 255]);
  expect(screen.getByText("live")).toBeTruthy();
  await tick(4000);
  expect(screen.getByText("last frame")).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "Auto contrast" }));
  expect(screen.getByText("last frame")).toBeTruthy();
  await publish(); expect(screen.getByText("live")).toBeTruthy();
});

it("subscribes only to the chosen image and releases the previous topic and hidden Home view", async () => {
  world.topics.push(topic("/ouster/reflec_image"));
  const view = render(<RosImageWidget widget={settings} />);
  await tick(); await publish();
  expect(callbacks.size).toBe(1);
  fireEvent.change(screen.getByRole("combobox", { name: "Image topic for Lidar" }), { target: { value: "/ouster/reflec_image" } });
  await tick();
  expect([...callbacks.keys()]).toEqual([world.topics[1].dataKeyexpr]);
  expect(screen.getByText("Waiting for image data…")).toBeTruthy();
  world.active = false; view.rerender(<RosImageWidget widget={settings} />); await tick();
  expect(callbacks.size).toBe(0);
  world.active = true; view.rerender(<RosImageWidget widget={settings} />); await tick();
  expect(callbacks.size).toBe(1);
  view.unmount(); await tick(); expect(callbacks.size).toBe(0);
});

it("requires an explicit choice for a same-name image in multiple ROS domains", async () => {
  world.topics.push(topic(undefined, 2));
  render(<RosImageWidget widget={settings} />); await tick();
  expect(screen.getByText("Choose a ROS domain for this image topic.")).toBeTruthy();
  expect(callbacks.size).toBe(0);
  fireEvent.change(screen.getByRole("combobox", { name: "ROS domain for Lidar" }), { target: { value: "2" } });
  await tick(); expect([...callbacks.keys()]).toEqual([world.topics[1].dataKeyexpr]);
});

it("keeps a disconnected/disappeared publisher's last frame labeled and reconnects", async () => {
  const view = render(<RosImageWidget widget={settings} />); await tick(); await publish();
  world.status = "disconnected"; world.topics = [];
  view.rerender(<RosImageWidget widget={settings} />);
  expect(screen.getByText("last frame")).toBeTruthy();
  expect(screen.getByRole("img").getAttribute("hidden")).toBeNull();
  world.status = "connected"; world.topics = [topic()]; view.rerender(<RosImageWidget widget={settings} />);
  await tick(4000); expect(screen.getByText("last frame")).toBeTruthy();
  await publish(); expect(screen.getByText("live")).toBeTruthy();
});

it("rejects unsupported encodings and clears the invalid image instead of retaining a live-looking frame", async () => {
  render(<RosImageWidget widget={settings} />); await tick(); await publish();
  await publish(world.topics[0], { ...frame, encoding: "bayer_rggb8" });
  expect(screen.getByRole("alert").textContent).toContain("Unsupported image encoding");
  expect(document.querySelector("canvas")?.hasAttribute("hidden")).toBe(true);
  await publish(); expect(screen.queryByRole("alert")).toBeNull(); expect(screen.getByText("live")).toBeTruthy();
});

it("does not resubscribe when graph objects are refreshed, and enforces the configured allowlist", async () => {
  const config = { ...settings, topics: [settings.topic, "/ouster/reflec_image"] };
  world.topics.push(topic("/camera/image"));
  const view = render(<RosImageWidget widget={config} />); await tick();
  expect(screen.queryByRole("option", { name: "/camera/image" })).toBeNull();
  world.topics = world.topics.map((t) => ({ ...t })); view.rerender(<RosImageWidget widget={config} />); await tick();
  expect(subscribe).toHaveBeenCalledTimes(1);
});

it("reports a configured topic with the wrong ROS type without subscribing", async () => {
  world.topics = [{ ...topic(), typeName: "sensor_msgs/msg/PointCloud2" }];
  render(<RosImageWidget widget={settings} />); await tick();
  expect(screen.getByRole("alert").textContent).toContain("sensor_msgs/msg/PointCloud2");
  expect(callbacks.size).toBe(0);
});

it("does not guess between conflicting image schemas within one domain", async () => {
  world.topics.push({ ...topic(), typeHash: "RIHS01_other", dataKeyexpr: "other/schema" });
  render(<RosImageWidget widget={settings} />); await tick();
  expect(screen.getByText("Multiple image schemas are advertised for this topic in the same domain.")).toBeTruthy();
  expect(callbacks.size).toBe(0);
});

it("draws a sensor_msgs/CompressedImage with the browser's own decoder", async () => {
  world.topics = [{ ...topic("/camera/image_raw/compressed"), typeName: "sensor_msgs/msg/CompressedImage" }];
  const transport = { subscribe, declareRosSubscriber, get: async () => [], close: async () => {}, liveliness: { get: async () => [], subscribe: async () => ({ close: async () => {} }) } } as Transport;
  world.store = new TopicStore({ transport, lingerMs: 0, resolver: { resolve: async () => ({ decode: () => ({ format: "jpeg", data: new Uint8Array([0xff, 0xd8]) }) }) } });
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 320, height: 240, close: () => {} })));
  render(<RosImageWidget widget={{ ...settings, topic: "/camera/image_raw/compressed" }} />); await tick();
  await publish();
  await act(async () => { await Promise.resolve(); });
  expect(drawImage).toHaveBeenCalledTimes(1);
  expect(screen.getByText("320 × 240 · jpeg")).toBeTruthy();
  expect(screen.getByText("live")).toBeTruthy();
  vi.unstubAllGlobals();
});

const vehicleImage = (widget = settings) => <VehicleStateCtx.Provider value={{ enabled: true, client: null, frames: null }}>
  <TopicSourceCtx.Provider value="vehicle"><RosImageWidget widget={widget} /></TopicSourceCtx.Provider>
</VehicleStateCtx.Provider>;

it("disables ambiguous vehicle frames until a unique ROS domain is selected", async () => {
  world.topics.push(topic(undefined, 2));
  const view = render(vehicleImage());
  expect(screen.getByText("Choose a ROS domain for this image topic.")).toBeTruthy();
  expect(world.frameCalls.at(-1)?.[2]).toBe(false);
  fireEvent.change(screen.getByRole("combobox", { name: "ROS domain for Lidar" }), { target: { value: "2" } });
  expect(world.frameCalls.at(-1)).toEqual([settings.topic, expect.objectContaining({ domainId: 2, expected: world.topics[1] }), true]);
  world.topics.push({ ...topic(undefined, 2), typeHash: "other", dataKeyexpr: "other/schema" });
  view.rerender(vehicleImage());
  expect(screen.getByText("Multiple image schemas are advertised for this topic in the same domain.")).toBeTruthy();
  expect(world.frameCalls.at(-1)?.[2]).toBe(false);
  expect(subscribe).not.toHaveBeenCalled();
});

it("respects the configured domain even before browser discovery catches up", () => {
  render(vehicleImage({ ...settings, domain_id: 0 }));
  expect(world.frameCalls.at(-1)).toEqual([settings.topic, expect.objectContaining({ domainId: 0, expected: undefined }), true]);
  expect(subscribe).not.toHaveBeenCalled();
});

it("shows vehicle frames on Home with vehicle state, never subscribing to the raw image", async () => {
  world.frame = { level: 1, url: "blob:frame-1", receivedAt: Date.now(), bytes: 20480,
    header: { v: 1, epoch: "e", seq: 4, t: "sensor_msgs/msg/Image", w: 320, h: 16, sw: 1024, sh: 64, enc: "mono16", age: 120 } };
  render(vehicleImage({ ...settings, max_width: 320, quality: 50 }));
  await tick();
  expect(callbacks.size).toBe(0);
  expect(screen.getByRole("img").getAttribute("src")).toBe("blob:frame-1");
  expect(screen.getByText("320 × 16 of 1024 × 64 · mono16 · 20 KB")).toBeTruthy();
  expect(screen.getByText("reduced for the link")).toBeTruthy();
  expect(screen.getByText("live")).toBeTruthy();
  expect(world.frameCalls.at(-1)).toEqual(["/ouster/nearir_image", { maxHz: 2, maxWidth: 320, quality: 50, format: "jpeg", normalize: true, expected: world.topics[0] }, true]);
});
