import { TtlCache } from "@/lib/result-cache";

const ANILIST_GRAPHQL_URL = "https://graphql.anilist.co";
/** Per-request limit so a slow AniList can't eat the identify deadline. */
const ANILIST_TIMEOUT_MS = 4_000;

export interface AniListMedia {
  /** AniList id — also what trace.moe returns and filters on (`anilistID`). */
  id?: number;
  idMal: number | null;
  title: {
    romaji: string;
    english: string | null;
    native: string;
  };
  synonyms?: string[] | null;
  isAdult?: boolean | null;
  coverImage?: { large: string | null } | null;
  description?: string | null;
  episodes?: number | null;
  status?: string | null;
  averageScore?: number | null;
  season?: string | null;
  seasonYear?: number | null;
  genres?: string[] | null;
  studios?: { nodes: { name: string }[] } | null;
}

/** Everything a result card needs, so one AniList query is enough (no Jikan call). */
const MEDIA_FIELDS = `
  id
  idMal
  title { romaji english native }
  synonyms
  isAdult
  coverImage { large }
  description
  episodes
  status
  averageScore
  season
  seasonYear
  genres
  studios(isMain: true) { nodes { name } }
`;

/**
 * Answers are cached for an hour: AniList allows only ~30 requests/minute per IP,
 * and the same titles/hashtags come up again and again. Failures are not cached.
 */
const queryCache = new TtlCache<unknown>(2_000, 60 * 60_000);

/** Test hook. */
export function clearAniListCache() {
  queryCache.clear();
}

async function anilistQuery<T>(query: string, variables: Record<string, unknown>): Promise<T | null> {
  const key = JSON.stringify([query, variables]);
  const cached = queryCache.get(key);
  if (cached !== undefined) return cached as T;
  try {
    const response = await fetch(ANILIST_GRAPHQL_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(ANILIST_TIMEOUT_MS),
    });
    if (!response.ok) {
      if (response.status === 429) console.warn("[anilist] rate limited (429)");
      return null;
    }
    const data = await response.json();
    const value = (data?.data as T) ?? null;
    if (value !== null) queryCache.set(key, value);
    return value;
  } catch {
    return null;
  }
}

export async function getMediaByAnilistId(anilistId: number): Promise<AniListMedia | null> {
  const data = await anilistQuery<{ Media: AniListMedia | null }>(
    `query ($id: Int) { Media(id: $id, type: ANIME) { ${MEDIA_FIELDS} } }`,
    { id: anilistId }
  );
  return data?.Media ?? null;
}

/** Best single AniList match for a title. */
export async function searchMediaByTitle(title: string): Promise<AniListMedia | null> {
  const data = await anilistQuery<{ Media: AniListMedia | null }>(
    `query ($search: String) { Media(search: $search, type: ANIME) { ${MEDIA_FIELDS} } }`,
    { search: title }
  );
  return data?.Media ?? null;
}

/** Several AniList matches for a search term (used to resolve hashtags by prefix). */
export async function searchMediaPage(search: string, perPage = 25): Promise<AniListMedia[]> {
  const data = await anilistQuery<{ Page: { media: AniListMedia[] } | null }>(
    `query ($search: String, $perPage: Int) {
      Page(perPage: $perPage) { media(search: $search, type: ANIME) { ${MEDIA_FIELDS} } }
    }`,
    { search, perPage }
  );
  return data?.Page?.media ?? [];
}
