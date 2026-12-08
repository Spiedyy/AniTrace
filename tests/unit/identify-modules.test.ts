import { beforeEach, describe, expect, it, vi } from "vitest";
import { setTitleIndexForTests } from "@/lib/title-index";

/** AniList mock: `pageFor(term, perPage)` answers each batched search. */
const ani = vi.hoisted(() => ({
  pageFor: (() => []) as (search: string, perPage: number) => unknown[],
}));
vi.mock("@/lib/anilist", () => ({
  searchMediaBatch: vi.fn(async (terms: { search: string; perPage: number }[]) =>
    terms.map((t) => ani.pageFor(t.search, t.perPage))
  ),
}));

import { searchMediaBatch } from "@/lib/anilist";
import { buildTextCandidates, normalizeHashtag } from "@/lib/identify/candidates";
import {
  hashtagMatchScore,
  hashtagPrefixes,
  mediaToAnimeResult,
  resolveCandidates,
  resolveHashtag,
  resolveTitle,
  strongTitleMatch,
} from "@/lib/identify/resolve";
import {
  MIN_CROP_FRAME_BYTES,
  MIN_FULL_FRAME_BYTES,
  VERIFY_RULES,
  isNearBlank,
  pickVerifyFrames,
  verifyCandidate,
} from "@/lib/identify/verify";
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
  // These tests cover the AniList path; title-index.test.ts and the "title index" route test cover the index.
  setTitleIndexForTests("unavailable");
  ani.pageFor = () => [];
  vi.mocked(searchMediaBatch).mockClear();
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

  it("never uses genre, studio or format hashtags as titles", () => {
    const list = buildTextCandidates({
      hashtags: ["beatandmotion", "shounen", "romance", "mappa", "newanime"],
      captionCandidates: [],
      comments: [],
    });
    expect(list.map((c) => c.text)).toEqual(["beatandmotion"]);
  });

  it("keeps the title hashtag even when longer character-name tags exist", () => {
    const list = buildTextCandidates({
      hashtags: ["kaguyasama", "shiroganekei", "kei", "miyuki", "shiroganemiyuki"],
      captionCandidates: [],
      comments: [],
    });
    expect(list.map((c) => c.text)).toContain("kaguyasama");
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
    ani.pageFor = (term) => (term === "ousama" ? [media(1, 1, "Ousama Ranking"), KINGS_GAME] : []);
    expect((await resolveHashtag("ousamagame", new Set()))?.idMal).toBe(36027);

    ani.pageFor = (term) => (term === "kaguya" ? [KAGUYA_2, KAGUYA] : []);
    expect((await resolveHashtag("kaguyasama", new Set()))?.idMal).toBe(37999);
  });

  it("matches the start of a title only at a word boundary (#valorant is not 'Valoran Town')", () => {
    // Owner's no-anime fixture 2026-12-08: a Valorant clip got "Waluolan Xiao Zhen".
    const VALORAN_TOWN = media(180001, 56771, "Waluolan Xiao Zhen", null, ["Valoran Town"]);
    expect(hashtagMatchScore("valorant", VALORAN_TOWN)).toBe(0);
    expect(hashtagMatchScore("valoran", VALORAN_TOWN)).toBe(2);
    expect(hashtagMatchScore("kaguyasama", KAGUYA)).toBe(2);
    expect(hashtagMatchScore("ousamagame", KINGS_GAME)).toBe(2);
    const EXILED = media(180000, 59741, "The Exiled Heavy Knight Knows How to Game the System");
    expect(hashtagMatchScore("exiledheavyknight", EXILED)).toBe(2); // creators drop "The"
  });

  it("searches raw tags and titles first, then guesses prefixes only for unmatched hashtags", async () => {
    ani.pageFor = (term, perPage) =>
      perPage === 1 ? (term === "King's Game" ? [KINGS_GAME] : []) : term === "spare" ? [SPARE_ME, SPARE_ME_3] : [];
    const out = await resolveCandidates(
      [
        { text: "sparemegreatlord", hashtag: "sparemegreatlord", source: "hashtag", priority: 0 },
        { text: "King's Game", source: "comments", priority: 2 },
      ],
      new Set()
    );
    expect(out.map((r) => r.media.idMal)).toEqual([44406, 36027]);
    const rounds = vi.mocked(searchMediaBatch).mock.calls.map((c) => c[0].map((t) => t.search));
    // AniList charges one point per search, batched or not: 4 searches, not 5.
    // Comments go in their own low-priority request (see the next test).
    expect(rounds).toEqual([["sparemegreatlord"], ["King's Game"], ["sparem"], ["spare"]]);
  });

  it("looks up comment candidates at low priority, creator text at normal priority", async () => {
    await resolveCandidates(
      [
        { text: "ousamagame", hashtag: "ousamagame", source: "hashtag", priority: 0 },
        { text: "this anime will cure you", source: "caption", priority: 1 },
        { text: "King's Game", source: "comments", priority: 2 },
      ],
      new Set()
    );
    const calls = vi.mocked(searchMediaBatch).mock.calls.map((c) => ({
      searches: c[0].map((t) => t.search),
      priority: c[1]?.priority ?? "normal",
    }));
    expect(calls).toContainEqual({ searches: ["King's Game"], priority: "low" });
    expect(calls).toContainEqual({ searches: ["ousamagame", "this anime will cure you"], priority: "normal" });
  });

  it("makes no prefix guesses when the raw hashtag already matched", async () => {
    ani.pageFor = (term) => (term === "kaguyasama" ? [KAGUYA] : []);
    await resolveCandidates([{ text: "kaguyasama", hashtag: "kaguyasama", source: "hashtag", priority: 0 }], new Set());
    expect(searchMediaBatch).toHaveBeenCalledTimes(1);
  });

  it("guesses prefixes for at most two unmatched hashtags", async () => {
    const tags = ["aaaaaaaaaa", "bbbbbbbbbb", "cccccccccc"];
    await resolveCandidates(tags.map((t) => ({ text: t, hashtag: t, source: "hashtag" as const, priority: 0 })), new Set());
    const searches = vi.mocked(searchMediaBatch).mock.calls.flatMap((c) => c[0].map((t) => t.search));
    expect(searches.filter((s) => s.startsWith("c"))).toEqual(["cccccccccc"]); // raw only
    expect(searches).toHaveLength(3 + 2 * 3);
  });

  it("skips excluded and adult entries", async () => {
    ani.pageFor = () => [{ ...KINGS_GAME, isAdult: true }];
    expect(await resolveHashtag("ousamagame", new Set())).toBeNull();
    ani.pageFor = () => [KINGS_GAME];
    expect(await resolveHashtag("ousamagame", new Set([36027]))).toBeNull();
  });
});

