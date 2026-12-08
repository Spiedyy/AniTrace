/**
 * /api/identify flow tests with every upstream service mocked.
 * Each test uses a unique TikTok URL and client IP so the in-memory cache and
 * rate limiter (module singletons) don't leak between tests.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setTitleIndexForTests } from "@/lib/title-index";
import { NextRequest } from "next/server";

vi.mock("@/lib/tikwm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/tikwm")>()),
  fetchTikTokVideo: vi.fn(),
}));
vi.mock("@/lib/tracemoe", () => ({ searchByBuffer: vi.fn() }));
/**
 * AniList mock: `ani.title` answers title lookups (perPage 1), `ani.page` answers
 * hashtag page searches, `ani.byId` answers trace.moe id lookups.
 */
const ani = vi.hoisted(() => ({
  title: null as unknown,
  page: [] as unknown[],
  byId: null as unknown,
}));
vi.mock("@/lib/anilist", () => ({
  searchMediaBatch: vi.fn(async (terms: { search: string; perPage: number }[]) =>
    terms.map((t) => (t.perPage === 1 ? (ani.title ? [ani.title] : []) : ani.page))
  ),
  getMediaByIds: vi.fn(async (ids: number[]) => {
    const m = ani.byId as { id: number } | null;
    return new Map(m && ids.includes(m.id) ? [[m.id, m]] : []);
  }),
}));
vi.mock("@/lib/frame-extractor", async (importOriginal) => ({
  orderVideoSources: (await importOriginal<typeof import("@/lib/frame-extractor")>()).orderVideoSources,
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
import { extractFrames } from "@/lib/frame-extractor";
import { identifyAnimeFromImages, readAnimeNamesFromSlide } from "@/lib/ai-identify";
import { fetchComments } from "@/lib/tiktok-comments";
import type { TraceMoeResult } from "@/types";

// A byte string that passes isValidSearchImage (JPEG magic, ≥400 bytes).
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(1200, 1)]);
// Video frames must be detailed enough not to count as near-blank (≥12 KB).
const FRAME_JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20_000, 1)]);
const frame = (timestampSec: number, variant: "full" | "band" | "bandFlip" | "bottomRight" = "full", bytes = FRAME_JPEG) => ({
  base64: `data:image/jpeg;base64,${bytes.toString("base64")}`,
  variant,
  timestampSec,
});
const FRAME = frame(5);

const AKAME_MEDIA = {
  id: 20613,
  idMal: 22199,
  title: { romaji: "Akame ga Kill!", english: "Akame ga Kill!", native: "アカメが斬る!" },
  synonyms: [],
  isAdult: false,
  coverImage: { large: "https://s4.anilist.co/akame.jpg" },
  description: "Night Raid.",
  genres: ["Action"],
  studios: { nodes: [{ name: "White Fox" }] },
};
const DEMON_SLAYER_MEDIA = {
  id: 101922,
  idMal: 38000,
  title: { romaji: "Kimetsu no Yaiba", english: "Demon Slayer: Kimetsu no Yaiba", native: "鬼滅の刃" },
  synonyms: [],
  isAdult: false,
};
const ROMANCE_MEDIA = {
  id: 139276,
  idMal: 49830,
  title: { romaji: "Taishou Roman", english: "Romance", native: "大正浪漫" },
  synonyms: [],
  isAdult: false,
};

const hit = (anilist: number, similarity: number, episode: number | null = 3): TraceMoeResult => ({
  anilist, filename: "x.mkv", episode, from: 1, to: 2, similarity, video: "", image: "",
});
const tm = (...result: TraceMoeResult[]) => ({ frameCount: 1, error: "", result });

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

/** Open (unrestricted) trace.moe searches made so far. */
const openSearchCount = () =>
  vi.mocked(searchByBuffer).mock.calls.filter((c) => !c[2]?.anilistId).length;

