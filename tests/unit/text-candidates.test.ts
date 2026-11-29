import { describe, expect, it } from "vitest";
import { extractTitleCandidates } from "@/lib/title-parser";
import {
  extractNameCandidates,
  extractCandidatesFromComments,
  isNameQuestion,
  isPlausibleAnimeTitle,
  selectCommentsForReplyFetch,
  type TikComment,
} from "@/lib/tiktok-comments";

const c = (text: string, likes = 10, replyCount = 0, id = text): TikComment => ({
  id,
  text,
  likes,
  replyCount,
});

describe("caption title extraction", () => {
  it("handles the documented emoji-divided caption", () => {
    const caption =
      "FOLLOW 4 MORE ANIME 👇 👉 Mistress Kanan is Devilishly Easy 📆 April 5, 2026 🟡 Kanan sama wa Akumade Choroi #anime #manga";
    expect(extractTitleCandidates(caption)).toEqual([
      "Mistress Kanan is Devilishly Easy",
      "Kanan sama wa Akumade Choroi",
    ]);
  });

  it("returns nothing for hashtag-only captions", () => {
    expect(extractTitleCandidates("#anime #fyp #edit")).toEqual([]);
  });
});

describe("comment name answers", () => {
  it("reads 'name:' and 'sauce:' answers, sorted by likes", () => {
    const out = extractNameCandidates([
      c("sauce: Kill Blue", 5),
      c("name: Akame ga Kill", 200),
      c("this is so good lol", 900),
    ]);
    expect(out.map((x) => x.text)).toEqual(["Akame ga Kill", "Kill Blue"]);
    expect(out.every((x) => x.fromNamePattern)).toBe(true);
  });

  it("does not treat pure reaction phrases as titles", () => {
    expect(isPlausibleAnimeTitle("so cute")).toBe(false);
    expect(isPlausibleAnimeTitle("too good")).toBe(false);
    expect(isPlausibleAnimeTitle("Frieren")).toBe(true);
  });

  it("detects name questions but not song questions", () => {
    expect(isNameQuestion("anime name please")).toBe(true);
    expect(isNameQuestion("what anime is this?")).toBe(true);
    expect(isNameQuestion("sauce?")).toBe(true);
    expect(isNameQuestion("song name?")).toBe(false);
  });

  it("prioritises name-question threads for reply fetches", () => {
    const picked = selectCommentsForReplyFetch(
      [c("lol", 1000, 50, "a"), c("anime name?", 3, 4, "b"), c("no replies", 50, 0, "c")],
      1
    );
    expect(picked.map((p) => p.id)).toEqual(["b"]);
  });

  it("heuristic fallback skips low-like and generic comments", () => {
    const out = extractCandidatesFromComments([
      c("Vinland Saga", 3), // too few likes
      c("best anime ever", 50), // contains generic 'anime'
      c("Chainsaw Man supremacy", 40),
    ]);
    expect(out.map((x) => x.text)).toEqual(["Chainsaw Man supremacy"]);
  });
});
