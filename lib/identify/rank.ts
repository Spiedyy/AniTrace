/**
 * Ranking: confirmed matches first, guesses last, and never a made-up "% match".
 *
 * Tiers (lower = shown first):
 *   0  confirmed — a text/AI suggestion verified against the video, or an open
 *      visual match seen on 2+ frames / corroborated by a text suggestion
 *   1  unconfirmed suggestion from the creator (hashtag, caption, slide text) or the AI
 *   2  open visual match on a single frame (measured, but often a false hit on edits)
 *   3  unconfirmed comment suggestion — only shown when nothing else was found
 */
import type { AnimeResult } from "@/types";

export interface RankedEntry {
  result: AnimeResult;
  tier: 0 | 1 | 2 | 3;
  /** Candidate priority (lower first) — tiebreak for unmeasured suggestions. */
  priority?: number;
}

export function suggestionTier(source: AnimeResult["suggestedBy"]): 1 | 3 {
  return source === "comments" ? 3 : 1;
}

export function rankResults(entries: RankedEntry[], max: number): AnimeResult[] {
  // One entry per anime: keep the best tier (then highest similarity).
  const byMal = new Map<number, RankedEntry>();
  for (const e of entries) {
    const prev = byMal.get(e.result.malId);
    if (!prev || compare(e, prev) < 0) byMal.set(e.result.malId, e);
  }
  let list = [...byMal.values()].sort(compare);
  if (list.some((e) => e.tier < 3)) list = list.filter((e) => e.tier < 3);
  return list.slice(0, max).map((e) => e.result);
}

function compare(a: RankedEntry, b: RankedEntry): number {
  if (a.tier !== b.tier) return a.tier - b.tier;
  const sa = a.result.similarity ?? -1;
  const sb = b.result.similarity ?? -1;
  if (sa !== sb) return sb - sa;
  return (a.priority ?? 99) - (b.priority ?? 99);
}