beforeEach(() => {
  // These tests cover the AniList path; title-index.test.ts and the "title index" route test cover the index.
  setTitleIndexForTests("unavailable");
  vi.mocked(fetchTikTokVideo).mockReset();
  vi.mocked(searchByBuffer).mockReset().mockResolvedValue({ frameCount: 0, error: "", result: [] });
  ani.title = null;
  ani.page = [];
  ani.byId = null;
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
    vi.mocked(identifyAnimeFromImages).mockResolvedValue({
      title: "Akame ga Kill!",
      alternativeTitles: [],
      confidence: "high",
      reasoning: "",
    });
    ani.title = AKAME_MEDIA;

    const res = await identify({ url }, ip);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(identifyAnimeFromImages).toHaveBeenCalled();
    // Could not be checked against the video (quota) → a suggestion, not a "% match".
    expect(data.results).toHaveLength(1);
    expect(data.results[0]).toMatchObject({ malId: 22199, similarity: null, matchSource: "text", suggestedBy: "ai" });
  });

  it("keeps slideshow matches read from slide text when trace.moe finds nothing", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(
      video({ images: ["https://p16.tiktokcdn.com/slide1.jpg"], duration: 0 })
    );
    vi.mocked(readAnimeNamesFromSlide).mockResolvedValue(["Akame ga Kill"]);
    ani.title = AKAME_MEDIA;

    const data = await (await identify({ url }, ip)).json();

    expect(data.success).toBe(true);
    expect(data.results.map((r: { malId: number }) => r.malId)).toEqual([22199]);
    expect(data.results[0]).toMatchObject({ similarity: null, suggestedBy: "slide" });
  });

  it("returns a friendly empty result when every method fails", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video());
    const data = await (await identify({ url }, ip)).json();
    expect(data).toMatchObject({ success: true, results: [] });
    expect(data.error).toMatch(/Couldn't confidently identify/);
  });
});

describe("text proposes, video confirms", () => {
  it("confirms a hashtag with a trace.moe search restricted to that anime and shows the measured %", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video({ title: "best fight #akamegakill #anime" }));
    vi.mocked(extractFrames).mockResolvedValue([frame(5), frame(10)]);
    ani.page = [AKAME_MEDIA];
    vi.mocked(searchByBuffer).mockResolvedValue(tm(hit(20613, 0.912, 7)));

    const data = await (await identify({ url }, ip)).json();

    expect(data.results).toHaveLength(1);
    expect(data.results[0]).toMatchObject({
      malId: 22199,
      similarity: 0.912,
      matchSource: "verified",
      suggestedBy: "hashtag",
      matchedEpisode: 7,
      imageUrl: "https://s4.anilist.co/akame.jpg",
    });
    expect(searchByBuffer).toHaveBeenCalledTimes(1); // confirmed on the first frame → stop
    expect(vi.mocked(searchByBuffer).mock.calls[0][2]).toEqual({ anilistId: 20613 });
    expect(identifyAnimeFromImages).not.toHaveBeenCalled();
  });

  it("keeps a creator hashtag as a suggestion when edits keep the measured similarity low", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video({ title: "cure for depression #akamegakill" }));
    vi.mocked(extractFrames).mockResolvedValue([frame(5), frame(10)]);
    ani.page = [AKAME_MEDIA];
    // Correct anime, but a zoomed/filtered edit: 67% (King's Game measured this in the eval).
    vi.mocked(searchByBuffer).mockImplementation(async (_b, _m, opts) =>
      opts?.anilistId ? tm(hit(20613, 0.674)) : tm()
    );

    const data = await (await identify({ url }, ip)).json();
    expect(data.results[0]).toMatchObject({ malId: 22199, similarity: null, matchSource: "text", suggestedBy: "hashtag" });
  });

  it("shows only the first unconfirmed hashtag suggestion when something else exists", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video({ title: "x #akamegakillx #miyukix" }));
    vi.mocked(extractFrames).mockResolvedValue([frame(5)]);
    const MIYUKI = { ...ROMANCE_MEDIA, id: 1, idMal: 2, title: { romaji: "Miyukix", english: null, native: "" } };
    const AKAME_X = { ...AKAME_MEDIA, synonyms: ["Akame ga Kill X"] };
    // both tags resolve (raw search), neither can be checked against the video
    ani.page = [AKAME_X, MIYUKI];

    const data = await (await identify({ url }, ip)).json();
    expect(data.results.map((r: { malId: number }) => r.malId)).toEqual([22199]);
  });

  it("drops a comment suggestion the video contradicts (the 'romance' → Romance case)", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video());
    vi.mocked(extractFrames).mockResolvedValue([frame(5)]);
    vi.mocked(fetchComments).mockResolvedValue([{ id: "1", text: "name: Romance", likes: 7050, replyCount: 0 }]);
    ani.title = ROMANCE_MEDIA;
    // Restricted search: trace.moe knows the anime, but the frame looks nothing like it.
    vi.mocked(searchByBuffer).mockImplementation(async (_b, _m, opts) =>
      opts?.anilistId ? tm(hit(139276, 0.62)) : tm()
    );

    const data = await (await identify({ url }, ip)).json();
    expect(vi.mocked(searchByBuffer).mock.calls.some((c) => c[2]?.anilistId === 139276)).toBe(true);
    expect(data.results).toEqual([]);
  });

  it("ranks an unconfirmed hashtag above a single-frame visual hit, and never invents a %", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video({ title: "aura #akamegakill" }));
    vi.mocked(extractFrames).mockResolvedValue([frame(5), frame(10)]);
    ani.page = [AKAME_MEDIA];
    // Restricted search finds nothing (e.g. too new for trace.moe's index);
    // open search finds Demon Slayer on one frame only.
    vi.mocked(searchByBuffer).mockImplementation(async (_b, _m, opts) => {
      if (opts?.anilistId) return tm();
      return openSearchCount() === 1 ? tm(hit(101922, 0.9)) : tm();
    });
    ani.byId = DEMON_SLAYER_MEDIA;

    const data = await (await identify({ url }, ip)).json();
    expect(data.results.map((r: { malId: number }) => r.malId)).toEqual([22199, 38000]);
    expect(data.results[0]).toMatchObject({ similarity: null, matchSource: "text", suggestedBy: "hashtag" });
    expect(data.results[1]).toMatchObject({ similarity: 0.9, matchSource: "visual" });
    // A creator hashtag is waiting → no Claude call
    expect(identifyAnimeFromImages).not.toHaveBeenCalled();
  });

  it("respects 'Not this anime' exclusions", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video({ title: "Akame ga Kill best fight #akamegakill" }));
    ani.title = AKAME_MEDIA;
    ani.page = [AKAME_MEDIA];
    const data = await (await identify({ url, excludeMalIds: [22199] }, ip)).json();
    expect(data.results.find((r: { malId: number }) => r.malId === 22199)).toBeUndefined();
  });
});

