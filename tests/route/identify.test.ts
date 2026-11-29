/**
 * /api/identify flow tests with every upstream service mocked.
 * Each test uses a unique TikTok URL and client IP so the in-memory cache and
 * rate limiter (module singletons) don't leak between tests.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/tikwm", () => ({ fetchTikTokVideo: vi.fn() }));
vi.mock("@/lib/tracemoe", () => ({ searchByBuffer: vi.fn() }));
vi.mock("@/lib/anilist", () => ({
  getMediaByAnilistId: vi.fn(async () => null),
  searchMediaByTitle: vi.fn(async () => null),
}));
vi.mock("@/lib/jikan", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/jikan")>()),
  getAnimeById: vi.fn(async () => null),
  searchAnimeByTitle: vi.fn(async () => null),
}));
vi.mock("@/lib/frame-extractor", () => ({
  extractFrames: vi.fn(async () => []),
  framesForAiIdentification: vi.fn((frames: { base64: string }[]) => frames.map((f) => f.base64)),
}));
vi.mock("@/lib/ai-identify", () => ({
  identifyAnimeFromImages: vi.fn(async () => null),
  readAnimeNamesFromSlide: vi.fn(async () => []),
}));
vi.mock("@/lib/tiktok-comments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tiktok-comments")>()),
  fetchComments: vi.fn(async () => []),
  collectReplyCandidates: vi.fn(async () => []),
}));

import { POST } from "@/app/api/identify/route";
import { fetchTikTokVideo } from "@/lib/tikwm";
import { searchByBuffer } from "@/lib/tracemoe";
import { searchAnimeByTitle, getAnimeById } from "@/lib/jikan";
import { getMediaByAnilistId } from "@/lib/anilist";
import { extractFrames } from "@/lib/frame-extractor";
import { identifyAnimeFromImages, readAnimeNamesFromSlide } from "@/lib/ai-identify";
import { fetchComments } from "@/lib/tiktok-comments";

// A byte string that passes isValidSearchImage (JPEG magic, ≥400 bytes).
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(1200, 1)]);
const FRAME = {
  base64: `data:image/jpeg;base64,${JPEG.toString("base64")}`,
  variant: "full" as const,
  timestampSec: 5,
};

const AKAME = {
  mal_id: 22199,
  title: "Akame ga Kill!",
  title_english: "Akame ga Kill!",
  title_synonyms: [],
  rating: "R - 17+ (violence & profanity)",
  url: "https://myanimelist.net/anime/22199",
  images: { jpg: { image_url: "https://cdn.myanimelist.net/a.jpg" } },
  genres: [{ name: "Action" }],
  studios: [{ name: "White Fox" }],
};

let n = 0;
function nextIds() {
  n++;
  return { url: `https://www.tiktok.com/@u/video/${1000 + n}`, ip: `203.0.113.${n}` };
}

function identify(body: unknown, ip: string) {
  return POST(
    new NextRequest("http://localhost/api/identify", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify(body),
    })
  );
}

function video(overrides: Record<string, unknown> = {}) {
  return {
    videoUrl: "https://v16m.tiktokcdn.com/v.mp4",
    hdVideoUrl: null,
    wmVideoUrl: null,
    tikwmProxyUrl: "https://www.tikwm.com/video/media/play/1.mp4",
    coverUrl: "https://p16.tiktokcdn.com/cover.jpg",
    originCoverUrl: null,
    images: null,
    duration: 20,
    title: "#fyp #anime",
    ...overrides,
  };
}

beforeEach(() => {
  vi.mocked(fetchTikTokVideo).mockReset();
  vi.mocked(searchByBuffer).mockReset().mockResolvedValue({ frameCount: 0, error: "", result: [] });
  vi.mocked(searchAnimeByTitle).mockReset().mockResolvedValue(null);
  vi.mocked(getAnimeById).mockReset().mockResolvedValue(null);
  vi.mocked(getMediaByAnilistId).mockReset().mockResolvedValue(null);
  vi.mocked(extractFrames).mockReset().mockResolvedValue([]);
  vi.mocked(identifyAnimeFromImages).mockReset().mockResolvedValue(null);
  vi.mocked(readAnimeNamesFromSlide).mockReset().mockResolvedValue([]);
  vi.mocked(fetchComments).mockReset().mockResolvedValue([]);
  // Cover / slide image downloads
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JPEG, { status: 200, headers: { "content-type": "image/jpeg" } }))
  );
});

describe("regression: no early 'No anime found' when trace.moe is empty", () => {
  it("still runs the AI fallback when trace.moe quota is depleted", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video());
    vi.mocked(extractFrames).mockResolvedValue([FRAME]);
    vi.mocked(searchByBuffer).mockRejectedValue(new Error("trace.moe request failed: 402 — quota"));
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 404 })));
    vi.mocked(identifyAnimeFromImages).mockResolvedValue({
      title: "Akame ga Kill!",
      alternativeTitles: [],
      confidence: "high",
      reasoning: "",
    });
    vi.mocked(searchAnimeByTitle).mockResolvedValue(AKAME);

    const res = await identify({ url }, ip);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.results.map((r: { malId: number }) => r.malId)).toEqual([22199]);
    expect(identifyAnimeFromImages).toHaveBeenCalled();
  });

  it("keeps slideshow matches read from slide text when trace.moe finds nothing", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(
      video({ images: ["https://p16.tiktokcdn.com/slide1.jpg"], duration: 0 })
    );
    vi.mocked(readAnimeNamesFromSlide).mockResolvedValue(["Akame ga Kill"]);
    vi.mocked(searchAnimeByTitle).mockResolvedValue(AKAME);

    const data = await (await identify({ url }, ip)).json();

    expect(data.success).toBe(true);
    expect(data.results.map((r: { malId: number }) => r.malId)).toEqual([22199]);
  });

  it("returns a friendly empty result when every method fails", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video());
    const data = await (await identify({ url }, ip)).json();
    expect(data).toMatchObject({ success: true, results: [] });
    expect(data.error).toMatch(/Couldn't confidently identify/);
  });
});

describe("visual identification", () => {
  it("maps a confident trace.moe hit through AniList → Jikan", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video());
    vi.mocked(extractFrames).mockResolvedValue([FRAME]);
    vi.mocked(searchByBuffer).mockResolvedValue({
      frameCount: 1,
      error: "",
      result: [{ anilist: 20613, filename: "akame.mkv", episode: 3, from: 1, to: 2, similarity: 0.93, video: "", image: "" }],
    });
    vi.mocked(getMediaByAnilistId).mockResolvedValue({
      idMal: 22199,
      title: { romaji: "Akame ga Kill!", english: "Akame ga Kill!", native: "アカメが斬る!" },
    });
    vi.mocked(getAnimeById).mockResolvedValue(AKAME);

    const data = await (await identify({ url }, ip)).json();
    expect(data.results[0]).toMatchObject({ malId: 22199, similarity: 0.93, matchedEpisode: 3 });
  });

  it("keeps a trace.moe hit via AniList when Jikan is down", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video());
    vi.mocked(extractFrames).mockResolvedValue([FRAME]);
    vi.mocked(searchByBuffer).mockResolvedValue({
      frameCount: 1,
      error: "",
      result: [{ anilist: 20613, filename: "akame.mkv", episode: 3, from: 1, to: 2, similarity: 0.93, video: "", image: "" }],
    });
    vi.mocked(getMediaByAnilistId).mockResolvedValue({
      idMal: 22199,
      title: { romaji: "Akame ga Kill!", english: "Akame ga Kill!", native: "アカメが斬る!" },
    });
    // getAnimeById / searchAnimeByTitle return null (Jikan unreachable)

    const data = await (await identify({ url }, ip)).json();
    expect(data.results[0]).toMatchObject({
      malId: 22199,
      title: "Akame ga Kill!",
      similarity: 0.93,
      matchedEpisode: 3,
      malUrl: "https://myanimelist.net/anime/22199",
    });
  });

  it("respects 'Not this anime' exclusions", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video({ title: "Akame ga Kill best fight" }));
    vi.mocked(searchAnimeByTitle).mockResolvedValue(AKAME);
    const data = await (await identify({ url, excludeMalIds: [22199] }, ip)).json();
    expect(data.results.find((r: { malId: number }) => r.malId === 22199)).toBeUndefined();
  });
});

describe("abuse and cost protection", () => {
  it("returns 429 with Retry-After after 20 searches per IP per hour", async () => {
    vi.mocked(fetchTikTokVideo).mockRejectedValue(new Error("private"));
    const ip = "198.51.100.77";
    for (let i = 0; i < 20; i++) {
      const res = await identify({ url: `https://www.tiktok.com/@u/video/rl${i}` }, ip);
      expect(res.status).toBe(422);
    }
    const blocked = await identify({ url: "https://www.tiktok.com/@u/video/rl-final" }, ip);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
  });

  it("serves repeat shares from cache without calling upstream again", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video({ title: "Akame ga Kill best fight" }));
    vi.mocked(searchAnimeByTitle).mockResolvedValue(AKAME);

    const first = await (await identify({ url }, ip)).json();
    const second = await (await identify({ url: `${url}?is_from_webapp=1` }, "192.0.2.200")).json();

    expect(first.results[0].malId).toBe(22199);
    expect(second).toEqual(first);
    expect(fetchTikTokVideo).toHaveBeenCalledTimes(1);
  });

  it("does not cache failures", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockRejectedValueOnce(new Error("down"));
    expect((await identify({ url }, ip)).status).toBe(422);
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video());
    await identify({ url }, ip);
    expect(fetchTikTokVideo).toHaveBeenCalledTimes(2);
  });

  it("never leaks debug images outside development", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video());
    vi.mocked(extractFrames).mockResolvedValue([FRAME]);
    const data = await (await identify({ url }, ip)).json();
    expect(data.debugImages).toBeUndefined();
  });

  it("refuses to fetch slide URLs pointing at internal hosts", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(
      video({ images: ["http://169.254.169.254/latest/meta-data/"], duration: 0 })
    );
    const fetchMock = vi.fn(async () => new Response(JPEG));
    vi.stubGlobal("fetch", fetchMock);
    await identify({ url }, ip);
    expect(fetchMock).not.toHaveBeenCalledWith(
      "http://169.254.169.254/latest/meta-data/",
      expect.anything()
    );
  });
});
