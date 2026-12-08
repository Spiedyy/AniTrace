/**
 * Resolve text candidates to AniList records. One AniList query returns the
 * AniList id (needed to verify with trace.moe), the MAL id, and every field a
 * result card shows — so the identify flow no longer depends on Jikan.
 */
import type { AnimeResult, MatchSource, SuggestionSource } from "@/types";
import { getMediaByIds, searchMediaBatch, type AniListMedia, type SearchTerm } from "@/lib/anilist";
import { titleOverlap } from "@/lib/matching";
import { lookupCompactTitle } from "@/lib/title-index";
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
 *   2: the hashtag is the first whole words of a title ("kaguyasama" → "Kaguya-sama: Love is War");
 *      it must end where a word ends: "#valorant" is not "Valoran Town"
 *   1: a title (6+ chars) starts the hashtag ("tensuraedit" → "TenSura")
 */
export function hashtagMatchScore(tag: string, media: AniListMedia): number {
  const t = compactTitle(tag);
  let best = 0;
  for (const title of allTitles(media)) {
    // "BEAT & MOTION" is hashtagged as #beatandmotion
    for (const variant of new Set([title, title.replace(/&/g, " and ")])) {
      const c = compactTitle(variant);
      if (!c) continue;
      if (c === t) return 3;
      if (t.length >= 6 && wordPrefixes(variant).has(t)) best = Math.max(best, 2);
      else if (c.length >= 6 && t.startsWith(c)) best = Math.max(best, 1);
    }
  }
  return best;
}

/**
 * Compact forms of a title's first 1, 2, 3 … words, also without a leading
 * "The" ("#exiledheavyknight" → "The Exiled Heavy Knight …").
 */
function wordPrefixes(title: string): Set<string> {
  const words = title.toLowerCase().normalize("NFKD").split(/[^a-z0-9]+/).filter(Boolean);
  const out = new Set<string>();
  for (const list of words[0] === "the" ? [words, words.slice(1)] : [words]) {
    let acc = "";
    for (const w of list) out.add((acc += w));
  }
  return out;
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

const WEAK_WORDS = new Set([
  "the", "and", "for", "with", "from", "this", "that", "anime", "season", "part", "movie",
  "love", "girl", "boy", "cute", "best", "good", "great", "really", "just", "like",
]);

/**
 * Strict match for free-text from comments and captions, where one shared word
 * is not enough ("a Nonsexual Yuri" must not become "Yuri Is My Job!",
 * "cover" not "Collar×Malice: deep cover"). Passes when:
 *  - the text contains a whole title, or a title contains the whole text
 *    (compact, 6+ chars: "Spare Me Great Lord Season 3" ⊃ "Spare Me, Great Lord!"), or
 *  - at least two distinctive words (4+ letters) of the text appear in one title.
 */
export function strongTitleMatch(text: string, media: AniListMedia): boolean {
  const t = compactTitle(text);
  const titles = allTitles(media);
  for (const title of titles) {
    const c = compactTitle(title);
    if (c.length >= 6 && t.includes(c)) return true;
    if (t.length >= 6 && c.includes(t)) return true;
  }
  const toWords = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9\s]/g, " ");
  const words = [...new Set(toWords(text).split(/\s+/).filter((w) => w.length >= 4 && !WEAK_WORDS.has(w)))];
  return titles.some((title) => {
    const haystack = ` ${toWords(title)} `;
    return words.filter((w) => haystack.includes(` ${w}`)).length >= 2;
  });
}

function titleMatch(
  text: string,
  page: AniListMedia[] | null,
  excluded: Set<number>,
  strict: boolean
): ResolvedMedia | null {
  const media = page?.[0];
  if (!isUsable(media) || excluded.has(media.idMal)) return null;
  if (strict) return strongTitleMatch(text, media) ? media : null;
  const overlaps = titleOverlap(text, {
    title: media.title.romaji,
    title_english: media.title.english,
    title_synonyms: media.synonyms ?? [],
  });
  return overlaps ? media : null;
}

/** Comments and caption prose are noisy; AI and slide text name real titles. */
const isNoisySource = (c: TextCandidate) => c.source === "comments" || c.source === "caption";

/** Hashtags that get first-word guesses when the raw tag finds nothing (each guess round costs 1 point per tag). */
export const MAX_PREFIX_HASHTAGS = 2;

/**
 * Step 1: the local title index (no AniList searches). Hashtags take the best
 * compact-title match; captions/comments only an exact title. One AniList
 * request (a single Page query by id, 1 point) then fetches the card data.
 * Fills `found`; returns false when the index is unavailable.
 */
