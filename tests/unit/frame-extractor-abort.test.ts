import { afterEach, describe, expect, it, vi } from "vitest";
import { extractFrames } from "@/lib/frame-extractor";

describe("extractFrames abort", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("does no download or ffmpeg work when the request is already aborted", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const frames = await extractFrames(
      "https://v16m.tiktokcdn.com/video.mp4",
      30,
      ["https://www.tikwm.com/video/media/play/1.mp4"],
      undefined,
      AbortSignal.abort()
    );
    expect(frames).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
