import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/anilist", () => ({
  searchMediaBatch: vi.fn(async (terms: unknown[]) => terms.map(() => [])),
  getMediaByIds: vi.fn(async (ids: number[]) => new Map(ids.map((id) => [id, media(id)]))),
}));

import { lookupCompactTitle, setTitleIndexForTests } from "@/lib/title-index";
import { resolveCandidates } from "@/lib/identify/resolve";
import { searchMediaBatch } from "@/lib/anilist";

function media(id: number) {
  return { id, idMal: id + 1000, title: { romaji: `anime ${id}`, english: null, native: "" }, isAdult: false };
}

const FIXTURE: [number, number, string][] = [
  [101921, 37999, "kaguyasamawakokurasetai|kaguyasamaloveiswar"],
  [112641, 40591, "kaguyasamawakokurasetai2|kaguyasamaloveiswar2"],
  [99698, 36027, "ousamagametheanimation|kingsgame"],
  [101280, 37430, "tenseishitaraslimedattaken|tensura|thattimeigotreincarnatedasaslime"],
  [180000, 59741, "theexiledheavyknightknowshowtogamethesystem"],
  [166381, 55720, "rimurusunshineintheslime"],
  [3000, 1496, "miyuki"],
];

describe("title index lookup", () => {
  beforeEach(() => setTitleIndexForTests(FIXTURE));
  afterEach(() => setTitleIndexForTests(null));

  it("matches an exact compact title, including a dropped leading 'The'", () => {
    expect(lookupCompactTitle("kingsgame")?.[0]).toMatchObject({ malId: 36027, score: 3 });
    expect(lookupCompactTitle("exiledheavyknightknowshowtogamethesystem")?.[0]).toMatchObject({ malId: 59741, score: 3 });
  });

  it("matches a hashtag that starts a title, preferring the shortest (first season)", () => {
    expect(lookupCompactTitle("kaguyasama")?.map((h) => h.malId)).toEqual([37999, 40591]);
    expect(lookupCompactTitle("exiledheavyknight")?.[0].malId).toBe(59741); // via "the" + tag
  });

  it("matches a title at the start of a longer hashtag ('tensuraedit')", () => {
    expect(lookupCompactTitle("tensuraedit")?.[0]).toMatchObject({ malId: 37430, score: 1 });
  });

  it("does not prefix-match short character names", () => {
    expect(lookupCompactTitle("rimuru")).toEqual([]);
  });

  it("skips excluded MAL ids", () => {
    expect(lookupCompactTitle("kaguyasama", new Set([37999]))?.map((h) => h.malId)).toEqual([40591]);
  });

  it("returns null when the index is unavailable", () => {
    setTitleIndexForTests("unavailable");
    expect(lookupCompactTitle("kaguyasama")).toBeNull();
  });
});

describe("resolveCandidates with the index", () => {
  beforeEach(() => {
    setTitleIndexForTests(FIXTURE);
    vi.mocked(searchMediaBatch).mockClear();
  });
  afterEach(() => setTitleIndexForTests(null));

  it("resolves hashtags from the index without any AniList search", async () => {
    const out = await resolveCandidates(
      [
        { text: "kaguyasama", hashtag: "kaguyasama", source: "hashtag", priority: 0 },
        { text: "shiroganemiyuki", hashtag: "shiroganemiyuki", source: "hashtag", priority: 0 },
      ],
      new Set()
    );
    expect(out.map((r) => r.media.id)).toEqual([101921]);
    expect(searchMediaBatch).not.toHaveBeenCalled(); // unknown tag → no AniList guessing
  });

  it("still searches AniList for comment titles the index doesn't know exactly", async () => {
    await resolveCandidates([{ text: "that slime show", source: "comments", priority: 2 }], new Set());
    expect(vi.mocked(searchMediaBatch).mock.calls[0][0]).toEqual([{ search: "that slime show", perPage: 1 }]);
  });
});

describe("the committed data/title-index.json", () => {
  beforeEach(() => setTitleIndexForTests(null));

  it("resolves the eval fixtures' title hashtags", () => {
    const expect1 = (tag: string, malIds: number[]) =>
      expect(malIds).toContain(lookupCompactTitle(tag)?.[0]?.malId);
    expect1("kaguyasama", [37999]);
    expect1("theworldsstrongestwitch", [64084]);
    expect1("konoyonohatedekoiwoutaushoujoyuno", [34620]);
    expect1("ousamagame", [36027]);
    expect1("beatandmotion", [64427]);
    expect1("sparemegreatlord", [44406]);
    expect1("tensura", [37430]);
  });
});
