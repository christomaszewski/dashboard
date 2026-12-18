// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TransportCtx, type TransportContextValue } from "../transport/TransportContext";
import type { Transport } from "../transport/types";
import { EMPTY_GRAPH } from "./graph";
import { publisherTypeQuery, serviceQuery, useLivelinessGraph } from "./useLivelinessGraph";

const raw = "sensor_msgs::msg::dds_::Image_";
const compressed = "sensor_msgs::msg::dds_::CompressedImage_";
const queries = [publisherTypeQuery(raw), publisherTypeQuery(compressed)];
const image = (type: string) => `@ros2_lv/0/z/1/1/MP/%/%/camera/%image/${type}/RIHS01_cc/2:2:1,10`;
const service = "@ros2_lv/0/z/1/2/SS/%/%/camera/%snap/std_srvs::srv::dds_::Trigger_/RIHS01_aa/::,";
const tick = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

function fixture() {
  const get = vi.fn<Transport["liveliness"]["get"]>().mockResolvedValue([]);
  const transport: Transport = {
    get: vi.fn(), subscribe: vi.fn(), close: vi.fn(), liveliness: { get, subscribe: vi.fn() },
  };
  const ctx: TransportContextValue = { transport, status: "connected", locator: "ws/vehicle:10000", error: "" };
  const wrapper = ({ children }: { children: ReactNode }) => <TransportCtx.Provider value={{ ...ctx }}>{children}</TransportCtx.Provider>;
  return { ctx, get, transport, wrapper };
}

it("keeps the last complete image graph through a failed refresh and accepts a confirmed disappearance", async () => {
  const { get, wrapper } = fixture();
  get.mockResolvedValueOnce([image(raw)]).mockResolvedValueOnce([image(compressed)]);
  const { result } = renderHook(() => useLivelinessGraph(queries), { wrapper });
  await tick();
  const complete = result.current;
  expect(complete.topics).toHaveLength(2);
  get.mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce([image(compressed)]);
  await tick(15_000);
  expect(result.current).toBe(complete);
  get.mockResolvedValueOnce([image(raw)]);
  await tick(15_000);
  const selected = result.current;
  expect(selected.topics).toHaveLength(1);
  get.mockRejectedValueOnce(new Error("timeout"));
  await tick(15_000);
  expect(result.current).toBe(selected);
  await tick(15_000);
  expect(result.current.topics).toHaveLength(0);
});

it("does not reuse a publisher graph after changing queries, transport or endpoint", async () => {
  const { ctx, get, transport, wrapper } = fixture();
  get.mockResolvedValueOnce([image(raw)]);
  const { result, rerender } = renderHook((patterns: string[]) => useLivelinessGraph(patterns), { initialProps: queries, wrapper });
  await tick();
  expect(result.current.topics).toHaveLength(1);
  get.mockRejectedValueOnce(new Error("timeout"));
  rerender([queries[0]]);
  expect(result.current).toBe(EMPTY_GRAPH);
  await tick();
  expect(result.current).toBe(EMPTY_GRAPH);
  get.mockResolvedValue([image(raw)]);
  await tick(15_000);
  expect(result.current.topics).toHaveLength(1);
  ctx.transport = { ...transport };
  rerender([queries[0]]);
  expect(result.current).toBe(EMPTY_GRAPH);
  await tick();
  expect(result.current.topics).toHaveLength(1);
  ctx.locator = "ws/other:10000";
  rerender([queries[0]]);
  expect(result.current).toBe(EMPTY_GRAPH);
});

it("removes a service after a rejected discovery, even if the previous refresh finishes late", async () => {
  const { get, wrapper } = fixture();
  get.mockResolvedValueOnce([service]);
  const { result } = renderHook(() => useLivelinessGraph([serviceQuery("/snap")], { withServerNodes: true }), { wrapper });
  await tick();
  expect(result.current.services).toHaveLength(1);
  let finish!: (tokens: string[]) => void;
  get.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; })).mockRejectedValueOnce(new Error("timeout"));
  await tick(30_000);
  expect(result.current.services).toHaveLength(0);
  finish([service]);
  await tick();
  expect(result.current.services).toHaveLength(0);
});
