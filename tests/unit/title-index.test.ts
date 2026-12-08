import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/anilist", () => ({
  searchMediaBatch: vi.fn(async (terms: unknown[]) => terms.map(() => [])),
  getMediaByIds: vi.fn(async (ids: number[]) => new Map(ids.map((id) => [id, media(id)]))),
}));

import { lookupCompactTitle, setTitleIndexForTests } from "@/lib/title-index";
import { resolveCandidates } from "@/lib/identify/resolve";
import { searchMediaBatch } from "@/lib/anilist";

/** AniList titles for the fixture ids (the index only stores compact titles). */
const TITLES: Record<number, string> = {
  101921: "Kaguya-sama wa Kokurasetai",
  112641: "Kaguya-sama wa Kokurasetai 2",
  99698: "Ousama Game The Animation",
  101280: "Tensei Shitara Slime Datta Ken",
  180000: "The Exiled Heavy Knight Knows How to Game the System",
  166381: "Rimuru Sunshine in the Slime",
  3000: "Miyuki",
  180001: "Waluolan Xiao Zhen",
};
const SYNONYMS: Record<number, string[]> = { 180001: ["Valoran Town"] };

function media(id: number) {
  return {
    id,
    idMal: id + 1000,
    title: { romaji: TITLES[id] ?? `anime ${id}`, english: null, native: "" },
    synonyms: SYNONYMS[id] ?? [],
    isAdult: false,
  };
}

const FIXTURE: [number, number, string][] = [
  [101921, 37999, "kaguyasamawakokurasetai|kaguyasamaloveiswar"],
  [112641, 40591, "kaguyasamawakokurasetai2|kaguyasamaloveiswar2"],
  [99698, 36027, "ousamagametheanimation|kingsgame"],
  [101280, 37430, "tenseishitaraslimedattaken|tensura|thattimeigotreincarnatedasaslime"],
  [180000, 59741, "theexiledheavyknightknowshowtogamethesystem"],
  [166381, 55720, "rimurusunshineintheslime"],
  [3000, 1496, "miyuki"],
  [180001, 56771, "waluolanxiaozhen|valorantown"],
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

  it("drops an index hit where the hashtag ends mid-word in the title (#valorant → 'Valoran Town')", async () => {
    expect(lookupCompactTitle("valorant")?.[0]).toMatchObject({ malId: 56771, score: 2 }); // the index alone can't tell
    const out = await resolveCandidates(
      [{ text: "valorant", hashtag: "valorant", source: "hashtag", priority: 0 }],
      new Set()
    );
    expect(out).toEqual([]);
  });

  it("keeps index hits that end at a word boundary", async () => {
    const out = await resolveCandidates(
      [
        { text: "ousamagame", hashtag: "ousamagame", source: "hashtag", priority: 0 },
        { text: "exiledheavyknight", hashtag: "exiledheavyknight", source: "hashtag", priority: 0 },
      ],
      new Set()
    );
    expect(out.map((r) => r.media.id)).toEqual([99698, 180000]);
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

  it("prefers the TV series and the newer show for ambiguous slide titles", () => {
    const top = (q: string) => lookupCompactTitle(q)?.[0]?.malId;
    // A TV entry (2026 Season 2 also carries the plain title), never the 2016 special.
    expect([61967, 34572]).toContain(top("blackclover"));
    expect(lookupCompactTitle("blackclover")?.[0].format).toBe("T");
    // Known miss: the 2018 "Ulysses: Jeanne d'Arc…" has no plain "Ulysses" title, and
    // 7 letters is below the prefix-match minimum, so only "Ulysses 31" (1981) matches.
    expect(top("ulysses")).toBe(2331);
    expect(top("fruitsbasket")).toBe(38680); // 2019 remake
    expect(top("magicknightrayearth")).toBe(59204); // 2026 remake
  });
});

describe("tie-breaks", () => {
  afterEach(() => setTitleIndexForTests(null));

  it("TV beats a special, then the newer entry wins", () => {
    setTitleIndexForTests([
      [1, 11, "blackclover", "S", 2016],
      [2, 12, "blackclover", "T", 2017],
      [3, 13, "ulysses", "T", 1981],
      [4, 14, "ulysses", "T", 2018],
    ]);
    expect(lookupCompactTitle("blackclover")?.map((h) => h.malId)).toEqual([12, 11]);
    expect(lookupCompactTitle("ulysses")?.map((h) => h.malId)).toEqual([14, 13]);
  });

  it("still reads old index files without format/year", () => {
    setTitleIndexForTests([[1, 11, "kingsgame"]]);
    expect(lookupCompactTitle("kingsgame")?.[0]).toMatchObject({ malId: 11, format: "U", year: 0 });
  });
});