describe("visual identification", () => {
  it("confirms an open trace.moe hit seen on two frames, via AniList only", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video());
    vi.mocked(extractFrames).mockResolvedValue([frame(5), frame(10)]);
    vi.mocked(searchByBuffer)
      .mockResolvedValueOnce(tm(hit(20613, 0.93)))
      .mockResolvedValueOnce(tm(hit(20613, 0.9)));
    ani.byId = AKAME_MEDIA;

    const data = await (await identify({ url }, ip)).json();
    expect(data.results[0]).toMatchObject({ malId: 22199, similarity: 0.93, matchedEpisode: 3, matchSource: "visual" });
    expect(identifyAnimeFromImages).not.toHaveBeenCalled(); // confirmed → no Claude call
  });

  it("keeps searches back to check Claude's guess, and drops the guess the video contradicts (eval #3)", async () => {
    // 2026-12-03 eval: the open search spent the whole cap, so "Jujutsu Kaisen"
    // (Claude, high confidence) was never checked and outranked the right anime,
    // seen on one frame at 88%.
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video({ duration: 60 }));
    vi.mocked(extractFrames).mockResolvedValue(Array.from({ length: 40 }, (_, i) => frame(i + 1)));
    vi.mocked(searchByBuffer).mockImplementation(async (_b, _m, opts) => {
      if (opts?.anilistId) return tm(hit(opts.anilistId, 0.31)); // Claude's pick doesn't look like the video
      return openSearchCount() === 1 ? tm(hit(101922, 0.882)) : tm();
    });
    ani.byId = DEMON_SLAYER_MEDIA;
    vi.mocked(identifyAnimeFromImages).mockResolvedValue({
      title: "Akame ga Kill!", alternativeTitles: [], confidence: "high", reasoning: "",
    });
    ani.title = AKAME_MEDIA;

    const data = await (await identify({ url }, ip)).json();
    expect(vi.mocked(searchByBuffer).mock.calls.some((c) => c[2]?.anilistId === 20613)).toBe(true);
    expect(data.results.map((r: { malId: number }) => r.malId)).toEqual([38000]);
    expect(data.results[0]).toMatchObject({ similarity: 0.882, matchSource: "visual" });
  });

  it("searches band crops while frames are still being made, and stops extraction on a strong match", async () => {
    // Render 2026-12-03: frames took 7.5 s, then the search answered in 0.6 s.
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video({ duration: 60 }));
    let stoppedEarly = false;
    vi.mocked(extractFrames).mockImplementation(async (_u, _d, _alt, _deadline, signal, onFrames) => {
      const made: ReturnType<typeof frame>[] = [];
      for (const ts of [50, 40, 30, 20, 10]) { // latest moment first, like the extractor
        if (signal?.aborted) { stoppedEarly = true; break; }
        const batch = [frame(ts, "band"), frame(ts, "full"), frame(ts, "bandFlip")];
        made.push(...batch);
        onFrames?.(batch);
        await new Promise((r) => setTimeout(r, 20)); // ffmpeg time per moment
      }
      return made;
    });
    vi.mocked(searchByBuffer).mockResolvedValue(tm(hit(20613, 0.93)));
    ani.byId = AKAME_MEDIA;

    const data = await (await identify({ url }, ip)).json();
    expect(data.results[0]).toMatchObject({ malId: 22199, similarity: 0.93, matchSource: "visual" });
    expect(stoppedEarly).toBe(true); // the last moments were never decoded
    expect(searchByBuffer).toHaveBeenCalledTimes(2); // band@50, band@40 → two moments agree
  });

  it("searches in the same order as before once all frames are in (band, then full, then bandFlip)", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video({ duration: 60 }));
    vi.mocked(extractFrames).mockImplementation(async (_u, _d, _alt, _deadline, _signal, onFrames) => {
      const made = [];
      for (const ts of [50, 40]) {
        const batch = [frame(ts, "band"), frame(ts, "full"), frame(ts, "bandFlip")];
        made.push(...batch);
        onFrames?.(batch);
      }
      return made;
    });
    const order: string[] = [];
    vi.mocked(searchByBuffer).mockImplementation(async (bytes) => {
      order.push(String(bytes.length)); // all crops are the same size here; count only
      return tm();
    });

    await identify({ url }, ip);
    // 6 crops, cap keeps 2 back for the AI check: all 6 searched, nothing twice.
    expect(order).toHaveLength(6);
  });

  it("shows an anime seen on only one frame only from 88% (owner's call, 2026-12-08)", async () => {
    // Eval: one-frame answers at 81–86% were all wrong (a live-action sketch,
    // two missed anime); the one right one scored 88.2–89.8%.
    const run = async (similarity: number) => {
      const { url, ip } = nextIds();
      vi.mocked(fetchTikTokVideo).mockResolvedValue(video());
      vi.mocked(extractFrames).mockResolvedValue([frame(5), frame(10)]);
      vi.mocked(searchByBuffer).mockReset().mockImplementation(async () =>
        openSearchCount() === 1 ? tm(hit(101922, similarity)) : tm()
      );
      ani.byId = DEMON_SLAYER_MEDIA;
      return (await (await identify({ url }, ip)).json()).results.map((r: { malId: number }) => r.malId);
    };
    expect(await run(0.859)).toEqual([]);
    expect(await run(0.89)).toEqual([38000]);
  });

  it("does not search near-blank frames (they match random anime at 95%+)", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video());
    const blank = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3_000, 0)]);
    vi.mocked(extractFrames).mockResolvedValue([frame(5, "full", blank)]);
    await identify({ url }, ip);
    expect(searchByBuffer).not.toHaveBeenCalled();
  });
});

