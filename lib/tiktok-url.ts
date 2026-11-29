/**
 * Any subdomain of tiktok.com (www., m., vm., vt., none). Share links from the
 * TikTok app use vm./vt. short links depending on region, so all must pass.
 * The host must end exactly in "tiktok.com/" — "eviltiktok.com" or
 * "tiktok.com.evil.com" are rejected.
 */
export const TIKTOK_URL_REGEX = /^https?:\/\/([a-z0-9-]+\.)*tiktok\.com\/\S+$/i;

/** Find a TikTok URL inside shared text (caption + link, etc.). */
const TIKTOK_URL_IN_TEXT_REGEX =
  /https?:\/\/(?:[a-z0-9-]+\.)*tiktok\.com\/[^\s]+/i;

/** Hard cap so absurd inputs never reach upstream APIs. */
export const MAX_URL_LENGTH = 2048;

export function extractTikTokUrl(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH * 4) return null;

  if (TIKTOK_URL_REGEX.test(trimmed) && trimmed.length <= MAX_URL_LENGTH) return trimmed;

  const match = trimmed.match(TIKTOK_URL_IN_TEXT_REGEX);
  if (!match) return null;

  const url = match[0].replace(/[.,!?)\]]+$/, "");
  return url.length <= MAX_URL_LENGTH ? url : null;
}

/** Web Share Target / Shortcut opens with ?url=, ?text=, or ?title=. */
export function parseSharedTikTokUrl(params: URLSearchParams): string | null {
  for (const key of ["url", "text", "title"] as const) {
    const raw = params.get(key);
    if (!raw) continue;
    const found = extractTikTokUrl(raw);
    if (found) return found;
  }
  return null;
}

/** Validate a URL sent to the API: must be a TikTok URL within the length cap. */
export function isValidTikTokUrl(input: unknown): input is string {
  return (
    typeof input === "string" &&
    input.trim().length > 0 &&
    input.trim().length <= MAX_URL_LENGTH &&
    TIKTOK_URL_REGEX.test(input.trim())
  );
}