describe("strict title match for comments and captions", () => {
  const YURI_JOB = media(130592, 51817, "Watashi no Yuri wa Oshigoto desu!", "Yuri Is My Job!");
  const COLLAR = media(109821, 39905, "Collar×Malice: deep cover");
  const EXILED = media(180000, 59741, "Tsuihou Sareta Tensei Juukishi", "The Exiled Heavy Knight Knows How to Game the System");

  it("rejects a single shared word", () => {
    expect(strongTitleMatch("a Nonsexual Yuri", YURI_JOB)).toBe(false);
    expect(strongTitleMatch("cover", COLLAR)).toBe(false);
  });

  it("accepts a whole title inside the comment, or two distinctive words", () => {
    expect(strongTitleMatch("Spare Me Great Lord Season 3", SPARE_ME)).toBe(true);
    expect(strongTitleMatch("King's Game The Animation", KINGS_GAME)).toBe(true);
    expect(strongTitleMatch("Exiled heavy knight is goated", EXILED)).toBe(true);
  });

  it("is applied to comment candidates but not to AI answers", async () => {
    ani.pageFor = () => [YURI_JOB];
    const comment = await resolveCandidates([{ text: "a Nonsexual Yuri", source: "comments", priority: 2 }], new Set());
    expect(comment).toEqual([]);
    expect((await resolveTitle("Yuri Is My Job", new Set()))?.idMal).toBe(51817);
  });
});

describe("resolve: titles", () => {
  it("requires a real word overlap with the AniList title", async () => {
    ani.pageFor = () => [KINGS_GAME];
    expect((await resolveTitle("King's Game The Animation", new Set()))?.idMal).toBe(36027);
    expect(await resolveTitle("really good i think", new Set())).toBeNull();
  });

  it("dedupes candidates that resolve to the same anime, keeping the higher priority one", async () => {
    ani.pageFor = () => [KINGS_GAME];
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

  it("prefers the 16:9 band, alternating with full frames, and skips tiny crops", () => {
    const frames = [
      { base64: jpeg(MIN_CROP_FRAME_BYTES - 500), variant: "band" as const, timestampSec: 3 }, // near-blank crop
      { base64: jpeg(20_000), variant: "band" as const, timestampSec: 5 },
      { base64: jpeg(15_000), variant: "band" as const, timestampSec: 9 },
      { base64: jpeg(30_000), variant: "full" as const, timestampSec: 7 },
    ];
    expect(pickVerifyFrames(frames, 3).map((f) => [f.variant, f.timestampSec])).toEqual([
      ["band", 5], ["full", 7], ["band", 9],
    ]);
  });

  it("treats 4–8 KB crops and small full frames as near-blank", () => {
    expect(isNearBlank("bottomRight", 5_000)).toBe(true);
    expect(isNearBlank("band", 20_000)).toBe(false);
    expect(isNearBlank("full", 10_000)).toBe(true);
  });

  it("uses a lower bar for creator hashtags and two agreeing frames for comments", () => {
    expect(VERIFY_RULES.hashtag.minSimilarity).toBeLessThan(VERIFY_RULES.comments.minSimilarity);
    expect(VERIFY_RULES.comments.requireAll).toBe(true);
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

  it("with requireAll, one disagreeing frame rejects (a single 89.8% comment hit is not enough)", async () => {
    const search = vi.fn().mockResolvedValueOnce(res(0.898)).mockResolvedValueOnce(res(0.6));
    expect(await verifyCandidate(7, frameBytes, search, { minSimilarity: 0.85, requireAll: true }))
      .toMatchObject({ verified: false, similarity: 0.898, searches: 2 });
    const agree = vi.fn().mockResolvedValueOnce(res(0.9)).mockResolvedValueOnce(res(0.88));
    expect(await verifyCandidate(7, frameBytes, agree, { minSimilarity: 0.85, requireAll: true }))
      .toMatchObject({ verified: true, searches: 2 });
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
