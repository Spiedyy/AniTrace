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

  it("reports the trace.moe cap per post, so the eval can estimate its cost", async () => {
    vi.stubEnv("ANITRACE_CONSTRAINED", "1");
    let { GET } = await import("@/app/api/health/route");
    expect((await GET().json()).traceMoeSearchesPerPost).toBe(12);

    vi.unstubAllEnvs();
    vi.stubEnv("ANITRACE_CONSTRAINED", "");
    vi.stubEnv("RENDER", "");
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("TRACE_MOE_MAX_SEARCHES", "");
    vi.resetModules();
    ({ GET } = await import("@/app/api/health/route"));
    expect((await GET().json()).traceMoeSearchesPerPost).toBe(36);
  });

  it("says 'local' outside Render", async () => {
    vi.stubEnv("RENDER_GIT_COMMIT", "");
    const { GET } = await import("@/app/api/health/route");
    expect((await GET().json()).commit).toBe("local");
  });
});
