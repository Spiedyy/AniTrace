import { afterEach, describe, expect, it, vi } from "vitest";

describe("/api/health", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("reports the deployed commit (short) and never caches", async () => {
    vi.stubEnv("RENDER_GIT_COMMIT", "002ecda1234567890");
    const { GET } = await import("@/app/api/health/route");
    const res = GET();
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({ ok: true, commit: "002ecda" });
  });

  it("says 'local' outside Render", async () => {
    vi.stubEnv("RENDER_GIT_COMMIT", "");
    const { GET } = await import("@/app/api/health/route");
    expect((await GET().json()).commit).toBe("local");
  });
});
