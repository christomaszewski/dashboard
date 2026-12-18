// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LifecycleProvider } from "../lifecycle/LifecycleContext";
import type { LifecycleService } from "../lifecycle/types";
import { useLifecycle } from "../lifecycle/useLifecycle";
import { TransportCtx } from "../transport/TransportContext";
import type { Transport } from "../transport/types";
import { RigProvider } from "./RigContext";
import { RowActions, RowPill } from "./RowActions";
import type { RigStackRow } from "./types";
import { useRig } from "./useRig";

// Use the real context lookups, action handlers and clients with fixed discovery results.
vi.mock("../lifecycle/useLifecycle", () => ({ useLifecycle: vi.fn() }));
vi.mock("./useRig", () => ({ useRig: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const row: RigStackRow = {
  name: "cam_front", service: "camera-service", tier: "sensor", order: 30, enabled: true, project: "cam_front",
  state: "running", health: "healthy", op_state: "standby", running: 2, total: 2, state_verbs: true, self: false,
};

function camera(vehicleId: string, active = false): LifecycleService {
  return {
    key: `fleet/${vehicleId}/svc/${row.name}/lifecycle`, vehicleId, instance: row.name, alive: true,
    descriptor: { schema_version: 1, service: row.service, instance: row.name, state: active ? "active" : "inactive",
      transitions: active ? ["deactivate"] : ["activate"] },
  };
}

function show(services: LifecycleService[], confirm = false) {
  const get = vi.fn<Transport["get"]>(async keyexpr => [{ keyexpr, payload: new TextEncoder().encode('{"ok":true}') }]);
  const transport: Transport = { get, subscribe: vi.fn(), liveliness: { subscribe: vi.fn(), get: vi.fn() }, close: vi.fn() };
  vi.mocked(useLifecycle).mockReturnValue(services);
  const view = (vehicleId: string) => {
    vi.mocked(useRig).mockReturnValue({
      agents: [{ key: `fleet/${vehicleId}/rig`, vehicleId, alive: true,
        descriptor: { schema_version: 1, service: "rig-agent", vehicle_id: vehicleId } }],
      jobs: [], refresh: vi.fn(),
    });
    return <TransportCtx.Provider value={{ transport, status: "connected", error: "", locator: "ws://test" }}>
      <RigProvider><LifecycleProvider>
        <RowPill row={row} />
        <RowActions row={row} confirm={confirm} />
      </LifecycleProvider></RigProvider>
    </TransportCtx.Provider>;
  };
  const { rerender } = render(view("1"));
  return { get, select: (vehicleId: string) => rerender(view(vehicleId)) };
}

describe("rig deployment rows", () => {
  it("uses the rig state and job when only a different vehicle advertises this camera", async () => {
    const { get } = show([camera("2", true)]);
    expect(screen.getByText("standby")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "deactivate" })).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "activate" })); });
    expect(get).toHaveBeenCalledExactlyOnceWith("fleet/1/rig/jobs/submit", expect.anything());
  });

  it("targets the selected vehicle's lifecycle even when another camera was discovered first", async () => {
    const local = camera("1");
    const { get } = show([camera("2", true), local]);
    expect(screen.getByText("inactive").title).toBe(`lifecycle ${local.key}`);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "activate" })); });
    expect(get).toHaveBeenCalledExactlyOnceWith(`${local.key}/change_state`, expect.anything());
  });

  it("keeps the selected camera offline even if another vehicle's camera is live", () => {
    const { get } = show([camera("2", true), { ...camera("1"), alive: false }]);
    expect(screen.getByText("inactive · offline")).toBeTruthy();
    expect((screen.getByRole("button", { name: "activate" }) as HTMLButtonElement).disabled).toBe(true);
    expect(get).not.toHaveBeenCalled();
  });

  it.each(["activate", "down"])("resets a pending %s confirmation when the agent changes", action => {
    const { get, select } = show([camera("1"), camera("2")], true);
    fireEvent.click(screen.getByRole("button", { name: action }));
    expect(screen.getByRole("button", { name: `${action}?` })).toBeTruthy();
    select("2");
    fireEvent.click(screen.getByRole("button", { name: action }));
    expect(get).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: `${action}?` })).toBeTruthy();
  });

  it.each(["activate", "down"])("keeps %s disabled when a previous result expires during the next call", async action => {
    vi.useFakeTimers();
    const { get } = show([camera("1")]);
    const button = screen.getByRole("button", { name: action }) as HTMLButtonElement;
    await act(async () => { fireEvent.click(button); });
    expect(screen.getByText(action === "activate" ? "activate: ok" : "down queued")).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(4000));
    get.mockImplementationOnce(() => new Promise(() => {}));
    fireEvent.click(button);
    expect(button.disabled).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(2100));
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it.each(["activate", "down"])("keeps a new %s confirmation after a prior error expires", async action => {
    vi.useFakeTimers();
    const { get } = show([camera("1")], true);
    const button = screen.getByRole("button", { name: action });
    get.mockRejectedValueOnce(new Error("unavailable"));
    fireEvent.click(button);
    await act(async () => { fireEvent.click(button); });
    expect(screen.getByText(/unavailable/)).toBeTruthy();
    fireEvent.click(button);
    await act(() => vi.advanceTimersByTimeAsync(6100));
    expect(button.textContent).toBe(`${action}?`);
    expect(get).toHaveBeenCalledTimes(1);
  });
});
