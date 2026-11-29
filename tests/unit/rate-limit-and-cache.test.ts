import { describe, expect, it } from "vitest";
import { DailyBudget, Semaphore, SlidingWindowLimiter, getClientIp } from "@/lib/rate-limit";
import { TtlCache, identifyCacheKey } from "@/lib/result-cache";

describe("SlidingWindowLimiter", () => {
  it("allows up to the limit, then blocks with Retry-After", () => {
    let now = 0;
    const l = new SlidingWindowLimiter(2, 60_000, () => now);
    expect(l.check("a").ok).toBe(true);
    expect(l.check("a").ok).toBe(true);
    const blocked = l.check("a");
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfter).toBe(60);
    expect(l.check("b").ok).toBe(true); // other keys unaffected
    now = 60_001;
    expect(l.check("a").ok).toBe(true); // window slid
  });

  it("refund gives a slot back", () => {
    const l = new SlidingWindowLimiter(1, 60_000);
    l.check("a");
    l.refund("a");
    expect(l.check("a").ok).toBe(true);
  });
});

describe("Semaphore", () => {
  it("caps concurrency and hands slots to waiters", async () => {
    const s = new Semaphore(1, 1);
    const r1 = await s.acquire(100);
    expect(r1).not.toBeNull();
    const pending = s.acquire(1_000);
    expect(await s.acquire(10)).toBeNull(); // queue full
    r1!();
    const r2 = await pending;
    expect(r2).not.toBeNull();
    expect(s.inUse).toBe(1);
    r2!();
    r2!(); // double release is a no-op
    expect(s.inUse).toBe(0);
  });

  it("times out waiting", async () => {
    const s = new Semaphore(1, 5);
    await s.acquire(10);
    expect(await s.acquire(20)).toBeNull();
  });
});

describe("DailyBudget", () => {
  it("resets at the UTC day boundary", () => {
    let now = Date.UTC(2026, 0, 1, 23, 59);
    const b = new DailyBudget(1, () => now);
    expect(b.tryConsume()).toBe(true);
    expect(b.tryConsume()).toBe(false);
    now = Date.UTC(2026, 0, 2, 0, 1);
    expect(b.tryConsume()).toBe(true);
  });
});

describe("getClientIp", () => {
  it("prefers proxy-set headers over spoofable X-Forwarded-For", () => {
    expect(getClientIp(new Headers({ "cf-connecting-ip": "1.1.1.1", "x-forwarded-for": "6.6.6.6" }))).toBe("1.1.1.1");
    expect(getClientIp(new Headers({ "x-forwarded-for": "2.2.2.2, 10.0.0.1" }))).toBe("2.2.2.2");
    expect(getClientIp(new Headers())).toBe("unknown");
  });
});

describe("TtlCache / identifyCacheKey", () => {
  it("expires entries and evicts least-recently-used", () => {
    let now = 0;
    const c = new TtlCache<number>(2, 1_000, () => now);
    c.set("a", 1);
    c.set("b", 2);
    c.get("a"); // a is now most recent
    c.set("c", 3); // evicts b
    expect(c.get("b")).toBeUndefined();
    expect(c.get("a")).toBe(1);
    now = 1_001;
    expect(c.get("a")).toBeUndefined();
  });

  it("normalizes query strings and order of exclusions", () => {
    expect(identifyCacheKey("https://www.tiktok.com/@u/video/1?is_from_webapp=1", [3, 1])).toBe(
      identifyCacheKey("https://WWW.tiktok.com/@u/video/1/", [1, 3, 3])
    );
    expect(identifyCacheKey("https://www.tiktok.com/@u/video/1", [])).not.toBe(
      identifyCacheKey("https://www.tiktok.com/@u/video/1", [5])
    );
  });
});
