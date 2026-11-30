import { describe, expect, it } from "vitest";
import { isAllowedMediaUrl, parseIdentifyRequest, parsePrefetched } from "@/lib/identify-request";

const ok = "https://p16-sign-va.tiktokcdn.com/obj/cover.jpg";

describe("browser-prefetched post validation", () => {
  it("accepts TikTok/TikWM media hosts only", () => {
    expect(isAllowedMediaUrl(ok)).toBe(true);
    expect(isAllowedMediaUrl("https://www.tikwm.com/video/media/play/1.mp4")).toBe(true);
    expect(isAllowedMediaUrl("https://evil.example/cover.jpg")).toBe(false);
    expect(isAllowedMediaUrl("https://tiktokcdn.com.evil.example/x.jpg")).toBe(false);
    expect(isAllowedMediaUrl("http://169.254.169.254/latest/meta-data/")).toBe(false);
    expect(isAllowedMediaUrl("file:///etc/passwd")).toBe(false);
  });

  it("drops forged media URLs instead of fetching them", () => {
    const p = parsePrefetched({
      title: "x #akamegakill",
      cover: "https://evil.example/c.jpg",
      origin_cover: ok,
      play: "http://127.0.0.1:6379/",
      images: [ok, "https://evil.example/s.jpg"],
      comments: [],
    });
    expect(p).toMatchObject({ cover: null, origin_cover: ok, play: null, images: [ok] });
  });

  it("caps sizes and ignores junk", () => {
    const p = parsePrefetched({
      title: "t".repeat(10_000),
      id: "123; drop table",
      duration: 1e9,
      comments: [
        ...Array.from({ length: 100 }, () => ({ text: "c".repeat(1_000), likes: 5 })),
        { text: 42 },
      ],
    })!;
    expect(p.title).toHaveLength(4_000);
    expect(p.id).toBeUndefined();
    expect(p.duration).toBeUndefined();
    expect(p.comments).toHaveLength(60);
    expect(p.comments[0].text).toHaveLength(300);
  });

  it("returns undefined without a caption, or for non-objects", () => {
    expect(parsePrefetched({ cover: ok })).toBeUndefined();
    expect(parsePrefetched("nope")).toBeUndefined();
  });

  it("rejects oversized request bodies with 413", async () => {
    const big = JSON.stringify({ url: "https://www.tiktok.com/@u/video/1", pad: "x".repeat(250_000) });
    const res = await parseIdentifyRequest(
      new Request("http://localhost/api/identify", { method: "POST", body: big, headers: { "content-type": "application/json" } })
    );
    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(413);
  });
});
