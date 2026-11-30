/**
 * In-memory index of compact anime titles → AniList/MAL ids, built by
 * scripts/build-title-index.mjs from anime-offline-database (ODbL) plus an
 * AniList top-up. Lets run-together hashtags ("#kaguyasama",
 * "#theworldsstrongestwitch") resolve without any AniList search.
 *
 * Loaded lazily on first use (~3 MB JSON, ~20k anime).
 */
import { readFileSync } from "node:fs";
import path from "node:path";

export interface IndexHit {
  anilistId: number;
  malId: number;
  /**
   * 3: exact compact title (optionally with a leading "the");
   * 2: the query is the start of a title (query ≥ 8);
   * 1: a title (≥ 6) is the start of the query ("tensuraedit" → "tensura").
   */
  score: 1 | 2 | 3;
  /** Length of the matched compact title — shorter usually means the first season. */
  titleLength: number;
}

interface Entry { anilistId: number; malId: number }

interface LoadedIndex {
  byKey: Map<string, Entry[]>;
  sortedKeys: string[];
}

let loaded: LoadedIndex | null | undefined;
let testOverride: LoadedIndex | "unavailable" | null = null;

const INDEX_PATH = path.join(process.cwd(), "data", "title-index.json");

function build(entries: [number, number, string][]): LoadedIndex {
  const byKey = new Map<string, Entry[]>();
  for (const [anilistId, malId, keys] of entries) {
    for (const key of keys.split("|")) {
      if (!key) continue;
      const list = byKey.get(key);
      if (list) list.push({ anilistId, malId });
      else byKey.set(key, [{ anilistId, malId }]);
    }
  }
  return { byKey, sortedKeys: [...byKey.keys()].sort() };
}

function load(): LoadedIndex | null {
  if (testOverride === "unavailable") return null;
  if (testOverride) return testOverride;
  if (loaded !== undefined) return loaded;
  try {
    const json = JSON.parse(readFileSync(INDEX_PATH, "utf8")) as { entries: [number, number, string][] };
    loaded = build(json.entries);
    console.log(`[title-index] loaded ${json.entries.length} anime, ${loaded.byKey.size} titles`);
  } catch (err) {
    console.warn("[title-index] not available — hashtags fall back to AniList search:", err instanceof Error ? err.message : err);
    loaded = null;
  }
  return loaded;
}

/**
 * Test hook: use these entries instead of data/title-index.json,
 * "unavailable" to simulate a missing index, or null for the real file.
 */
export function setTitleIndexForTests(entries: [number, number, string][] | "unavailable" | null) {
  testOverride = entries === "unavailable" ? "unavailable" : entries ? build(entries) : null;
}

/** First index in `sorted` whose value is ≥ `prefix`. */
function lowerBound(sorted: string[], prefix: string): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] < prefix) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Cap on titles scanned for a prefix match (very short prefixes match thousands). */
const MAX_PREFIX_SCAN = 400;
/** Minimum hashtag length for "a title starts with this hashtag" matches. */
const MIN_PREFIX_QUERY = 8;

/**
 * Every anime whose compact title matches `compactQuery`, best first
 * (score, then shortest title, then oldest AniList id). Null when the index
 * isn't available, so callers can fall back to AniList search.
 */
export function lookupCompactTitle(compactQuery: string, excludedMal: Set<number> = new Set()): IndexHit[] | null {
  const index = load();
  if (!index) return null;
  const q = compactQuery;
  if (q.length < 3) return [];
  const hits = new Map<number, IndexHit>();
  const add = (entries: Entry[] | undefined, score: 1 | 2 | 3, titleLength: number) => {
    for (const e of entries ?? []) {
      if (excludedMal.has(e.malId)) continue;
      const prev = hits.get(e.anilistId);
      if (!prev || score > prev.score || (score === prev.score && titleLength < prev.titleLength)) {
        hits.set(e.anilistId, { anilistId: e.anilistId, malId: e.malId, score, titleLength });
      }
    }
  };

  // Creators drop a leading "The" ("#exiledheavyknight" → "The Exiled Heavy Knight …").
  for (const variant of q.startsWith("the") ? [q] : [q, `the${q}`]) {
    add(index.byKey.get(variant), 3, variant.length);
    // "Title starts with the hashtag" only for 8+ chars: shorter tags are usually
    // character names ("#rimuru" would match a spin-off called "Rimuru …").
    if (q.length >= MIN_PREFIX_QUERY) {
      const start = lowerBound(index.sortedKeys, variant);
      for (let i = start; i < index.sortedKeys.length && i < start + MAX_PREFIX_SCAN; i++) {
        const key = index.sortedKeys[i];
        if (!key.startsWith(variant)) break;
        if (key !== variant) add(index.byKey.get(key), 2, key.length);
      }
    }
  }

  for (let len = q.length - 1; len >= 6; len--) {
    const key = q.slice(0, len);
    if (index.byKey.has(key)) add(index.byKey.get(key), 1, len);
  }

  return [...hits.values()].sort(
    (a, b) => b.score - a.score || a.titleLength - b.titleLength || a.anilistId - b.anilistId
  );
}
