import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { isSafeRemoteUrl } from "@/lib/safe-url";
import { parseIdentifyRequest, MAX_EXCLUDE_IDS } from "@/lib/identify-request";
import { popupClosePage } from "@/lib/mal-auth";

const jsonRequest = (body: unknown) =>
  new Request("http://localhost/api/identify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

describe("server-side fetch guard (SSRF / ffmpeg protocols)", () => {
  it.each([
    "https://v16m.tiktokcdn.com/abc/video.mp4",
    "http://v19.tiktokcdn-us.com/abc.mp4",
    "https://www.tikwm.com/video/media/play/123.mp4",
  ])("allows %s", (u) => expect(isSafeRemoteUrl(u)).toBe(true));

  it.each([
    "file:///etc/passwd",
    "concat:/etc/passwd|/etc/hosts",
    "data:video/mp4;base64,AAAA",
    "https://localhost/x",
    "http://127.0.0.1:3000/api",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.5/x",
    "http://192.168.1.1/x",
    "http://[::1]/x",
    "https://user:pass@cdn.example.com/x",
    "https://8.8.8.8/x",
    "",
    null,
  ])("blocks %s", (u) => expect(isSafeRemoteUrl(u as string)).toBe(false));

  it("ffmpeg always runs with a protocol whitelist", async () => {
    const { FFMPEG_SAFE_ARGS } = await import("@/lib/frame-extractor");
    const idx = FFMPEG_SAFE_ARGS.indexOf("-protocol_whitelist");
    expect(idx).toBeGreaterThanOrEqual(0);
    const allowed = FFMPEG_SAFE_ARGS[idx + 1].split(",");
    expect(allowed).not.toContain("concat");
    expect(allowed).not.toContain("data");
    expect(allowed).not.toContain("subfile");
  });
});

describe("/api/identify input validation", () => {
  it("rejects malformed JSON with 400 (was a 500)", async () => {
    const res = await parseIdentifyRequest(jsonRequest("{not json"));
    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(400);
  });

  it("rejects missing and non-TikTok URLs", async () => {
    for (const body of [{}, { url: 5 }, { url: "https://evil.com/x" }]) {
      const res = await parseIdentifyRequest(jsonRequest(body));
      expect((res as Response).status).toBe(400);
    }
  });

  it("keeps only positive integer exclusion ids, capped", async () => {
    const ids = [1, 2.5, -3, "4", 0, ...Array.from({ length: 100 }, (_, i) => i + 10)];
    const res = await parseIdentifyRequest(
      jsonRequest({ url: "https://vt.tiktok.com/ZSabc/", excludeMalIds: ids })
    );
    expect(res).not.toBeInstanceOf(Response);
    const { excludeMalIds } = res as { excludeMalIds: number[] };
    expect(excludeMalIds[0]).toBe(1);
    expect(excludeMalIds.every((n) => Number.isInteger(n) && n > 0)).toBe(true);
    expect(excludeMalIds.length).toBe(MAX_EXCLUDE_IDS);
  });
});

describe("MAL OAuth", () => {
  beforeEach(() => {
    vi.stubEnv("MAL_CLIENT_ID", "client");
    vi.stubEnv("MAL_CLIENT_SECRET", "secret");
    vi.stubEnv("MAL_REDIRECT_URI", "http://localhost:3000/api/auth/mal/callback");
  });
  afterEach(() => vi.unstubAllEnvs());

  const callback = async (query: string, cookie?: string) => {
    const { GET } = await import("@/app/api/auth/mal/callback/route");
    return GET(
      new NextRequest(`http://localhost:3000/api/auth/mal/callback?${query}`, {
        headers: cookie ? { cookie } : {},
      })
    );
  };
  const pkceCookie = (state: string) =>
    `mal_pkce=${encodeURIComponent(JSON.stringify({ verifier: "v".repeat(64), state }))}`;

  it("rejects a state mismatch (CSRF) without exchanging the code", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const res = await callback("code=abc&state=attacker", pkceCookie("real-state"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("error=state_mismatch");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects a callback with no PKCE cookie", async () => {
    const res = await callback("code=abc&state=s");
    expect(res.headers.get("location")).toContain("error=missing_params");
  });

  it("passes through a user denial from MAL", async () => {
    const res = await callback("error=access_denied");
    expect(res.headers.get("location")).toContain("error=access_denied");
  });

  it("the redirect fallback clears a stale popup cookie (stranded-login bug)", async () => {
    const { GET } = await import("@/app/api/auth/mal/route");
    const res = await GET();
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("myanimelist.net/v1/oauth2/authorize");
    const setCookies = res.headers.getSetCookie().join("\n");
    expect(setCookies).toMatch(/mal_is_popup=;/);
    expect(setCookies).toMatch(/mal_pkce=.*HttpOnly/i);
  });

  it("the popup-close page navigates home when there is no opener", async () => {
    const html = await popupClosePage(true).text();
    expect(html).toContain("if(window.opener)");
    expect(html).toContain('window.location.replace("/?login=success")');
  });
});

describe("/api/watchlist", () => {
  afterEach(() => vi.doUnmock("next/headers"));

  const call = async (body: unknown, token?: string) => {
    vi.resetModules();
    vi.doMock("next/headers", () => ({
      cookies: async () => ({
        get: (name: string) => (name === "mal_access_token" && token ? { value: token } : undefined),
      }),
    }));
    const { POST } = await import("@/app/api/watchlist/route");
    return POST(
      new NextRequest("http://localhost/api/watchlist", {
        method: "POST",
        body: typeof body === "string" ? body : JSON.stringify(body),
      })
    );
  };

  it("requires authentication", async () => {
    expect((await call({ malId: 1 })).status).toBe(401);
  });

  it.each([{ malId: 1.5 }, { malId: -3 }, { malId: "1" }, {}, "{bad json"])(
    "rejects invalid body %j",
    async (body) => {
      expect((await call(body, "token")).status).toBe(400);
    }
  );
});

describe("security headers", () => {
  it("sends CSP with frame-ancestors none and nosniff on every route", async () => {
    const { default: config } = await import("@/next.config");
    const rules = await config.headers!();
    const all = rules.find((r) => r.source === "/:path*")!;
    const get = (k: string) => all.headers.find((h) => h.key === k)?.value ?? "";
    expect(get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    expect(get("Content-Security-Policy")).toContain("object-src 'none'");
    expect(get("X-Content-Type-Options")).toBe("nosniff");
    expect(config.poweredByHeader).toBe(false);
  });
});