describe("streamed progress (plan item 6)", () => {
  it("streams real stages then the result when the page asks for NDJSON", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video({ title: "best fight #akamegakill" }));
    vi.mocked(extractFrames).mockResolvedValue([frame(5), frame(10)]);
    ani.page = [AKAME_MEDIA];
    vi.mocked(searchByBuffer).mockResolvedValue(tm(hit(20613, 0.912, 7)));

    const res = await POST(
      new NextRequest("http://localhost/api/identify", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/x-ndjson", "x-forwarded-for": ip },
        body: JSON.stringify({ url }),
      })
    );
    expect(res.headers.get("content-type")).toContain("application/x-ndjson");
    const events = (await res.text()).trim().split("\n").map((l) => JSON.parse(l));

    expect(events.filter((e) => e.type === "stage").map((e) => e.stage)).toEqual([
      "start", "download", "frames", "verify", "done",
    ]);
    const result = events.at(-1);
    expect(result).toMatchObject({ type: "result", status: 200 });
    expect(result.data.results[0]).toMatchObject({ malId: 22199, similarity: 0.912 });
  });

  it("keeps plain JSON for callers that don't ask for the stream (eval, scripts)", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video());
    const res = await identify({ url }, ip);
    expect(res.headers.get("content-type")).toContain("application/json");
  });
});

