import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import wasm from "vite-plugin-wasm";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const repo = fileURLToPath(new URL("..", import.meta.url));
let revision = process.env.DASHBOARD_BUILD_REVISION || "unknown";
let dirty = false;
try {
  if (revision === "unknown") revision = execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { cwd: repo, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  dirty = !!execFileSync("git", ["status", "--porcelain", "--", "app"], { cwd: repo, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
} catch { /* Source archives and Docker contexts need not include .git. */ }
// Docker builds omit .git; the content fingerprint still identifies the exact frontend sources.
const app = fileURLToPath(new URL(".", import.meta.url));
const hash = createHash("sha256");
function sourceFiles(path: string): string[] {
  return readdirSync(path, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
    ? sourceFiles(join(path, entry.name)) : entry.isFile() ? [join(path, entry.name)] : []);
}
for (const file of [...sourceFiles(join(app, "src")), ...sourceFiles(join(app, "patches")),
  ...["index.html", "public/sw.js", "package.json", "package-lock.json", "vite.config.ts"].map(name => join(app, name))].sort()) {
  hash.update(relative(app, file)); hash.update("\0"); hash.update(readFileSync(file)); hash.update("\0");
}
const sourceHash = hash.digest("hex");

// zenoh-ts imports WebAssembly. Modern browsers support top-level await natively.
export default defineConfig({
  define: { __DASHBOARD_BUILD__: JSON.stringify({ revision, dirty, builtAt: new Date().toISOString(), sourceHash }) },
  plugins: [react(), wasm(), {
    name: "dashboard-service-worker",
    apply: "build",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "sw.js", source: readFileSync(join(app, "public/sw.js")) });
    },
  }],
  // Only the offline worker belongs in a production bundle. Keep local public/config files private.
  build: { copyPublicDir: false },
  worker: { format: "es" }, // PointCloud2 worker lazily imports the bundled ROS message definitions.
  server: { host: "127.0.0.1", port: 5173 }, // LAN access requires an explicit --host.
  // build outDir = default (app/dist); deploy/Dockerfile.web bakes the bundle into the dashboard-web image.
});
