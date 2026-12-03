import { describe, expect, it } from "vitest";
import {
  extractHashtags,
  getBestMatches,
  getLowConfidenceMatches,
  hashtagSearchQueries,
  rankVisualGroups,
  titleMatchesHashtag,
  titleOverlap,
} from "@/lib/matching";
import type { TraceMoeResult } from "@/types";

const tm = (anilist: number, similarity: number, filename = `show-${anilist}`): TraceMoeResult => ({
  anilist,
  filename,
  episode: 1,
  from: 0,
  to: 1,
  similarity,
  video: "",
  image: "",
});

describe("visual match thresholds", () => {
  it("accepts a single confident frame (≥0.80)", () => {
    expect(getBestMatches([tm(1, 0.85)]).map((g) => g.anilistId)).toEqual([1]);
  });

  it("rejects a single weak frame", () => {
    expect(getBestMatches([tm(1, 0.75)])).toEqual([]);
  });

  it("accepts consensus of 2+ frames when best ≥0.70", () => {
    expect(getBestMatches([tm(2, 0.72), tm(2, 0.65)]).map((g) => g.anilistId)).toEqual([2]);
  });

  it("sorts groups by average similarity", () => {
    const groups = getBestMatches([tm(1, 0.81), tm(2, 0.95), tm(2, 0.93)]);
    expect(groups.map((g) => g.anilistId)).toEqual([2, 1]);
  });

  it("ranks an anime seen on 2+ frames above single-frame noise (eval fixture #3)", () => {
    // Real numbers from the 2026-12-03 eval: Hyakkano (expected) hit 88% and 86% on two
    // moments plus several weak hits; three unrelated anime each hit ~85–87% once.
    const HYAKKANO = 1;
    const tagged = [
      { result: tm(HYAKKANO, 0.882), frame: 17 },
      { result: tm(HYAKKANO, 0.861), frame: 9 },
      { result: tm(HYAKKANO, 0.699), frame: 12 },
      { result: tm(HYAKKANO, 0.616), frame: 14 },
      { result: tm(HYAKKANO, 0.574), frame: 14 },
      { result: tm(HYAKKANO, 0.533), frame: 4 },
      { result: tm(HYAKKANO, 0.464), frame: 7 },
      { result: tm(2, 0.866), frame: 17 }, // Planet With
      { result: tm(3, 0.846), frame: 17 }, // Majestic Prince
      { result: tm(4, 0.842), frame: 9 }, // Yu Yu Hakusho
    ];
    const groups = rankVisualGroups(tagged);
    expect(groups[0].anilistId).toBe(HYAKKANO);
    expect(groups[0].frameCount).toBe(2);
    expect(groups[0].best.similarity).toBe(0.882);
    expect(groups.slice(0, 3).map((g) => g.anilistId)).toContain(HYAKKANO);
  });

  it("ranks single-frame groups by their best hit, not the average", () => {
    const groups = rankVisualGroups([
      { result: tm(1, 0.9), frame: 1 },
      { result: tm(1, 0.5), frame: 2 },
      { result: tm(2, 0.85), frame: 3 },
    ]);
    expect(groups.map((g) => [g.anilistId, g.frameCount])).toEqual([[1, 1], [2, 1]]);
  });

  it("low-confidence band excludes accepted groups and very weak hits", () => {
    const low = getLowConfidenceMatches([tm(1, 0.9), tm(2, 0.6), tm(3, 0.3)]);
    expect(low.map((g) => g.anilistId)).toEqual([2]);
  });
});

describe("hashtags", () => {
  it("extracts lowercase hashtags without underscores", () => {
    expect([...extractHashtags("wow #Akame_Ga_Kill #fyp")]).toEqual(["akamegakill", "fyp"]);
  });

  it("matches a smushed hashtag to a spaced title", () => {
    expect(titleMatchesHashtag(new Set(["akamegakill"]), "Akame ga Kill!")).toBe(true);
    expect(titleMatchesHashtag(new Set(["naruto"]), "One Piece")).toBe(false);
  });

  it("re-inserts title particles first", () => {
    const qs = hashtagSearchQueries("akamegakill", true);
    expect(qs[0]).toBe("akamegakill");
    expect(qs).toContain("akame ga kill");
    expect(qs.indexOf("akame ga kill")).toBeLessThan(qs.indexOf("ak amegakill"));
  });

  it("returns only the raw tag when splits are disabled or the tag is short", () => {
    expect(hashtagSearchQueries("akamegakill", false)).toEqual(["akamegakill"]);
    expect(hashtagSearchQueries("gojo", true)).toEqual(["gojo"]);
  });
});

describe("titleOverlap", () => {
  const anime = { title: "Akame ga Kill!", title_english: "Akame ga Kill!", title_synonyms: [] };

  it("passes on a distinctive shared word", () => {
    expect(titleOverlap("akame ga kill edit", anime)).toBe(true);
  });

  it("never passes on weak adjectives alone", () => {
    expect(titleOverlap("cute girl", { title: "Cute High Earth Defense Club" })).toBe(false);
  });

  // Documents current behaviour that the planned verification step addresses:
  // one generic 4+ letter word is enough to "match".
  it("KNOWN WEAKNESS: a single common word passes", () => {
    expect(titleOverlap("when she finally smiles", { title: "Finally, a Smile" })).toBe(true);
  });
});
