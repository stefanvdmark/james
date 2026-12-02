import os from "node:os";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 8098);
const dataDir = path.join(os.tmpdir(), `james-e2e-${PORT}`);

/**
 * Browser flow against the production build (run `pnpm build` first).
 * Set PLAYWRIGHT_CHROMIUM_EXECUTABLE to use a pre-installed Chromium.
 */
export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: "off",
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {},
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "tablet", use: { ...devices["Desktop Chrome"], viewport: { width: 768, height: 1024 } } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    command: `rm -rf ${dataDir} && node apps/core/dist/server.mjs`,
    url: `http://127.0.0.1:${PORT}/api/v1/health`,
    reuseExistingServer: false,
    env: {
      JAMES_MODE: "demo",
      JAMES_PORT: String(PORT),
      JAMES_HOST: "127.0.0.1",
      JAMES_DATA_DIR: dataDir,
      JAMES_LOG_LEVEL: "warn",
      JAMES_DEMO_STALE_AFTER_SEC: "45",
      JAMES_AI_PROVIDER: "none",
    },
  },
});