describe("slideshows (plan item 5)", () => {
  const slides = (n: number) => Array.from({ length: n }, (_, i) => `https://p16.tiktokcdn.com/slide${i + 1}.jpg`);

  /** Each slide gets distinct bytes (its URL appended) so tests can tell which slide was read. */
  const stubSlides = () =>
    vi.stubGlobal("fetch", vi.fn(async (u: string) =>
      new Response(Buffer.concat([JPEG, Buffer.from(u)]), { status: 200, headers: { "content-type": "image/jpeg" } })
    ));
  const slideOf = (dataUrl: string) =>
    Buffer.from(dataUrl.split(",")[1], "base64").toString("latin1").match(/slide(\d+)\.jpg/)?.[1];

  it("reads at most 4 slides with Claude, skipping the cover when the budget is used up", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video({ images: slides(10), duration: 0 }));
    stubSlides();

    await identify({ url }, ip);

    expect(searchByBuffer).toHaveBeenCalledTimes(10); // every slide searched once
    const read = vi.mocked(readAnimeNamesFromSlide).mock.calls.map((c) => slideOf(c[0]));
    expect(read).toEqual(["2", "3", "4", "5"]);
  });

  it("skips Claude for slides trace.moe already matched", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video({ images: slides(3), duration: 0 }));
    vi.mocked(searchByBuffer).mockResolvedValue(tm(hit(20613, 0.93)));
    ani.byId = AKAME_MEDIA;

    const data = await (await identify({ url }, ip)).json();

    expect(readAnimeNamesFromSlide).not.toHaveBeenCalled();
    expect(data.results[0]).toMatchObject({ malId: 22199, similarity: 0.93, matchSource: "visual" });
  });

  it("hides one-slide visual hits when slide text already named the anime (eval @yuki.nl)", async () => {
    // 2026-12-03: 4 right titles from slide text, then 8 one-slide trace.moe hits
    // (72–88%, posters/key art matching random anime), all wrong.
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video({ images: slides(3), duration: 0 }));
    vi.mocked(searchByBuffer).mockImplementation(async () =>
      openSearchCount() === 2 ? tm(hit(101922, 0.86)) : tm()
    );
    vi.mocked(readAnimeNamesFromSlide).mockResolvedValue(["Akame ga Kill"]);
    ani.title = AKAME_MEDIA;
    ani.byId = DEMON_SLAYER_MEDIA;

    const data = await (await identify({ url }, ip)).json();
    expect(data.results.map((r: { malId: number }) => r.malId)).toEqual([22199]);
  });

  it("still shows a one-slide visual hit when nothing else was found", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video({ images: slides(3), duration: 0 }));
    vi.mocked(searchByBuffer).mockImplementation(async () =>
      openSearchCount() === 2 ? tm(hit(101922, 0.86)) : tm()
    );
    ani.byId = DEMON_SLAYER_MEDIA;

    const data = await (await identify({ url }, ip)).json();
    expect(data.results.map((r: { malId: number }) => r.malId)).toEqual([38000]);
    expect(data.results[0]).toMatchObject({ similarity: 0.86, matchSource: "visual" });
  });

  it("reads the cover slide last, when budget is left", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video({ images: slides(3), duration: 0 }));
    stubSlides();

    await identify({ url }, ip);

    const read = vi.mocked(readAnimeNamesFromSlide).mock.calls.map((c) => slideOf(c[0]));
    expect(read).toEqual(["2", "3", "1"]);
  });
});

describe("TikWM failures", () => {
  it("returns TikWM's reason with the 422, so a refused server can be told from a private video", async () => {
    const { url, ip } = nextIds();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(fetchTikTokVideo).mockRejectedValue(new Error("TikWM code -1: Free Api Limit: 1 request/second."));
    const res = await identify({ url }, ip);
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ success: false, reason: "TikWM code -1: Free Api Limit: 1 request/second." });
  });
});

