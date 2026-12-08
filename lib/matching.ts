/**
 * Pure matching helpers for /api/identify — no I/O, so they are unit-testable.
 * Moved out of app/api/identify/route.ts unchanged (route files may only
 * export route handlers and segment config).
 */
import type { TraceMoeResult } from "@/types";
/** The title fields titleOverlap compares against (AniList data, MAL-style names). */
export interface TitleFields {
  title: string | null | undefined;
  title_english?: string | null;
  title_synonyms?: string[] | null;
}

// TikTok clips often have text overlays and color grading that reduce trace.moe similarity by 5–10%.
// Single frame needs good confidence; consensus across 2+ frames is more reliable.
export const MIN_SIMILARITY_SINGLE = 0.80;
export const MIN_SIMILARITY_CONSENSUS = 0.70;
/**
 * An anime seen on just one frame (no second frame, no text agreeing) is only
 * shown from here. Eval 2026-12-08: such answers at 81–86% were all wrong
 * (a live-action sketch, two edits whose anime never appeared in a frame);
 * the one right one scored 88.2–89.8%. Owner's call; revisit with more data.
 */
export const MIN_SIMILARITY_ONE_FRAME_ANSWER = 0.88;

/** Extract hashtag words from a TikTok video title, lowercased and stripped of punctuation. */
export function extractHashtags(title: string): Set<string> {
  const tags = new Set<string>();
  for (const match of title.matchAll(/#([a-zA-Z0-9_]+)/g)) {
    tags.add(match[1].toLowerCase().replace(/_/g, ""));
  }
  return tags;
}

/**
 * Returns true if any of the candidate title strings share a hashtag with the TikTok title.
 * Normalises by stripping spaces, punctuation, and lowercasing before comparing.
 */
export function titleMatchesHashtag(
  hashtags: Set<string>,
  ...candidateTitles: (string | null | undefined)[]
): boolean {
  if (hashtags.size === 0) return false;
  for (const candidate of candidateTitles) {
    if (!candidate) continue;
    const norm = candidate.toLowerCase().replace(/[^a-z0-9]/g, "");
    for (const tag of hashtags) {
      if (norm.includes(tag) || tag.includes(norm.slice(0, Math.max(tag.length - 2, 4)))) {
        return true;
      }
    }
  }
  return false;
}


export interface TraceMoeGroup {
  anilistId: number;
  results: TraceMoeResult[];
  avgSimilarity: number;
  /** Filename from the highest-similarity result (for logs). */
  bestFilename: string;
}

export function getBestMatches(
  allResults: TraceMoeResult[],
  minSingle = MIN_SIMILARITY_SINGLE,
  minConsensus = MIN_SIMILARITY_CONSENSUS
): TraceMoeGroup[] {
  const grouped = new Map<number, TraceMoeResult[]>();
  for (const result of allResults) {
    const existing = grouped.get(result.anilist) ?? [];
    existing.push(result);
    grouped.set(result.anilist, existing);
  }

  const groups: TraceMoeGroup[] = [];
  for (const [anilistId, results] of grouped.entries()) {
    const best = results.reduce((a, b) => (a.similarity > b.similarity ? a : b));
    const avgSimilarity = results.reduce((s, r) => s + r.similarity, 0) / results.length;

    const hasConsensus = results.length >= 2 && best.similarity >= minConsensus;
    const isConfident = best.similarity >= minSingle;
    if (!hasConsensus && !isConfident) continue;

    groups.push({ anilistId, results, avgSimilarity, bestFilename: best.filename });
  }

  return groups.sort((a, b) => b.avgSimilarity - a.avgSimilarity);
}


/** A trace.moe hit plus the moment it came from (video second, slide index, or -1 for a cover). */
export interface TaggedResult {
  result: TraceMoeResult;
  frame: number;
}

export interface VisualGroup extends TraceMoeGroup {
  /** Distinct moments on which this anime scored at least `minSingle`. */
  frameCount: number;
  best: TraceMoeResult;
}

/**
 * Open-search groups ranked by evidence: anime seen on more distinct moments
 * first, then by best hit. Not by average — trace.moe returns ~10 hits per
 * frame, so the right anime collects many weak hits that drag its average
 * below single-frame noise (eval 2026-12-03: Hyakkano on 2 frames at 88%/86%
 * was cut by `.slice(0, 3)` behind three one-off 85–87% hits).
 */
export function rankVisualGroups(
  tagged: TaggedResult[],
  minSingle = MIN_SIMILARITY_SINGLE,
  minConsensus = MIN_SIMILARITY_CONSENSUS
): VisualGroup[] {
  return getBestMatches(tagged.map((t) => t.result), minSingle, minConsensus)
    .map((group) => {
      const frames = new Set(
        tagged
          .filter((t) => t.result.anilist === group.anilistId && t.result.similarity >= minSingle)
          .map((t) => t.frame)
      );
      const best = group.results.reduce((a, b) => (a.similarity > b.similarity ? a : b));
      return { ...group, frameCount: frames.size, best };
    })
    .sort((a, b) => b.frameCount - a.frameCount || b.best.similarity - a.best.similarity);
}

/**
 * Generic TikTok hashtags that are NOT anime titles and must be skipped in
 * the hashtag-based MAL fallback to avoid false positives.
 */
export const GENERIC_TAGS = new Set([
  "anime", "edit", "fyp", "foryou", "foryoupage", "viral", "trending",
  "otaku", "manga", "tiktok", "animeedit", "animelover", "animetiktok",
  "amv", "shorts", "iceberg", "top", "best", "recommended", "recommendation",
  "underrated", "mustwatch", "watchlist", "tier", "tierlist", "clip", "clips",
]);

/**
 * Returns trace.moe matches that fell below the confidence thresholds
 * (50 %–80 % similarity band).  These are only surfaced when a TikTok hashtag
 * corroborates them — the visual + textual double-signal recovers the match.
 */
export function getLowConfidenceMatches(
  allResults: TraceMoeResult[],
  minSingle = MIN_SIMILARITY_SINGLE,
  minConsensus = MIN_SIMILARITY_CONSENSUS,
  absoluteMin = 0.45
): TraceMoeGroup[] {
  const grouped = new Map<number, TraceMoeResult[]>();
  for (const result of allResults) {
    const existing = grouped.get(result.anilist) ?? [];
    existing.push(result);
    grouped.set(result.anilist, existing);
  }

  const groups: TraceMoeGroup[] = [];
  for (const [anilistId, results] of grouped.entries()) {
    const best = results.reduce((a, b) => (a.similarity > b.similarity ? a : b));
    const avgSimilarity = results.reduce((s, r) => s + r.similarity, 0) / results.length;

    // Skip anything already accepted by getBestMatches at the effective thresholds
    const hasConsensus = results.length >= 2 && best.similarity >= minConsensus;
    const isConfident = best.similarity >= minSingle;
    if (hasConsensus || isConfident) continue;
    if (best.similarity < absoluteMin) continue;

    groups.push({ anilistId, results, avgSimilarity, bestFilename: best.filename });
  }

  return groups.sort((a, b) => b.avgSimilarity - a.avgSimilarity);
}

/**
 * Returns true when the candidate meaningfully overlaps the anime's titles.
 * Requires a distinctive word match — common adjectives like "cute" alone are not enough.
 */
export function titleOverlap(candidate: string, anime: TitleFields): boolean {
  const WEAK_WORDS = new Set([
    "cute", "pretty", "hot", "sexy", "beautiful", "funny", "sad", "good",
    "great", "best", "bad", "girl", "boy", "love", "dark", "blood", "new",
    "the", "and", "for", "with", "from", "this", "that", "she", "her", "him",
  ]);

  const words = candidate
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !WEAK_WORDS.has(w));

  if (words.length === 0) return false;

  const haystack = [
    anime.title,
    anime.title_english,
    ...(anime.title_synonyms ?? []),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ");

  // Prefer longer distinctive tokens; one weak adjective must never pass.
  const strong = words.filter((w) => w.length >= 4);
  const pool = strong.length > 0 ? strong : words;
  return pool.some((w) => haystack.includes(w));
}

/** Common Japanese particles that creators omit when smushing titles into hashtags. */
export const TITLE_PARTICLES = ["ga", "no", "wo", "wa", "to", "ni", "de", "mo", "ya", "of", "the"];

/**
 * Build MAL/AniList search queries for a concatenated hashtag.
 * e.g. "akamegakill" → "akame ga kill", "killblue" → "kill blue"
 */
export function hashtagSearchQueries(tag: string, allowSplits: boolean): string[] {
  if (!allowSplits || tag.length < 5) return [tag];

  const particleQueries: string[] = [];
  const splitQueries: string[] = [];
  const lower = tag.toLowerCase();

  // Particle re-insertion first: "akamegakill" → "akame ga kill"
  for (const particle of TITLE_PARTICLES) {
    let from = 2;
    while (from < lower.length - particle.length - 1) {
      const idx = lower.indexOf(particle, from);
      if (idx < 0) break;
      const before = tag.slice(0, idx);
      const after = tag.slice(idx + particle.length);
      if (before.length >= 2 && after.length >= 2) {
        particleQueries.push(`${before} ${particle} ${after}`);
      }
      from = idx + 1;
    }
  }

  // Single space splits: "killblue" → "kill blue"
  if (tag.length <= 16) {
    for (let i = 2; i <= tag.length - 2; i++) {
      splitQueries.push(`${tag.slice(0, i)} ${tag.slice(i)}`);
    }
  }

  return [...new Set([tag, ...particleQueries, ...splitQueries])];
}

