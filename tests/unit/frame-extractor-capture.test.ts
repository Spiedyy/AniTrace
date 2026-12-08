import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  FRAME_VARIANTS,
  buildCaptureArgs,
  captureVariantsAtTimestamp,
  orderVideoSources,
  planTimestamps,
  readFromLinkFirst,
} from "@/lib/frame-extractor";

const ffmpegBin: string = require("ffmpeg-static");

describe("buildCaptureArgs — one ffmpeg run per timestamp (Render: ~8 s per run)", () => {
  it("decodes once and writes every crop from a split filter", () => {
    const args = buildCaptureArgs("/tmp/in.mp4", 24.1, [
      { variant: "band", out: "/tmp/b.jpg" },
      { variant: "full", out: "/tmp/f.jpg" },
      { variant: "bandFlip", out: "/tmp/bf.jpg" },
    ], { isUrl: false, singleThread: false });

    expect(args.filter((a) => a === "-i")).toHaveLength(1);
    const graph = args[args.indexOf("-filter_complex") + 1];
    expect(graph).toContain("split=3");
    expect(graph).toContain(FRAME_VARIANTS.band);
    expect(graph).toContain(FRAME_VARIANTS.full);
    expect(graph).toContain(FRAME_VARIANTS.bandFlip);
    expect(args.filter((a) => a === "-map")).toHaveLength(3);
    expect(args).toEqual(expect.arrayContaining(["/tmp/b.jpg", "/tmp/f.jpg", "/tmp/bf.jpg"]));
    expect(args.slice(args.indexOf("-ss"), args.indexOf("-ss") + 2)).toEqual(["-ss", "24.100"]);
    expect(args).not.toContain("-threads");
  });

  it("uses one decoder thread on constrained hosts (a fraction of a CPU)", () => {
    const args = buildCaptureArgs("/tmp/in.mp4", 1, [{ variant: "full", out: "/tmp/f.jpg" }], {
      isUrl: false,
      singleThread: true,
    });
    expect(args.slice(args.indexOf("-threads"), args.indexOf("-threads") + 2)).toEqual(["-threads", "1"]);
    expect(args.indexOf("-threads")).toBeLessThan(args.indexOf("-i")); // decoder option
  });

  it("sends browser-like headers for direct URL extraction", () => {
    const args = buildCaptureArgs("https://v16m.tiktokcdn.com/v.mp4", 1, [{ variant: "full", out: "/tmp/f.jpg" }], {
      isUrl: true,
      singleThread: false,
    });
    expect(args).toContain("-user_agent");
    expect(args.indexOf("-user_agent")).toBeLessThan(args.indexOf("-i"));
  });
});

describe("captureVariantsAtTimestamp with the real ffmpeg", () => {
  let dir: string;
  let video: string;

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "anitrace-capture-test-"));
    video = path.join(dir, "in.mp4");
    // 4 s of a moving 9:16 test pattern, like a TikTok.
    const r = spawnSync(ffmpegBin, [
      "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "testsrc2=size=576x1024:rate=25:duration=4",
      "-pix_fmt", "yuv420p", video, "-y",
    ]);
    expect(r.status).toBe(0);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("returns a valid JPEG for every crop in one run", async () => {
    const frames = await captureVariantsAtTimestamp(video, 2, dir, "t", ["band", "full", "bandFlip"], false);
    expect(frames.map((f) => f.variant)).toEqual(["band", "full", "bandFlip"]);
    for (const f of frames) {
      expect(f.timestampSec).toBe(2);
      const bytes = Buffer.from(f.base64.split(",")[1], "base64");
      expect(bytes.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
      expect(bytes.length).toBeGreaterThan(2_000);
    }
  });

  it("falls back to one run per crop when a crop can't be made (band on a landscape video)", async () => {
    const landscape = path.join(dir, "wide.mp4");
    const r = spawnSync(ffmpegBin, [
      "-hide_banner", "-loglevel", "error",
      // Wider than 16:9: the band (iw·9/16 tall) doesn't fit, so that crop fails.
      "-f", "lavfi", "-i", "testsrc2=size=1280x576:rate=25:duration=3",
      "-pix_fmt", "yuv420p", landscape, "-y",
    ]);
    expect(r.status).toBe(0);
    const frames = await captureVariantsAtTimestamp(landscape, 1, dir, "wide", ["band", "full", "bandFlip"], false);
    expect(frames.map((f) => f.variant)).toEqual(["full"]);
  });

  it("skips crops that cannot be made instead of failing the timestamp", async () => {
    const frames = await captureVariantsAtTimestamp(video, 99, dir, "late", ["band", "full"], false);
    expect(frames).toEqual([]); // past the end: nothing, no throw
  });
});

describe("planTimestamps", () => {
  it("lists moments latest first — the order the search wants band crops in", () => {
    const ts = planTimestamps(60, []);
    expect(ts.length).toBeGreaterThan(1);
    expect([...ts].sort((a, b) => b - a)).toEqual(ts);
  });
});

describe("readFromLinkFirst", () => {
  it("reads long videos straight from the link on constrained hosts (a 4-min file didn't download in 12 s)", () => {
    expect(readFromLinkFirst(234, true)).toBe(true);
    expect(readFromLinkFirst(60, true)).toBe(false);
    expect(readFromLinkFirst(234, false)).toBe(false);
  });
});

describe("orderVideoSources", () => {
  const video = {
    hdVideoUrl: "https://v19.tiktokcdn-us.com/hd",
    tikwmProxyUrl: "https://www.tikwm.com/video/media/play/1.mp4",
    videoUrl: "https://v16m.tiktokcdn-us.com/sd",
    wmVideoUrl: "https://v16m.tiktokcdn-us.com/sd", // often the same as play
  };

  it("tries the SD (H.264) file first on constrained hosts — HD is 1080p HEVC, ~5x the decode CPU", () => {
    expect(orderVideoSources(video, true)).toEqual([
      "https://v16m.tiktokcdn-us.com/sd",
      "https://v19.tiktokcdn-us.com/hd",
      "https://www.tikwm.com/video/media/play/1.mp4",
    ]);
  });

  it("keeps HD first elsewhere", () => {
    expect(orderVideoSources(video, false)).toEqual([
      "https://v19.tiktokcdn-us.com/hd",
      "https://www.tikwm.com/video/media/play/1.mp4",
      "https://v16m.tiktokcdn-us.com/sd",
    ]);
  });

  it("drops missing URLs", () => {
    expect(orderVideoSources({ hdVideoUrl: null, tikwmProxyUrl: "", videoUrl: "https://a/sd", wmVideoUrl: null }, true))
      .toEqual(["https://a/sd"]);
  });
});
