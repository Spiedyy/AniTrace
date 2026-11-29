const JIKAN_BASE_URL = "https://api.jikan.moe/v4";

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type JikanAnime = Record<string, any>;

/** Strip filename noise and trailing punctuation that hurts MAL search. */
export function cleanSearchTitle(title: string): string {
  return title
    .replace(/\.mkv|\.mp4/gi, "")
    .replace(/ - \d+$/, "")
    .replace(/[!?]+$/g, "")
    .trim();
}

/** Per-request limit. Without it an unreachable Jikan hangs each call ~10 s+ per attempt. */
export const JIKAN_TIMEOUT_MS = Number(process.env.JIKAN_TIMEOUT_MS) || 4_000;
/** After this many failed calls in a row, skip Jikan for JIKAN_COOLDOWN_MS. */
const JIKAN_FAILURES_BEFORE_COOLDOWN = 3;
const JIKAN_COOLDOWN_MS = 60_000;

let consecutiveFailures = 0;
let unavailableUntil = 0;

/** Test hook: reset the circuit breaker. */
export function resetJikanCircuit() {
  consecutiveFailures = 0;
  unavailableUntil = 0;
}

function recordFailure() {
  consecutiveFailures++;
  if (consecutiveFailures >= JIKAN_FAILURES_BEFORE_COOLDOWN) {
    unavailableUntil = Date.now() + JIKAN_COOLDOWN_MS;
    console.warn(`[jikan] unreachable — skipping calls for ${JIKAN_COOLDOWN_MS / 1000}s`);
  }
}

async function jikanFetch(path: string, retries = 1): Promise<Response | null> {
  if (Date.now() < unavailableUntil) return null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), JIKAN_TIMEOUT_MS);
    try {
      const response = await fetch(`${JIKAN_BASE_URL}${path}`, { signal: controller.signal });
      // Retry transient MAL/Jikan outages and rate limits.
      if (response.status === 429 || response.status >= 500) {
        if (attempt < retries) {
          await sleep(500 * (attempt + 1));
          continue;
        }
        if (response.status >= 500) recordFailure();
        return null;
      }
      consecutiveFailures = 0;
      return response;
    } catch {
      // Network error or timeout.
      if (attempt < retries) {
        await sleep(400 * (attempt + 1));
        continue;
      }
      recordFailure();
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

export async function getAnimeById(malId: number): Promise<JikanAnime | null> {
  await sleep(350); // Respect 3 req/s rate limit
  const response = await jikanFetch(`/anime/${malId}/full`);
  if (!response?.ok) return null;
  try {
    const data = await response.json();
    return data.data ?? null;
  } catch {
    return null;
  }
}

export async function searchAnimeByTitle(title: string): Promise<JikanAnime | null> {
  await sleep(350);
  const cleanTitle = cleanSearchTitle(title);
  if (!cleanTitle) return null;

  const response = await jikanFetch(
    `/anime?q=${encodeURIComponent(cleanTitle)}&limit=5`
  );
  if (!response?.ok) return null;
  try {
    const data = await response.json();
    return data.data?.[0] ?? null;
  } catch {
    return null;
  }
}
