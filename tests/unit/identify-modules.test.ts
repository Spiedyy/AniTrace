import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/anilist", () => ({
  searchMediaByTitle: vi.fn(async () => null),
  searchMediaPage: vi.fn(async () => []),
}));

import { searchMediaByTitle, searchMediaPage } from "@/lib/anilist";
import { buildTextCandidates, normalizeHashtag } from "@/lib/identify/candidates";
import {
  hashtagMatchScore,
  hashtagPrefixes,
  mediaToAnimeResult,
  resolveCandidates,
  resolveHashtag,
  resolveTitle,
} from "@/lib/identify/resolve";
import { MIN_FULL_FRAME_BYTES, pickVerifyFrames, verifyCandidate } from "@/lib/identify/verify";
import { rankResults, type RankedEntry } from "@/lib/identify/rank";
import type { AnimeResult } from "@/types";

const media = (id: number, idMal: number, romaji: string, english: string | null = null, synonyms: string[] = []) => ({
  id, idMal, title: { romaji, english, native: "" }, synonyms, isAdult: false,
});
const KINGS_GAME = media(99698, 36027, "Ousama Game The Animation", "King's Game");
const SPARE_ME = media(120220, 44406, "Dawang Raoming", null, ["Spare Me, Great Lord!"]);
const SPARE_ME_3 = media(199353, 60597, "Dawang Raoming 3", null, ["Spare Me, Great Lord! 3"]);
const BEAT = media(169102, 64427, "BEAT&MOTION", "BEAT & MOTION");
const KAGUYA = media(101921, 37999, "Kaguya-sama wa Kokurasetai", "Kaguya-sama: Love is War");
const KAGUYA_2 = media(112641, 40591, "Kaguya-sama wa Kokurasetai?", "Kaguya-sama: Love is War?");
const RIMURU_SPINOFF = media(166381, 55720, "Genjitsu no Rimuru: SUNSHINE in the SLIME");

beforeEach(() => {
  vi.mocked(searchMediaByTitle).mockReset().mockResolvedValue(null);
  vi.mocked(searchMediaPage).mockReset().mockResolvedValue([]);
});

describe("candidates", () => {
  it("orders hashtags → caption → name-pattern comments → popular comments, skipping generic tags", () => {
    const list = buildTextCandidates({
      hashtags: ["fyp", "anime", "ousamagame", "rimuru"],
      captionCandidates: ["this anime will cure you"],
      comments: [
        { text: "King's Game The Animation", likes: 5, fromNamePattern: false },
        { text: "A TRAP", likes: 386, fromNamePattern: true },
        { text: "uh huh", likes: 2, fromNamePattern: false },
      ],
    });
    expect(list.map((c) => [c.source, c.text])).toEqual([
      ["hashtag", "ousamagame"],
      ["hashtag", "rimuru"],
      ["caption", "this anime will cure you"],
      ["comments", "A TRAP"],
      ["comments", "King's Game The Animation"],
    ]);
  });

  it("strips edit/amv suffixes from hashtags", () => {
    expect(normalizeHashtag("tensuraedit")).toBe("tensura");
    expect(normalizeHashtag("kaguyasamaamv")).toBe("kaguyasama");
    expect(normalizeHashtag("edits")).toBe("edits"); // too short once stripped
  });
});

describe("resolve: hashtags", () => {
  it("matches run-together hashtags against compact titles and synonyms", () => {
    expect(hashtagMatchScore("sparemegreatlord", SPARE_ME)).toBe(3);
    expect(hashtagMatchScore("kaguyasama", KAGUYA)).toBe(2);
    expect(hashtagMatchScore("beatandmotion", BEAT)).toBe(3); // "&" → "and"
    expect(hashtagMatchScore("rimuru", RIMURU_SPINOFF)).toBe(0); // character name ≠ spin-off title
  });

  it("builds first-word prefixes, ignoring a leading 'the'", () => {
    expect(hashtagPrefixes("sparemegreatlord")).toEqual(["sparem", "spare", "spar"]);
    expect(hashtagPrefixes("theworldsstrongestwitch")).toEqual(["worlds", "world", "worl"]);
  });

  it("falls back to prefix searches and prefers the shortest (first-season) title", async () => {
    vi.mocked(searchMediaPage).mockImplementation(async (term: string) =>
      term === "ousama" ? [media(1, 1, "Ousama Ranking"), KINGS_GAME] : []
    );
    expect((await resolveHashtag("ousamagame", new Set()))?.idMal).toBe(36027);

    vi.mocked(searchMediaPage).mockImplementation(async (term: string) =>
      term === "kaguya" ? [KAGUYA_2, KAGUYA] : []
    );
    expect((await resolveHashtag("kaguyasama", new Set()))?.idMal).toBe(37999);
  });

  it("stops at the first search that matches (AniList allows ~30 calls/min)", async () => {
    vi.mocked(searchMediaPage).mockResolvedValue([SPARE_ME, SPARE_ME_3]);
    expect((await resolveHashtag("sparemegreatlord", new Set()))?.idMal).toBe(44406);
    expect(searchMediaPage).toHaveBeenCalledTimes(1);
  });

  it("skips excluded and adult entries", async () => {
    vi.mocked(searchMediaPage).mockResolvedValue([{ ...KINGS_GAME, isAdult: true }]);
    expect(await resolveHashtag("ousamagame", new Set())).toBeNull();
    vi.mocked(searchMediaPage).mockResolvedValue([KINGS_GAME]);
    expect(await resolveHashtag("ousamagame", new Set([36027]))).toBeNull();
  });
});

