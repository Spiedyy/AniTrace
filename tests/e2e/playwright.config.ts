import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests of the page on a phone viewport. /api/identify, /api/me and
 * tikwm.com are mocked per test — no TikTok, trace.moe, AniList or Claude calls,
 * so these cost no quota or credit.
 *
 *   pnpm e2e
 *
 * Uses the installed Chrome (no Playwright browser download). Reuses a running
 * `pnpm dev` on :3000 — Next 16 allows only one dev server per project.
 */
export default defineConfig({
  testDir: ".",
  testMatch: "*.spec.ts",
  fullyParallel: false,
  retries: 0,
  reporter: [["list"]],
  use: {
    ...devices["Pixel 7"],
    channel: "chrome",
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "pnpm dev",
    url: "http://localhost:3000",
    reuseExistingServer: true,
    timeout: 120_000,
  },
});
