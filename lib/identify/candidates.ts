/**
 * Text candidates: anime titles *suggested* by the post's hashtags, caption,
 * comments or the AI. A candidate is never an answer on its own — it is
 * resolved via AniList (resolve.ts) and then confirmed against the video
 * (verify.ts). See docs/review-plan.md, "text proposes, video confirms".
 */
import type { SuggestionSource } from "@/types";
import type { TikCommentCandidate } from "@/lib/tiktok-comments";
import { GENERIC_TAGS } from "@/lib/matching";

export interface TextCandidate {
  /** Text to resolve: a title, or the raw hashtag (without "#") when `hashtag` is set. */
  text: string;
  source: SuggestionSource;
  /** Set for hashtag candidates — resolved by compact-title matching, not plain search. */
  hashtag?: string;
  /** Lower = more trustworthy; used to pick which candidates get verified first. */
  priority: number;
}

/** Hashtags that are character names, ships or generic noise rarely name the anime. */
const MIN_TAG_LENGTH = 5;
const MAX_TAG_LENGTH = 50;

/**
 * Genre, studio and platform hashtags: never a title, but AniList has anime
 * literally called "Romance" or "Shounen", so they must not become suggestions.
 */
export const NON_TITLE_TAGS = new Set([
  // genres / demographics
  "romance", "shounen", "shonen", "shoujo", "shojo", "seinen", "josei", "isekai", "action",
  "comedy", "fantasy", "horror", "mecha", "sports", "slice", "sliceoflife", "drama", "mystery",
  "thriller", "psychological", "harem", "ecchi", "magic", "school", "supernatural", "music",
  "romcom", "yaoi", "yuri", "shoujoai", "shounenai", "boyslove", "girlslove",
  // studios / platforms
  "mappa", "ufotable", "toei", "toeianimation", "kyoani", "kyotoanimation", "madhouse",
  "witstudio", "trigger", "bones", "cloverworks", "a1pictures", "production", "crunchyroll",
  "netflix", "hidive", "funimation", "animeplus",
  // tiktok / format noise
  "newanime", "animes", "animefyp", "animeedits", "animeclips", "animescenes", "animeboy",
  "animegirl", "animefan", "animefans", "animeworld", "animerecommendations",
  "animesuggestions", "manhwa", "webtoon", "manhua", "donghua", "chineseanime", "peak",
  "blowthisup", "xyzabc", "relatable", "characters", "entertainment",
]);

/** "#tensuraedit" → "tensura", "#kaguyasamaamv" → "kaguyasama". */
export function normalizeHashtag(tag: string): string {
  const t = tag.toLowerCase();
  const stripped = t.replace(/(edits?|amv|animeedit|clips?|scenes?|moments?)$/, "");
  return stripped.length >= MIN_TAG_LENGTH ? stripped : t;
}

/**
 * All candidates are resolved in ONE batched AniList request, so these limits
 * only bound the request size. Four hashtags because character-name tags
 * (#shiroganemiyuki) are often longer than the title tag (#kaguyasama).
 */
export const CANDIDATE_LIMITS = {
  hashtags: 4,
  captions: 1,
  strongComments: 2,
  weakComments: 2,
  /** Weak (heuristic) comments need this many likes to be considered at all. */
  weakCommentMinLikes: 5,
};

/**
 * Build the ordered candidate list.
 * Priority: hashtags (written by the creator) → caption prose → name/sauce
 * comment answers → popular heuristic comments.
 */
export function buildTextCandidates(input: {
  hashtags: Iterable<string>;
  captionCandidates: string[];
  comments: TikCommentCandidate[];
}): TextCandidate[] {
  const out: TextCandidate[] = [];
  const seen = new Set<string>();
  const add = (c: TextCandidate) => {
    const key = c.text.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(c);
  };

  // Longer hashtags first: short ones are usually character names ("rimuru").
  const tags = [...new Set([...input.hashtags].map(normalizeHashtag))]
    .filter((t) => !GENERIC_TAGS.has(t) && !NON_TITLE_TAGS.has(t) && t.length >= MIN_TAG_LENGTH && t.length <= MAX_TAG_LENGTH)
    .sort((a, b) => b.length - a.length)
    .slice(0, CANDIDATE_LIMITS.hashtags);
  for (const tag of tags) add({ text: tag, hashtag: tag, source: "hashtag", priority: 0 });

  for (const caption of input.captionCandidates.slice(0, CANDIDATE_LIMITS.captions)) {
    add({ text: caption, source: "caption", priority: 1 });
  }

  // Explicit answers first (strength 3: "name: X", replies to "name?"), then
  // quoted titles / named answers in busy threads (2). Likes only break ties.
  const strength = (c: TikCommentCandidate) => c.strength ?? (c.fromNamePattern ? 2 : 0);
  const strong = input.comments
    .filter((c) => strength(c) >= 2)
    .sort((a, b) => strength(b) - strength(a) || b.likes - a.likes)
    .slice(0, CANDIDATE_LIMITS.strongComments);
  for (const c of strong) add({ text: c.text, source: "comments", priority: strength(c) === 3 ? 2 : 2.5 });

  // Weak: "it's X" at top level, plain replies in reaction threads, popular comments.
  const weak = input.comments
    .filter((c) => strength(c) < 2 && c.likes >= CANDIDATE_LIMITS.weakCommentMinLikes)
    .sort((a, b) => strength(b) - strength(a) || b.likes - a.likes)
    .slice(0, CANDIDATE_LIMITS.weakComments);
  for (const c of weak) add({ text: c.text, source: "comments", priority: 3 });

  return out;
}
