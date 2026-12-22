import { defineConfig, devices } from "@playwright/test";

/**
 * My Boat owner journeys in the marine interface, against the production build
 * (run `pnpm build:marine` first). Each test starts its own James with its own data
 * folder on a free port, so restarts and an absent Signal K can be tested for real.
 * SCREENSHOTS=1 also writes the pictures used in docs/interface.
 */
export default defineConfig({
  testDir: "e2e-marine",
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    trace: "off",
    actionTimeout: 10_000,
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {},
  },
  projects: [
    { name: "phone", use: { ...devices["Pixel 7"] } },
    { name: "ipad", use: { ...devices["Desktop Chrome"], viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, hasTouch: true } },
  ],
});
