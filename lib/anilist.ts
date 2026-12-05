import { TtlCache } from "@/lib/result-cache";

const ANILIST_GRAPHQL_URL = "https://graphql.anilist.co";
/** Per-request limit so a slow AniList can't eat the identify deadline. */
const ANILIST_TIMEOUT_MS = 4_000;
/**
 * AniList allows ~30 points/minute per IP (it was 90 before their "degraded"
 * mode) and charges one point per top-level query — a batched request with
 * 8 aliased searches costs 8 (measured via X-RateLimit-Remaining). Batching
 * saves round trips, not budget, so the limiter counts searches.
 */
const MAX_SEARCHES_PER_MINUTE = Number(process.env.ANILIST_PER_MINUTE) || 28;
/**
 * Points only id lookups may use. A trace.moe match is useless without its
 * AniList record, and text searches (hashtags, comments) can otherwise empty
 * the window first — in the 2026-12-03 eval that threw away two 2-frame matches.
 */
const ID_LOOKUP_RESERVE = Math.min(4, MAX_SEARCHES_PER_MINUTE - 1);
/**
 * Points comment lookups may NOT use. Comments are the bulk of a search's
 * lookups (up to 4) and mostly noise; without this they could empty the window
 * so the next post's own hashtag was skipped (eval 2026-12-05, #8 → no answer).
 */
const NON_COMMENT_RESERVE = Math.min(8, Math.max(0, MAX_SEARCHES_PER_MINUTE - ID_LOOKUP_RESERVE - 1));

/** Who may use how much of the window: comments < creator text / AI < id lookups. */
export type LookupPriority = "low" | "normal" | "id";

function limitFor(priority: LookupPriority): number {
  if (priority === "id") return MAX_SEARCHES_PER_MINUTE;
  if (priority === "normal") return MAX_SEARCHES_PER_MINUTE - ID_LOOKUP_RESERVE;
  return MAX_SEARCHES_PER_MINUTE - ID_LOOKUP_RESERVE - NON_COMMENT_RESERVE;
}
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

/** One timestamp per search point spent in the last minute. */
const sentAt: number[] = [];

/**
 * Sliding-window limiter shared by every request in this process; `cost` = searches in the request.
 * Each priority may fill the window only up to its own limit (see limitFor).
 */
async function acquireSlot(cost = 1, priority: LookupPriority = "normal"): Promise<boolean> {
  const limit = limitFor(priority);
  const need = Math.min(Math.max(cost, 1), limit);
  const deadline = Date.now() + MAX_WAIT_MS;
  for (;;) {
    const now = Date.now();
    while (sentAt.length && now - sentAt[0] >= 60_000) sentAt.shift();
    if (sentAt.length + need <= limit) {
      for (let i = 0; i < need; i++) sentAt.push(now);
      return true;
    }
    // Wait until enough of the oldest points have left the window.
    const waitMs = sentAt[sentAt.length + need - limit - 1] + 60_000 - now;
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

/** @param cost - rate-limit points this request spends (one per top-level query). */
async function anilistQuery<T>(
  query: string,
  variables: Record<string, unknown>,
  cost = 1,
  retry = true,
  priority: LookupPriority = "normal"
): Promise<T | null> {
  if (!(await acquireSlot(cost, priority))) return null;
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
          return anilistQuery<T>(query, variables, cost, false, priority);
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
 * Run many searches in ONE AniList request (GraphQL aliases). Saves round
 * trips, not rate-limit points: each uncached search costs one. Returns results
 * in the same order as `terms`; a failed lookup yields `null` for that term.
 */
export async function searchMediaBatch(
  terms: SearchTerm[],
  { priority = "normal" }: { priority?: Exclude<LookupPriority, "id"> } = {}
): Promise<(AniListMedia[] | null)[]> {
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
      variables,
      missing.length,
      true,
      priority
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
      { ids: missing },
      1,
      true,
      "id"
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
