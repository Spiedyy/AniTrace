/**
 * Resolve text candidates to AniList records. One AniList query returns the
 * AniList id (needed to verify with trace.moe), the MAL id, and every field a
 * result card shows — so the identify flow no longer depends on Jikan.
 */
import type { AnimeResult, MatchSource, SuggestionSource } from "@/types";
import { searchMediaByTitle, searchMediaPage, type AniListMedia } from "@/lib/anilist";
import { titleOverlap } from "@/lib/matching";
import type { TextCandidate } from "@/lib/identify/candidates";

export interface ResolvedMedia extends AniListMedia {
  id: number;
  idMal: number;
}

export interface ResolvedCandidate {
  candidate: TextCandidate;
  media: ResolvedMedia;
}

export function compactTitle(s: string | null | undefined): string {
  return (s ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");
}

function allTitles(media: AniListMedia): string[] {
  return [media.title.romaji, media.title.english, ...(media.synonyms ?? [])].filter(
    (t): t is string => !!t
  );
}

function isUsable(media: AniListMedia | null | undefined): media is ResolvedMedia {
  return !!media && typeof media.id === "number" && !!media.idMal && !media.isAdult;
}

/**
 * Does a run-together hashtag name this anime? 0 = no, higher = better.
 *   3: exact ("kaguyasamaloveiswar")
 *   2: the hashtag is the start of a title ("kaguyasama" → "Kaguya-sama: Love is War")
 *   1: a title (6+ chars) starts the hashtag ("tensuraedit" → "TenSura")
 */
export function hashtagMatchScore(tag: string, media: AniListMedia): number {
  const t = compactTitle(tag);
  let best = 0;
  for (const title of allTitles(media)) {
    // "BEAT & MOTION" is hashtagged as #beatandmotion
    for (const c of new Set([compactTitle(title), compactTitle(title.replace(/&/g, " and "))])) {
      if (!c) continue;
      if (c === t) return 3;
      if (t.length >= 6 && c.startsWith(t)) best = Math.max(best, 2);
      else if (c.length >= 6 && t.startsWith(c)) best = Math.max(best, 1);
    }
  }
  return best;
}

/** First-word guesses for a run-together hashtag ("sparemegreatlord" → "sparem", "spare", "spar"). */
export function hashtagPrefixes(tag: string): string[] {
  const t = compactTitle(tag).replace(/^the(?=.{6,})/, "");
  return [...new Set([6, 5, 4].filter((n) => n <= t.length - 2).map((n) => t.slice(0, n)))];
}

function bestHashtagMatch(tag: string, list: AniListMedia[], excluded: Set<number>): ResolvedMedia | null {
  let best: { media: ResolvedMedia; score: number; len: number } | null = null;
  for (const media of list) {
    if (!isUsable(media) || excluded.has(media.idMal)) continue;
    const score = hashtagMatchScore(tag, media);
    if (score === 0) continue;
    // Prefer better score, then the shortest title (season 1 over sequels/specials),
    // then the older entry (lower AniList id) — "Love is War" vs "Love is War?" compact the same.
    const len = Math.min(...allTitles(media).map((x) => compactTitle(x).length));
    if (
      !best ||
      score > best.score ||
      (score === best.score && (len < best.len || (len === best.len && media.id < best.media.id)))
    ) {
      best = { media, score, len };
    }
  }
  return best?.media ?? null;
}

/**
 * Hashtags are written without spaces, which AniList search can't match
 * ("ousamagame" → nothing, "ousama" → King's Game). Search the raw tag, then
 * a few first-word prefixes, and keep a result whose compact title matches.
 */
export async function resolveHashtag(tag: string, excluded: Set<number>): Promise<ResolvedMedia | null> {
  for (const term of [tag, ...hashtagPrefixes(tag)]) {
    const media = bestHashtagMatch(tag, await searchMediaPage(term), excluded);
    if (media) return media;
  }
  return null;
}

/** Resolve a free-text title (caption, comment, AI answer). Requires a real title overlap. */
export async function resolveTitle(text: string, excluded: Set<number>): Promise<ResolvedMedia | null> {
  const media = await searchMediaByTitle(text);
  if (!isUsable(media) || excluded.has(media.idMal)) return null;
  const overlaps = titleOverlap(text, {
    title: media.title.romaji,
    title_english: media.title.english,
    title_synonyms: media.synonyms ?? [],
  });
  return overlaps ? media : null;
}

export async function resolveCandidate(
  candidate: TextCandidate,
  excluded: Set<number>
): Promise<ResolvedCandidate | null> {
  try {
    const media = candidate.hashtag
      ? await resolveHashtag(candidate.hashtag, excluded)
      : await resolveTitle(candidate.text, excluded);
    return media ? { candidate, media } : null;
  } catch {
    return null;
  }
}

/** Resolve all candidates in parallel; keeps priority order and drops duplicate anime. */
export async function resolveCandidates(
  candidates: TextCandidate[],
  excluded: Set<number>
): Promise<ResolvedCandidate[]> {
  const resolved = (await Promise.all(candidates.map((c) => resolveCandidate(c, excluded))))
    .filter((r): r is ResolvedCandidate => !!r)
    .sort((a, b) => a.candidate.priority - b.candidate.priority);
  const seen = new Set<number>();
  return resolved.filter((r) => (seen.has(r.media.id) ? false : (seen.add(r.media.id), true)));
}

export function mediaToAnimeResult(
  media: ResolvedMedia,
  match: {
    similarity: number | null;
    matchSource: MatchSource;
    episode?: number | string | null;
    suggestedBy?: SuggestionSource;
  }
): AnimeResult {
  const synopsis = (media.description ?? "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .trim();
  return {
    malId: media.idMal,
    title: media.title.english ?? media.title.romaji,
    titleEnglish: media.title.english ?? null,
    titleJapanese: media.title.native ?? null,
    imageUrl: media.coverImage?.large ?? "",
    synopsis,
    score: media.averageScore ? media.averageScore / 10 : 0,
    episodes: media.episodes ?? null,
    status: media.status ?? "Unknown",
    rating: "", // AniList has no MAL-style age rating; the card hides an empty one

    season: media.season?.toLowerCase() ?? null,
    year: media.seasonYear ?? null,
    genres: media.genres ?? [],
    studios: (media.studios?.nodes ?? []).map((s) => s.name),
    malUrl: `https://myanimelist.net/anime/${media.idMal}`,
    trailerUrl: null,
    similarity: match.similarity,
    matchSource: match.matchSource,
    ...(match.suggestedBy ? { suggestedBy: match.suggestedBy } : {}),
    matchedEpisode: match.episode ?? null,
  };
}

export { isUsable as isUsableMedia };
