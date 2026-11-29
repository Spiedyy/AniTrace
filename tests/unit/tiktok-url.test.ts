import { describe, expect, it } from "vitest";
import {
  TIKTOK_URL_REGEX,
  extractTikTokUrl,
  isValidTikTokUrl,
  parseSharedTikTokUrl,
} from "@/lib/tiktok-url";

describe("TikTok URL validation", () => {
  it.each([
    "https://www.tiktok.com/@user/video/7300000000000000000",
    "https://tiktok.com/@user/video/7300000000000000000",
    "https://m.tiktok.com/v/7300000000000000000.html",
    "https://vm.tiktok.com/ZMabc123/",
    // App share links in many regions — rejected before the fix.
    "https://vt.tiktok.com/ZSabc123/",
    "https://www.tiktok.com/t/ZTabc123/",
    "https://www.tiktok.com/@user/photo/7300000000000000000",
  ])("accepts %s", (url) => {
    expect(TIKTOK_URL_REGEX.test(url)).toBe(true);
    expect(isValidTikTokUrl(url)).toBe(true);
  });

  it.each([
    "https://eviltiktok.com/@user/video/1",
    "https://tiktok.com.evil.com/@user/video/1",
    "https://tiktok.com@evil.com/video/1",
    "https://www.tiktok.com/",
    "ftp://www.tiktok.com/@user/video/1",
    "javascript:alert(1)//tiktok.com/x",
    "https://www.youtube.com/watch?v=abc",
    "",
  ])("rejects %s", (url) => {
    expect(isValidTikTokUrl(url)).toBe(false);
  });

  it("rejects non-strings and absurdly long URLs", () => {
    expect(isValidTikTokUrl(123)).toBe(false);
    expect(isValidTikTokUrl(null)).toBe(false);
    expect(isValidTikTokUrl(`https://www.tiktok.com/${"a".repeat(5000)}`)).toBe(false);
  });
});

describe("extracting a link from shared text", () => {
  it("pulls the URL out of TikTok's share caption", () => {
    const shared =
      "Check out this video! https://vt.tiktok.com/ZSabc123/ #anime";
    expect(extractTikTokUrl(shared)).toBe("https://vt.tiktok.com/ZSabc123/");
  });

  it("strips trailing punctuation", () => {
    expect(extractTikTokUrl("see https://vm.tiktok.com/ZMabc123).")).toBe(
      "https://vm.tiktok.com/ZMabc123"
    );
  });

  it("checks url, then text, then title share params", () => {
    const params = new URLSearchParams({
      title: "nope",
      text: "watch this https://vt.tiktok.com/ZSxyz/",
    });
    expect(parseSharedTikTokUrl(params)).toBe("https://vt.tiktok.com/ZSxyz/");
    expect(parseSharedTikTokUrl(new URLSearchParams({ url: "https://example.com" }))).toBeNull();
  });
});
