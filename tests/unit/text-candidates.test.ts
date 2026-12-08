import { describe, expect, it } from "vitest";
import { extractTitleCandidates } from "@/lib/title-parser";
import { buildTextCandidates } from "@/lib/identify/candidates";
import {
  extractNameCandidates,
  extractCandidatesFromComments,
  extractDirectReplyCandidates,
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

  it("finds a title inside a long sentence (official trailer captions, owner's fixture 2026-12-08)", () => {
    const caption =
      'Watch the trailer for The Guy She Was Interested In Wasn\'t a Guy at All, featuring the opening theme "Breed" by Nirvana 🎵 Premiering on Crunchyroll in January! 💚';
    expect(extractTitleCandidates(caption)[0]).toBe("The Guy She Was Interested In Wasn't a Guy at All");
  });

  it("keeps a title with a comma whole when its segment is short", () => {
    expect(extractTitleCandidates("👉 Spare Me, Great Lord 👈 #anime")).toEqual(["Spare Me Great Lord"]);
  });

  it("still drops long prose that is not a title", () => {
    const caption = "this anime will cure your depression trust me guys you need to watch it right now ❤️";
    expect(extractTitleCandidates(caption)).toEqual([]);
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
    expect(out[0].strength).toBe(0);
  });
});

describe("comment strength (plan item 3)", () => {
  it("ranks an explicit 'name:' answer above a popular \"it's X\"", () => {
    const out = extractNameCandidates([
      c("it's Hunter x Hunter", 900),
      c("name: Akame ga Kill", 5),
      c('"Frieren" is peak', 50),
    ]);
    expect(out.map((x) => [x.text, x.strength])).toEqual([
      ["Akame ga Kill", 3],
      ["Frieren", 2],
      ["Hunter x Hunter", 1],
    ]);
    expect(out.find((x) => x.strength === 1)?.fromNamePattern).toBe(false);
  });

  it("ignores \"it's\" reactions that are not titles", () => {
    const texts = ["it's so peak", "it's giving main character", "that's crazy", "its literally me"];
    expect(extractNameCandidates(texts.map((t) => c(t, 100)))).toEqual([]);
  });

  it("trusts plain replies only under a name question", () => {
    // ("OMG GREEN YURI …" is dropped before this: replies starting with "omg" are reactions)
    const replies = [c("Kill Blue", 40), c("Akame ga Kill", 206)];
    expect(extractDirectReplyCandidates(replies, true).map((x) => x.strength)).toEqual([2, 2]);
    expect(extractDirectReplyCandidates(replies, false).map((x) => x.strength)).toEqual([1, 1]);
    // explicit answers are strong in any thread
    expect(extractDirectReplyCandidates([c("name: Kill Blue", 3)], false)[0].strength).toBe(3);
  });

  it("weak comment candidates go after strong ones and need likes", () => {
    const list = buildTextCandidates({
      hashtags: [],
      captionCandidates: [],
      comments: [
        { text: "OMG GREEN YURI", likes: 206, strength: 1, fromNamePattern: false },
        { text: "Kill Blue", likes: 3, strength: 3, fromNamePattern: true },
        { text: "uh huh", likes: 2, strength: 0, fromNamePattern: false },
      ],
    });
    expect(list.map((x) => [x.text, x.priority])).toEqual([
      ["Kill Blue", 2],
      ["OMG GREEN YURI", 3],
    ]);
  });
});
