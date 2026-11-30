import { TtlCache } from "@/lib/result-cache";

const ANILIST_GRAPHQL_URL = "https://graphql.anilist.co";
/** Per-request limit so a slow AniList can't eat the identify deadline. */
const ANILIST_TIMEOUT_MS = 4_000;
/**
 * AniList allows ~30 requests/minute per IP (it was 90 before their "degraded"
 * mode). Stay under it; batch searches so one identify needs 1–3 requests.
 */
const MAX_REQUESTS_PER_MINUTE = Number(process.env.ANILIST_PER_MINUTE) || 25;
/** Wait at most this long for a free slot; otherwise give up (caller degrades). */
const MAX_WAIT_MS = 6_000;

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

// ── Rate limiting ───────────────────────────────────────────────────────────

const sentAt: number[] = [];

/** Sliding-window limiter shared by every request in this process. */
async function acquireSlot(): Promise<boolean> {
  const deadline = Date.now() + MAX_WAIT_MS;
  for (;;) {
    const now = Date.now();
    while (sentAt.length && now - sentAt[0] >= 60_000) sentAt.shift();
    if (sentAt.length < MAX_REQUESTS_PER_MINUTE) {
      sentAt.push(now);
      return true;
    }
    const waitMs = sentAt[0] + 60_000 - now;
    if (now + waitMs > deadline) {
      console.warn("[anilist] local rate limit reached — skipping lookup");
      return false;
    }
    await new Promise((r) => setTimeout(r, waitMs));
  }
}

// ── Caching ─────────────────────────────────────────────────────────────────

/** Answers are cached for an hour; failures are not cached. */
const pageCache = new TtlCache<AniListMedia[]>(3_000, 60 * 60_000);
const idCache = new TtlCache<AniListMedia | null>(3_000, 60 * 60_000);

/** Test hook. */
export function resetAniListState() {
  pageCache.clear();
  idCache.clear();
  sentAt.length = 0;
}

async function anilistQuery<T>(query: string, variables: Record<string, unknown>, retry = true): Promise<T | null> {
  if (!(await acquireSlot())) return null;
  try {
    const response = await fetch(ANILIST_GRAPHQL_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(ANILIST_TIMEOUT_MS),
    });
    if (!response.ok) {
      if (response.status === 429) {
        // The window may be shared (other processes, dev restarts): wait briefly and retry once.
        const retryAfterS = Number(response.headers.get("retry-after")) || 2;
        const willRetry = retry && retryAfterS <= 3;
        console.warn(`[anilist] rate limited (429)${willRetry ? " — retrying" : ""}`);
        if (willRetry) {
          await new Promise((r) => setTimeout(r, retryAfterS * 1000));
          return anilistQuery<T>(query, variables, false);
        }
      }
      return null;
    }
    const data = await response.json();
    return (data?.data as T) ?? null;
  } catch {
    return null;
  }
}

// ── Public API ──────────────────────────────────────────────────────────────

export interface SearchTerm {
  search: string;
  perPage: number;
}

const termKey = (t: SearchTerm) => `${t.perPage}|${t.search.toLowerCase()}`;

/**
 * Run many searches in ONE AniList request (GraphQL aliases). Returns results
 * in the same order as `terms`; a failed lookup yields `null` for that term.
 */
export async function searchMediaBatch(terms: SearchTerm[]): Promise<(AniListMedia[] | null)[]> {
  const out: (AniListMedia[] | null)[] = terms.map((t) => pageCache.get(termKey(t)) ?? null);
  const missing = [...new Set(terms.filter((_, i) => out[i] === null).map(termKey))];
  if (missing.length > 0) {
    const byKey = new Map(terms.map((t) => [termKey(t), t]));
    const variables: Record<string, string> = {};
    const decl: string[] = [];
    const parts: string[] = [];
    missing.forEach((key, i) => {
      const t = byKey.get(key)!;
      variables[`s${i}`] = t.search;
      decl.push(`$s${i}: String`);
      parts.push(`t${i}: Page(perPage: ${Math.min(Math.max(t.perPage, 1), 50)}) { media(search: $s${i}, type: ANIME) { ${MEDIA_FIELDS} } }`);
    });
    const data = await anilistQuery<Record<string, { media: AniListMedia[] } | null>>(
      `query (${decl.join(", ")}) { ${parts.join("\n")} }`,
      variables
    );
    if (data) {
      missing.forEach((key, i) => {
        const media = data[`t${i}`]?.media;
        if (media) pageCache.set(key, media);
      });
    }
    terms.forEach((t, i) => {
      if (out[i] === null) out[i] = pageCache.get(termKey(t)) ?? null;
    });
  }
  return out;
}

/** Several AniList matches for one search term. */
export async function searchMediaPage(search: string, perPage = 20): Promise<AniListMedia[]> {
  return (await searchMediaBatch([{ search, perPage }]))[0] ?? [];
}

/** Best single AniList match for a title. */
export async function searchMediaByTitle(title: string): Promise<AniListMedia | null> {
  return (await searchMediaPage(title, 1))[0] ?? null;
}

/** Look up several AniList ids (trace.moe hits) in one request. */
export async function getMediaByIds(ids: number[]): Promise<Map<number, AniListMedia>> {
  const result = new Map<number, AniListMedia>();
  const missing: number[] = [];
  for (const id of new Set(ids)) {
    const cached = idCache.get(String(id));
    if (cached) result.set(id, cached);
    else if (cached === undefined) missing.push(id);
  }
  if (missing.length > 0) {
    const data = await anilistQuery<{ Page: { media: AniListMedia[] } | null }>(
      `query ($ids: [Int]) { Page(perPage: 50) { media(id_in: $ids, type: ANIME) { ${MEDIA_FIELDS} } } }`,
      { ids: missing }
    );
    if (data?.Page) {
      for (const m of data.Page.media) {
        if (typeof m.id === "number") {
          idCache.set(String(m.id), m);
          result.set(m.id, m);
        }
      }
    }
  }
  return result;
}

export async function getMediaByAnilistId(anilistId: number): Promise<AniListMedia | null> {
  return (await getMediaByIds([anilistId])).get(anilistId) ?? null;
}
