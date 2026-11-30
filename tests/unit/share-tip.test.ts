import { describe, expect, it } from "vitest";
import { isIOS } from "@/app/components/ShareFromTikTokTip";

describe("iOS detection for the share tip", () => {
  it("detects iPhone and iPadOS (which reports a Mac with touch)", () => {
    expect(isIOS("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", 5)).toBe(true);
    expect(isIOS("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari", 5)).toBe(true);
  });

  it("does not show on Android or desktop Macs", () => {
    expect(isIOS("Mozilla/5.0 (Linux; Android 15; Pixel 9)", 5)).toBe(false);
    expect(isIOS("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari", 0)).toBe(false);
  });
});