describe("resolve: titles", () => {
  it("requires a real word overlap with the AniList title", async () => {
    vi.mocked(searchMediaByTitle).mockResolvedValue(KINGS_GAME);
    expect((await resolveTitle("King's Game The Animation", new Set()))?.idMal).toBe(36027);
    expect(await resolveTitle("really good i think", new Set())).toBeNull();
  });

  it("dedupes candidates that resolve to the same anime, keeping the higher priority one", async () => {
    vi.mocked(searchMediaPage).mockResolvedValue([KINGS_GAME]);
    vi.mocked(searchMediaByTitle).mockResolvedValue(KINGS_GAME);
    const out = await resolveCandidates(
      [
        { text: "King's Game", source: "comments", priority: 2 },
        { text: "ousamagame", hashtag: "ousamagame", source: "hashtag", priority: 0 },
      ],
      new Set()
    );
    expect(out).toHaveLength(1);
    expect(out[0].candidate.source).toBe("hashtag");
  });

  it("builds a result card from AniList alone, with no invented similarity", () => {
    const r = mediaToAnimeResult(
      { ...KINGS_GAME, coverImage: { large: "c.jpg" }, description: "a<br>b <i>c</i>", averageScore: 66 },
      { similarity: null, matchSource: "text", suggestedBy: "hashtag" }
    );
    expect(r).toMatchObject({
      malId: 36027, title: "King's Game", imageUrl: "c.jpg", synopsis: "a\nb c", score: 6.6,
      similarity: null, matchSource: "text", suggestedBy: "hashtag",
      malUrl: "https://myanimelist.net/anime/36027",
    });
  });
});

describe("verify", () => {
  const jpeg = (size: number) =>
    `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(size, 7)]).toString("base64")}`;

  it("picks the most detailed full frames from distinct timestamps, skipping near-blank ones", () => {
    const frames = [
      { base64: jpeg(MIN_FULL_FRAME_BYTES - 500), variant: "full" as const, timestampSec: 1 }, // near-blank
      { base64: jpeg(30_000), variant: "full" as const, timestampSec: 5 },
      { base64: jpeg(40_000), variant: "bottomRight" as const, timestampSec: 5 },
      { base64: jpeg(25_000), variant: "full" as const, timestampSec: 9 },
      { base64: jpeg(28_000), variant: "full" as const, timestampSec: 5.2 }, // same second as 5
    ];
    const picked = pickVerifyFrames(frames, 2);
    expect(picked.map((f) => [f.variant, f.timestampSec])).toEqual([["full", 5], ["full", 9]]);
  });

  const frameBytes = [
    { bytes: new Uint8Array(10), timestampSec: 1, variant: "full" },
    { bytes: new Uint8Array(10), timestampSec: 2, variant: "full" },
  ];
  const res = (similarity: number) => ({
    frameCount: 1, error: "",
    result: [{ anilist: 7, filename: "", episode: 2, from: 0, to: 0, similarity, video: "", image: "" }],
  });

  it("restricts the search to the candidate and stops on the first confirming frame", async () => {
    const search = vi.fn().mockResolvedValue(res(0.9));
    const out = await verifyCandidate(7, frameBytes, search);
    expect(out).toMatchObject({ verified: true, similarity: 0.9, episode: 2, searches: 1 });
    expect(search).toHaveBeenCalledWith(frameBytes[0].bytes, "image/jpeg", { anilistId: 7 });
  });

  it("reports the best measured similarity when it is too low", async () => {
    const search = vi.fn().mockResolvedValueOnce(res(0.6)).mockResolvedValueOnce(res(0.7));
    expect(await verifyCandidate(7, frameBytes, search)).toMatchObject({ verified: false, similarity: 0.7, searches: 2 });
  });

  it("returns similarity null when trace.moe has nothing for that anime", async () => {
    const search = vi.fn().mockResolvedValue({ frameCount: 0, error: "", result: [] });
    expect(await verifyCandidate(7, frameBytes, search)).toMatchObject({ verified: false, similarity: null });
  });

  it("stops and flags a depleted quota", async () => {
    const search = vi.fn().mockRejectedValue(new Error("trace.moe request failed: 402 — x"));
    expect(await verifyCandidate(7, frameBytes, search)).toMatchObject({ quotaDepleted: true, searches: 1 });
  });
});

describe("rank", () => {
  const result = (malId: number, similarity: number | null): AnimeResult => ({
    malId, title: String(malId), titleEnglish: null, titleJapanese: null, imageUrl: "", synopsis: "",
    score: 0, episodes: null, status: "", rating: "", season: null, year: null, genres: [], studios: [],
    malUrl: "", trailerUrl: null, similarity, matchSource: similarity == null ? "text" : "visual",
    matchedEpisode: null,
  });

  it("orders by tier, then measured similarity, with unmeasured suggestions after measured ones", () => {
    const entries: RankedEntry[] = [
      { tier: 2, result: result(1, 0.95) },
      { tier: 1, result: result(2, null), priority: 1 },
      { tier: 0, result: result(3, 0.86) },
      { tier: 1, result: result(4, null), priority: 0 },
    ];
    expect(rankResults(entries, 3).map((r) => r.malId)).toEqual([3, 4, 2]);
  });

  it("keeps the best entry per anime", () => {
    const out = rankResults([{ tier: 2, result: result(1, 0.8) }, { tier: 0, result: result(1, 0.9) }], 3);
    expect(out).toHaveLength(1);
    expect(out[0].similarity).toBe(0.9);
  });

  it("shows comment-only suggestions only when nothing better exists", () => {
    expect(rankResults([{ tier: 3, result: result(1, null) }, { tier: 2, result: result(2, 0.81) }], 3).map((r) => r.malId)).toEqual([2]);
    expect(rankResults([{ tier: 3, result: result(1, null) }], 3).map((r) => r.malId)).toEqual([1]);
  });
});
