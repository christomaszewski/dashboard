import { Suspense, lazy, useEffect, useRef, type ReactNode } from "react";
import { useTransportContext } from "../transport/TransportContext";
import { CameraConsole } from "../streams/CameraConsole";
import { LifecycleServicesCard } from "../lifecycle/LifecycleServicesCard";
import { PlaybackServicesCard } from "../playback/PlaybackServicesCard";
import { HealthTab } from "../health/HealthTab";
import { HealthServicesCard } from "../health/HealthServicesCard";
import { RosExplorer } from "../ros/RosExplorer";
import { KeyspaceDebug } from "../debug/KeyspaceDebug";
import { HomeTab } from "../home/HomeTab";
import { RigTab } from "../rig/RigTab";
import { LogsTab } from "../logs/LogsTab";
import { visibleTabs, type TabVisibility } from "../config/schema";
import { TabBar } from "./TabBar";
import { useHashRoute, type TabId } from "./useHashRoute";
import { TabActivity } from "./TabActivity";
import { connectionDiagnostics } from "../transport/connectionDiagnostics";
import { RadioIndicators } from "../health/RadioIndicator";
import { CurrentRunIndicators } from "../rig/CurrentRunIndicators";

// Lazy: three.js + the BPF loaders live in their own chunk, downloaded on first visit only.
const CloudsTab = lazy(() => import("../clouds/CloudsTab"));
const Ros3DTab = lazy(() => import("../ros3d/Ros3DTab"));

/**
 * The tabbed shell. All ACTIVE panels stay MOUNTED across tab switches — the inactive ones are
 * hidden with CSS only (`.hidden-tab`), so switching never tears down WebRTC sessions, zenoh
 * subscriptions, scroll positions, or <details> state. (Not the `hidden` attribute — `.page
 * { display:flex }` overrides it.) Two config-driven exceptions: tabs the instance YAML does not
 * opt into (`tabs:` — Home is the only default) are not rendered at all, and the heavy Clouds tab
 * mounts on FIRST visit (kept mounted after) so its chunk only loads when someone opens it.
 */
export function Shell({ title, subtitle, tabs }: { title?: string; subtitle?: string; tabs?: TabVisibility }) {
  const { status, error, locator } = useTransportContext();
  const brand = title ?? "Vehicle Dashboard";
  const caption = subtitle ?? (title ? undefined : "Phase 1");
  useEffect(() => {
    const previous = document.title;
    document.title = brand;
    return () => { document.title = previous; };
  }, [brand]);
  const visible = visibleTabs(tabs);
  const { routed, navigate } = useHashRoute();
  const tab = routed !== null && visible.includes(routed) ? routed : visible[0];

  const visited = useRef(new Set<TabId>());
  visited.current.add(tab);

  const pillClass = status === "connected" ? "ok" : status === "error" ? "err" : "warn";
  const panelClass = (id: TabId) => `page tab-panel${id === tab ? "" : " hidden-tab"}`;
  // Each panel says whether it is the visible one: a hidden tab's views pause their work and do not
  // hold shared subscriptions (the whole ROS graph, say) open.
  const panel = (id: TabId, children: ReactNode) => (
    <main className={panelClass(id)}><TabActivity.Provider value={id === tab}>{children}</TabActivity.Provider></main>
  );

  return (
    <>
      <header className="topbar">
        <span className="brand">
          {brand}{caption && <small>{caption}</small>}
        </span>
        <TabBar tabs={visible} tab={tab} navigate={navigate} />
        <CurrentRunIndicators />
        <span className="spacer" />
        <span className="locator">{locator}</span>
        <span className="topbar-status">
          <RadioIndicators />
          <button type="button" className={`pill ${pillClass}`} aria-label="Download connection diagnostics"
            title={`${error ? `${error}\n` : ""}Download connection diagnostics`}
            onClick={() => { connectionDiagnostics(); window.dashboardConnectionDiagnostics?.download(); }}>{status}</button>
        </span>
      </header>
      {status === "error" && (
        <main className="page">
          <div className="error-box">
            {error}
            {"\n\n"}Is the dashboard-zenoh sidecar up and reachable at that locator? Retrying…
          </div>
        </main>
      )}
      {visible.includes("home") && panel("home", <HomeTab navigate={navigate} tabs={visible} />)}
      {visible.includes("health") && panel("health", <HealthTab />)}
      {visible.includes("cameras") && panel("cameras", <>
        <LifecycleServicesCard />
        <PlaybackServicesCard />
        <CameraConsole />
        <HealthServicesCard />
      </>)}
      {visible.includes("ros") && panel("ros", <RosExplorer active={tab === "ros"} />)}
      {visible.includes("rig") && panel("rig", <RigTab />)}
      {visible.includes("ros3d") && visited.current.has("ros3d") && panel("ros3d",
        <Suspense fallback={<p className="empty">Loading 3D view…</p>}><Ros3DTab active={tab === "ros3d"} /></Suspense>)}
      {visible.includes("logs") && panel("logs", <LogsTab active={tab === "logs"} />)}
      {visible.includes("clouds") && visited.current.has("clouds") && panel("clouds",
        <Suspense fallback={<p className="empty">loading viewer…</p>}><CloudsTab /></Suspense>)}
      {visible.includes("debug") && panel("debug", <KeyspaceDebug />)}
    </>
  );
}