async function resolveFromIndex(
  candidates: TextCandidate[],
  excluded: Set<number>,
  found: Map<TextCandidate, ResolvedMedia>
): Promise<boolean> {
  const wanted = new Map<TextCandidate, { id: number; score: number }>();
  for (const c of candidates) {
    const hits = lookupCompactTitle(compactTitle(c.hashtag ?? c.text), excluded);
    if (hits === null) return false; // index unavailable → caller uses AniList search
    const best = c.hashtag ? hits[0] : hits.find((h) => h.score === 3);
    if (best) wanted.set(c, { id: best.anilistId, score: best.score });
  }
  if (wanted.size === 0) return true;
  const media = await getMediaByIds([...new Set([...wanted.values()].map((w) => w.id))]);
  for (const [c, { id, score }] of wanted) {
    const m = media.get(id);
    if (!isUsable(m) || excluded.has(m.idMal)) continue;
    // The index stores squashed titles, so "the hashtag starts a title" can end
    // mid-word ("#valorant" → "valorantown" = "Valoran Town"). Check the word
    // boundary on the real titles before trusting it.
    if (score === 2 && c.hashtag && hashtagMatchScore(c.hashtag, m) < 2) continue;
    found.set(c, m);
  }
  return true;
}

/**
 * Resolve candidates with as few AniList searches as possible (AniList allows
 * ~30 searches/minute per IP, even when batched):
 *   index  — every hashtag and exact title via the local title index;
 *            hashtags the index doesn't know are usually character names, so
 *            they are not searched on AniList while the index is available;
 *   round 0 — remaining titles (and, without an index, raw hashtags) in one batch;
 *   rounds 1–3 — only without an index: first-word guesses for up to two
 *   unmatched hashtags ("ousamagame" → "ousama", then "ousam", "ousa").
 * Keeps priority order and drops duplicate anime.
 */
export async function resolveCandidates(
  candidates: TextCandidate[],
  excluded: Set<number>
): Promise<ResolvedCandidate[]> {
  if (candidates.length === 0) return [];
  const found = new Map<TextCandidate, ResolvedMedia>();
  const search = (terms: SearchTerm[], priority: "low" | "normal" = "normal") =>
    terms.length === 0
      ? Promise.resolve([] as (AniListMedia[] | null)[])
      : searchMediaBatch(terms, { priority }).catch(() => terms.map((): AniListMedia[] | null => null));
  const termFor = (c: TextCandidate): SearchTerm =>
    c.hashtag ? { search: c.hashtag, perPage: 10 } : { search: c.text, perPage: 1 };
  const apply = (list: TextCandidate[], pages: (AniListMedia[] | null)[]) =>
    list.forEach((c, i) => {
      const media = c.hashtag
        ? bestHashtagMatch(c.hashtag, pages[i] ?? [], excluded)
        : titleMatch(c.text, pages[i], excluded, isNoisySource(c));
      if (media) found.set(c, media);
    });

  const indexed = await resolveFromIndex(candidates, excluded, found);

  // Comments are looked up at low priority: under load they are skipped
  // before the creator's own hashtags/caption (see anilist.ts limitFor).
  const rest = candidates.filter((c) => !found.has(c) && !(indexed && c.hashtag));
  const fromComments = rest.filter((c) => c.source === "comments");
  const fromCreator = rest.filter((c) => c.source !== "comments");
  const [creatorPages, commentPages] = await Promise.all([
    search(fromCreator.map(termFor)),
    search(fromComments.map(termFor), "low"),
  ]);
  apply(fromCreator, creatorPages);
  apply(fromComments, commentPages);

  const guessable = indexed
    ? []
    : candidates.filter((c) => c.hashtag && !found.has(c)).slice(0, MAX_PREFIX_HASHTAGS);
  for (let round = 0; round < 3; round++) {
    const pending = guessable
      .filter((c) => !found.has(c))
      .map((c) => ({ c, prefix: hashtagPrefixes(c.hashtag!)[round] }))
      .filter((x): x is { c: TextCandidate; prefix: string } => !!x.prefix);
    if (pending.length === 0) break;
    const guessPages = await search(pending.map((x) => ({ search: x.prefix, perPage: 20 })));
    pending.forEach((x, i) => {
      const media = bestHashtagMatch(x.c.hashtag!, guessPages[i] ?? [], excluded);
      if (media) found.set(x.c, media);
    });
  }

  const resolved = candidates
    .filter((c) => found.has(c))
    .map((c) => ({ candidate: c, media: found.get(c)! }))
    .sort((a, b) => a.candidate.priority - b.candidate.priority);
  const seen = new Set<number>();
  return resolved.filter((r) => (seen.has(r.media.id) ? false : (seen.add(r.media.id), true)));
}

export async function resolveHashtag(tag: string, excluded: Set<number>): Promise<ResolvedMedia | null> {
  const [r] = await resolveCandidates([{ text: tag, hashtag: tag, source: "hashtag", priority: 0 }], excluded);
  return r?.media ?? null;
}

/** Resolve a free-text title (caption, comment, AI answer). Requires a real title overlap. */
export async function resolveTitle(text: string, excluded: Set<number>): Promise<ResolvedMedia | null> {
  const [r] = await resolveCandidates([{ text, source: "ai", priority: 0 }], excluded);
  return r?.media ?? null;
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
