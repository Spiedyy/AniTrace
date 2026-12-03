import { afterEach, describe, expect, it, vi } from "vitest";
import { prefetchTikTokPost } from "@/lib/tikwm-browser";

describe("prefetchTikTokPost (runs in the user's browser)", () => {
  afterEach(() => vi.useRealTimers());

  it("returns the post and its comments", async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn(async (u: string) =>
      Response.json(
        u.endsWith("/api/")
          ? { code: 0, data: { id: "1", title: "#ousamagame", cover: "https://p16.tiktokcdn.com/c.jpg", duration: 45 } }
          : { code: 0, data: { comments: [{ cid: "9", text: "name: King's Game", digg_count: 12, reply_comment_total: 1 }] } }
      )
    );
    const p = prefetchTikTokPost("https://www.tiktok.com/@u/video/1", fetchImpl as never);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await p).toMatchObject({
      id: "1",
      title: "#ousamagame",
      comments: [{ id: "9", text: "name: King's Game", likes: 12, replyCount: 1 }],
    });
  });

  it("asks for comments 1.1 s after the post request STARTS, not after it ends", async () => {
    // TikWM's limit is 1 request/s; the post itself takes 3–5 s. Waiting for it
    // first cost ~2.3 s per search (live timing 2026-12-03).
    vi.useFakeTimers();
    const started: Record<string, number> = {};
    const fetchImpl = vi.fn((u: string) => {
      started[u.endsWith("/api/") ? "post" : "comments"] = Date.now();
      const delay = u.endsWith("/api/") ? 4_000 : 1_000;
      return new Promise<Response>((resolve) =>
        setTimeout(() => resolve(Response.json(
          u.endsWith("/api/") ? { code: 0, data: { id: "1", title: "x" } } : { code: 0, data: { comments: [] } }
        )), delay)
      );
    });
    const t0 = Date.now();
    const p = prefetchTikTokPost("https://www.tiktok.com/@u/video/1", fetchImpl as never);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(started.comments - t0).toBe(1_100);
    expect(await p).toMatchObject({ id: "1", comments: [] });
    expect(Date.now() - t0).toBe(4_000); // both done when the slower post is done
  });

  it("returns null when TikWM says no (private video, rate limit)", async () => {
    const fetchImpl = vi.fn(async () => Response.json({ code: -1, msg: "Url parsing is failed!" }));
    expect(await prefetchTikTokPost("https://www.tiktok.com/@u/video/1", fetchImpl as never)).toBeNull();
  });

  it("returns null on network errors instead of breaking the search", async () => {
    const fetchImpl = vi.fn(async () => { throw new TypeError("Failed to fetch"); });
    expect(await prefetchTikTokPost("https://www.tiktok.com/@u/video/1", fetchImpl as never)).toBeNull();
  });
});
