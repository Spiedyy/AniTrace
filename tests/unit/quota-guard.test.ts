import { describe, expect, it } from "vitest";
// @ts-expect-error — plain .mjs script helper, no type declarations
import { checkBudget, estimateSearches } from "../../scripts/quota-guard.mjs";

describe("eval trace.moe quota guard", () => {
  const fixtures = [
    { url: "https://www.tiktok.com/@a/video/1", tags: ["edited"] },
    { url: "https://www.tiktok.com/@a/video/2", tags: [] },
    { url: "https://www.tiktok.com/@a/photo/3", tags: ["slideshow"] },
  ];

  it("estimates worst-case searches, counting slideshows per slide", () => {
    expect(estimateSearches(fixtures)).toBe(12 + 12 + 12);
    expect(estimateSearches(fixtures, { perVideo: 36, perSlideshow: 10 })).toBe(82);
  });

  it("refuses a run that could dip into the live app's reserve", () => {
    const r = checkBudget({ quota: 1000, quotaUsed: 680 }, 49, 300);
    expect(r).toMatchObject({ ok: false, remaining: 320, after: 271 });
    expect(r.message).toMatch(/Refusing/);
  });

  it("allows a run that leaves the reserve intact", () => {
    expect(checkBudget({ quota: 1000, quotaUsed: 100 }, 200, 300)).toMatchObject({ ok: true, after: 700 });
  });

  it("refuses when the quota is already gone (what happened on 2026-11-30)", () => {
    expect(checkBudget({ quota: 1000, quotaUsed: 1000 }, 12, 300).ok).toBe(false);
  });
});
