// Words that appear in TikTok call-to-action text but are not anime titles
const GENERIC_WORDS = new Set([
  "follow", "like", "share", "subscribe", "comment", "watch", "check",
  "more", "anime", "manga", "here", "new", "latest", "update", "recommended",
  "top", "best", "list", "ranking", "clip", "clips", "part", "episode",
  "fyp", "viral", "trending", "see", "and", "for", "the", "a", "an",
]);

const MONTH_NAMES =
  /\b(january|february|march|april|may|june|july|august|september|october|november|december)\b/i;

/**
 * Extract likely anime title strings from a TikTok video description.
 *
 * Strategy:
 * 1. Strip hashtags
 * 2. Split on emoji characters (TikTok creators use them as section dividers)
 * 3. Filter out segments that are dates, call-to-action phrases, or too generic
 * 4. Return the surviving segments, trimmed
 *
 * Example input:
 *   "FOLLOW 4 MORE ANIME 👇 👉 Mistress Kanan is Devilishly Easy 📆 April 5, 2026 🟡 Kanan sama wa Akumade Choroi #anime #manga"
 *
 * Returns: ["Mistress Kanan is Devilishly Easy", "Kanan sama wa Akumade Choroi"]
 */
export function extractTitleCandidates(title: string): string[] {
  // Remove hashtags first
  const noHashtags = title.replace(/#\w+/g, "");

  // Split on emoji characters (common TikTok dividers like 👇👉📆🟡)
  const segments = noHashtags.split(
    /[\u{1F300}-\u{1FFFF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu
  );

  const candidates: string[] = [];
  const clean = (s: string) => s.replace(/[^\w\s'\-]/g, " ").replace(/\s+/g, " ").trim();
  const wordCount = (s: string) => s.split(" ").filter(Boolean).length;

  for (const segment of segments) {
    const cleaned = clean(segment);
    if (!cleaned) continue;
    if (wordCount(cleaned) <= MAX_SEGMENT_WORDS) {
      if (isTitleLike(cleaned, MAX_SEGMENT_WORDS)) candidates.push(cleaned);
      continue;
    }
    // A long sentence ("Watch the trailer for <Title>, featuring …"): only a
    // clause that starts with a lead-in like "trailer for" counts, and what
    // follows it may be up to MAX_LEAD_IN_TITLE_WORDS (light-novel titles run
    // long). Other clauses stay prose — they would only cost AniList lookups.
    for (const clause of segment.split(/[,;:.!?|]/)) {
      const piece = clean(clause);
      const stripped = piece.replace(LEAD_IN, "");
      if (stripped !== piece && isTitleLike(stripped, MAX_LEAD_IN_TITLE_WORDS)) candidates.push(stripped);
    }
  }

  return candidates;
}

/** Segments longer than this are prose; their clauses are looked at instead. */
const MAX_SEGMENT_WORDS = 10;
/** "…trailer for The Guy She Was Interested In Wasn't a Guy at All" is 12 words. */
const MAX_LEAD_IN_TITLE_WORDS = 14;
/** Phrases that introduce a title in promo captions. */
const LEAD_IN =
  /^(?:(?:watch|check out|see)\s+)?(?:the\s+)?(?:new\s+|official\s+|first\s+|latest\s+)?(?:trailer|teaser|pv|opening|ending|preview|clip|sneak peek)\s+(?:for|of|from)\s+/i;

function isTitleLike(cleaned: string, maxWords: number): boolean {
  const words = cleaned.split(" ").filter(Boolean);
  if (words.length < 2 || words.length > maxWords) return false;
  // Skip date segments (April 5, 2026)
  if (MONTH_NAMES.test(cleaned)) return false;
  if (/\b\d{4}\b/.test(cleaned)) return false;
  // Skip if the majority of significant words are call-to-action generics
  const significantWords = words.filter((w) => w.length > 2);
  if (significantWords.length === 0) return false;
  const genericCount = significantWords.filter((w) => GENERIC_WORDS.has(w.toLowerCase())).length;
  return genericCount / significantWords.length <= 0.5;
}
