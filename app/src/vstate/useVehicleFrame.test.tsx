// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { Transport } from "../transport/types";
import { VehicleStateCtx } from "./VehicleStateContext";
import { encodeFrameReply, type FrameHeader } from "./frames";
import { useVehicleFrame } from "./useVehicleFrame";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it("ages the original pixels through heartbeats and clears them on a domain mismatch", async () => {
  vi.useFakeTimers();
  const revoke = vi.fn();
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = () => "blob:original";
    static revokeObjectURL = revoke;
  });
  const source: FrameHeader = { v: 1, epoch: "e", seq: 2, d: 0, t: "sensor_msgs/msg/Image", type_hash: "RIHS01_cc" };
  const pixels = { ...source, mime: "image/jpeg", age: 2500, w: 640, h: 480 };
  let payload = encodeFrameReply(pixels, new Uint8Array([1]));
  const transport: Transport = {
    get: async (keyexpr) => [{ keyexpr, payload }],
    subscribe: vi.fn(), close: vi.fn(), liveliness: { get: vi.fn(), subscribe: vi.fn() },
  };
  const frames = { transport, base: "fleet/one/dash/d/state" };
  const wrapper = ({ children }: { children: ReactNode }) =>
    <VehicleStateCtx.Provider value={{ enabled: true, client: null, frames }}>{children}</VehicleStateCtx.Provider>;
  const { result } = renderHook(() => useVehicleFrame("/image", {
    domainId: 0, maxHz: 2, maxWidth: 640, quality: 60, format: "jpeg", normalize: true,
  }, true), { wrapper });
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await tick(1);
  const first = result.current;
  expect(first.url).toBe("blob:original");
  payload = encodeFrameReply(source);
  await tick(1000);
  expect(result.current).toMatchObject({ url: first.url, receivedAt: first.receivedAt, header: pixels });
  expect(Date.now() - result.current.receivedAt! + result.current.header!.age!).toBeGreaterThan(3000);
  payload = encodeFrameReply({ ...source, s: 1 });
  await tick(500);
  expect(result.current.header).toMatchObject({ age: 2500, s: 1 });
  payload = encodeFrameReply({ ...pixels, d: 7 }, new Uint8Array([2]));
  await tick(500);
  expect(result.current.url).toBeUndefined();
  expect(result.current.error).toMatch(/domain/);
  expect(revoke).toHaveBeenCalledWith(first.url);
});
