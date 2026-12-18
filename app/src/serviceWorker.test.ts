import { describe, expect, it, vi } from "vitest";
import source from "../public/sw.js?raw";

const origin = "https://vehicle.test";
const html = (body: string, status = 200) => new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8" } });

// Exercise the shipped worker's event handlers with an in-memory CacheStorage and an offline network.
function worker() {
  const shell = new Map<string, Response>();
  const assets = new Map<string, Response>();
  const caches = {
    keys: async () => ["dashboard-shell-v1", "dashboard-assets-v1", "other-app-v1"],
    delete: vi.fn(),
    open: async (name: string) => {
      const entries = name === "dashboard-shell-v1" ? shell : assets;
      return {
        put: async (key: string, value: Response) => entries.set(key, value),
        match: async (key: string) => entries.get(key)?.clone(),
        add: async (key: string) => entries.set(key, new Response("asset")),
      };
    },
  };
  const fetch = vi.fn<() => Promise<Response>>().mockRejectedValue(new Error("offline"));
  const handlers = {} as {
    install: (event: Pick<ExtendableEvent, "waitUntil">) => void;
    activate: (event: Pick<ExtendableEvent, "waitUntil">) => void;
    fetch: (event: Pick<FetchEvent, "respondWith"> & { request: Pick<Request, "method" | "url" | "mode"> }) => void;
  };
  const self = {
    location: { origin },
    addEventListener: (name: string, fn: unknown) => Object.assign(handlers, { [name]: fn }),
    skipWaiting: vi.fn(),
    clients: { claim: vi.fn() },
  };
  new Function("self", "caches", "fetch", source)(self, caches, fetch);
  function lifecycle(name: "install" | "activate") {
    const pending: Promise<unknown>[] = [];
    handlers[name]({ waitUntil: promise => pending.push(promise) });
    return Promise.all(pending);
  }
  function request(path: string, mode: RequestMode = "navigate") {
    let response: Promise<Response> | undefined;
    handlers.fetch({
      request: { url: new URL(path, origin).href, method: "GET", mode },
      respondWith: value => { response = Promise.resolve(value); },
    });
    return response;
  }
  return { shell, assets, caches, fetch, lifecycle, request };
}

describe("dashboard service worker", () => {
  it("replaces a miscached run listing on upgrade while retaining configuration and unrelated caches", async () => {
    const w = worker();
    w.shell.set("/", html("Run listing"));
    w.shell.set("/config/runtime.json", new Response("{}"));
    const entry = '<script type="module" src="/assets/index-abc.js"></script>';
    w.fetch.mockResolvedValueOnce(html(entry));
    await w.lifecycle("install");
    await w.lifecycle("activate");
    expect(w.assets.has("/assets/index-abc.js")).toBe(true);
    expect(await (await w.request("/"))?.text()).toBe(entry);
    expect(await (await w.request("/config/runtime.json", "cors"))?.text()).toBe("{}");
    expect(w.caches.delete).not.toHaveBeenCalledWith("other-app-v1");
  });

  it("keeps the previous offline shell when an installation fetch returns a non-HTML response", async () => {
    const w = worker();
    w.shell.set("/", html("previous dashboard"));
    w.fetch.mockResolvedValueOnce(new Response("not the entry document"));
    await expect(w.lifecycle("install")).rejects.toThrow("Dashboard entry document unavailable");
    expect(await (await w.request("/"))?.text()).toBe("previous dashboard");
  });

  it("bypasses run files, clouds, config and other non-entry navigations entirely", () => {
    const w = worker();
    for (const path of ["/rig-data/runs/run1/", "/clouds/a.bpf", "/config/dashboard.yaml", "/assets/index.js", "/other", "https://other.test/"]) {
      expect(w.request(path)).toBeUndefined();
    }
    for (const path of ["/rig-data/runs/run1/", "/clouds/a.bpf", "/config/scan.bpf"]) {
      expect(w.request(path, "cors")).toBeUndefined();
    }
    expect(w.fetch).not.toHaveBeenCalled();
  });

  it.each(["/?cloud=one", "/index.html?cloud=two"])("caches only successful HTML for %s under the canonical root", async path => {
    const w = worker();
    w.fetch.mockResolvedValueOnce(html("dashboard")).mockResolvedValueOnce(html("missing", 404))
      .mockResolvedValueOnce(new Response("file"));
    expect(await (await w.request(path))?.text()).toBe("dashboard");
    expect((await w.request(path))?.status).toBe(404);
    expect(await (await w.request(path))?.text()).toBe("file");
    expect(await (await w.request("/"))?.text()).toBe("dashboard");
  });

  it.each(["/config/dashboard.yaml", "/config/runtime.json"])("retains the authoritative 404 for %s while offline", async path => {
    const w = worker();
    w.shell.set(path, new Response("removed config"));
    w.fetch.mockResolvedValueOnce(new Response("missing", { status: 404 }));
    expect((await w.request(path, "cors"))?.status).toBe(404);
    expect((await w.request(path, "cors"))?.status).toBe(404);
  });
});
