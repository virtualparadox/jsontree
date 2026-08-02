import { defineConfig } from "@playwright/test";

/**
 * Local only, deliberately: there is no CI wiring here and none is wanted.
 *
 *   npm run test:e2e                        all three engines
 *   npm run test:e2e -- --project=webkit    one of them
 *   npm run test:e2e -- --headed            watch it happen
 *   npm run test:e2e -- --ui                pick and step through
 *
 * The dev server runs on 5174 so a `npm run dev` you already have open on 5173
 * keeps working while the suite runs.
 */
export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: true,
  reporter: [["list"]],
  timeout: 45_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: "http://localhost:5174",
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
  },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "firefox", use: { browserName: "firefox" } },
    // WebKit is noticeably slower here under a full parallel run, and reading a
    // file into a worker is the slowest thing the suite does. Give it room
    // rather than letting a timeout masquerade as a failure.
    { name: "webkit", use: { browserName: "webkit" }, timeout: 90_000 },
  ],
  webServer: {
    command: "npm run dev -- --port 5174 --strictPort",
    url: "http://localhost:5174",
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
