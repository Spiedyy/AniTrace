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

  it("returns null when TikWM says no (private video, rate limit)", async () => {
    const fetchImpl = vi.fn(async () => Response.json({ code: -1, msg: "Url parsing is failed!" }));
    expect(await prefetchTikTokPost("https://www.tiktok.com/@u/video/1", fetchImpl as never)).toBeNull();
  });

  it("returns null on network errors instead of breaking the search", async () => {
    const fetchImpl = vi.fn(async () => { throw new TypeError("Failed to fetch"); });
    expect(await prefetchTikTokPost("https://www.tiktok.com/@u/video/1", fetchImpl as never)).toBeNull();
  });
});