describe("browser-fetched post (TikWM blocks the server)", () => {
  const prefetched = {
    id: "7679514681223957791",
    title: "cure for depression #akamegakill",
    cover: "https://p16-sign-va.tiktokcdn.com/obj/cover.jpg",
    origin_cover: null,
    play: null,
    duration: 45,
    comments: [{ id: "1", text: "name: Akame ga Kill", likes: 30, replyCount: 0 }],
  };

  it("uses the browser's data when the server's TikWM call is refused, and does not cache it", async () => {
    const { url, ip } = nextIds();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(fetchTikTokVideo).mockRejectedValue(new Error("TikWM HTTP 403"));
    ani.page = [AKAME_MEDIA];

    const first = await (await identify({ url, prefetched }, ip)).json();
    expect(first.results[0]).toMatchObject({ malId: 22199, suggestedBy: "hashtag" });

    await identify({ url, prefetched }, "192.0.2.201");
    expect(fetchTikTokVideo).toHaveBeenCalledTimes(2); // not served from cache
  });

  it("prefers the server's own TikWM data when it works", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video({ title: "no hashtags here" }));
    ani.page = [AKAME_MEDIA];
    const data = await (await identify({ url, prefetched }, ip)).json();
    expect(data.results).toEqual([]); // the browser's "#akamegakill" was not used
  });

  it("with only the cover image, no longer accepts a 54% match ('Re:ZERO' for a live-action sketch)", async () => {
    const { url, ip } = nextIds();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video());
    vi.mocked(extractFrames).mockResolvedValue([]);
    vi.mocked(searchByBuffer).mockResolvedValue(tm(hit(101922, 0.539), hit(101922, 0.52), hit(20613, 0.62)));
    ani.byId = DEMON_SLAYER_MEDIA;
    const weak = await (await identify({ url }, ip)).json();
    expect(weak.results).toEqual([]);

    const { url: url2, ip: ip2 } = nextIds();
    vi.mocked(searchByBuffer).mockResolvedValue(tm(hit(101922, 0.9)));
    const strong = await (await identify({ url: url2 }, ip2)).json();
    expect(strong.results.map((r: { malId: number }) => r.malId)).toEqual([38000]);
  });

  it("with no video frames, checks and asks the AI with the cover image", async () => {
    const { url, ip } = nextIds();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(fetchTikTokVideo).mockRejectedValue(new Error("TikWM HTTP 403"));
    vi.mocked(extractFrames).mockResolvedValue([]);
    const noTags = { ...prefetched, title: "what anime is this", comments: [] };

    await identify({ url, prefetched: noTags }, ip);

    expect(searchByBuffer).toHaveBeenCalledTimes(1); // the cover
    const aiImages = vi.mocked(identifyAnimeFromImages).mock.calls[0]?.[0];
    expect(aiImages).toHaveLength(1);
    expect(aiImages?.[0]).toMatch(/^data:image\/jpeg;base64,/);
  });
});

describe("privacy (plan item 8)", () => {
  it("never writes captions or comment text to the server logs", async () => {
    const { url, ip } = nextIds();
    const secretCaption = "my private caption about my ex #akamegakill";
    const secretComment = "name: Akame ga Kill — call me at 0612345678";
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video({ title: secretCaption }));
    vi.mocked(fetchComments).mockResolvedValue([{ id: "1", text: secretComment, likes: 50, replyCount: 0 }]);
    vi.mocked(extractFrames).mockResolvedValue([frame(5)]);
    ani.page = [AKAME_MEDIA];
    ani.title = AKAME_MEDIA;
    const lines: string[] = [];
    const capture = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
    vi.spyOn(console, "log").mockImplementation(capture);
    vi.spyOn(console, "warn").mockImplementation(capture);

    await identify({ url }, ip);

    const all = lines.join("\n");
    expect(all).not.toContain("my private caption");
    expect(all).not.toContain("0612345678");
    expect(all).toMatch(/Caption \[\d+ chars\]/);
  });
});

describe("client disconnect", () => {
  it("stops spending trace.moe quota and Claude credit once the request is aborted", async () => {
    const { url, ip } = nextIds();
    const controller = new AbortController();
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video({ title: "x #akamegakill" }));
    ani.page = [AKAME_MEDIA];
    vi.mocked(extractFrames).mockImplementation(async (_u, _d, _a, _dl, signal) => {
      controller.abort(); // user closes the app while frames are extracted
      expect(signal?.aborted).toBe(true);
      return [frame(5), frame(10)];
    });

    const res = await POST(
      new NextRequest("http://localhost/api/identify", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-forwarded-for": ip },
        body: JSON.stringify({ url }),
        signal: controller.signal,
      })
    );

    expect(res.status).toBe(200);
    expect(searchByBuffer).not.toHaveBeenCalled();
    expect(identifyAnimeFromImages).not.toHaveBeenCalled();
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
    vi.mocked(fetchTikTokVideo).mockResolvedValue(video({ title: "best fight #akamegakill" }));
    ani.page = [AKAME_MEDIA];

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
