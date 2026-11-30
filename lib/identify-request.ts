import type { IdentifyResponse } from "@/types";
import { isValidTikTokUrl } from "@/lib/tiktok-url";
import { isSafeRemoteUrl } from "@/lib/safe-url";
import type { PrefetchedComment, PrefetchedPost } from "@/lib/tikwm-browser";

export const MAX_EXCLUDE_IDS = 50;
/** The body carries at most a caption, ~35 slide URLs and 60 short comments. */
export const MAX_BODY_BYTES = 200_000;

export function errorResponse(
  status: number,
  error: string,
  headers?: Record<string, string>
): Response {
  return Response.json(
    { success: false, results: [], error } satisfies IdentifyResponse,
    { status, headers }
  );
}

/**
 * Hosts a browser-prefetched post may point the server at (cover, slides,
 * video). Anything else is dropped: the data comes from the user's browser and
 * could be forged to make the server fetch arbitrary URLs.
 */
const MEDIA_HOST_SUFFIXES = [
  "tiktokcdn.com", "tiktokcdn-us.com", "tiktokcdn-eu.com", "tiktokv.com", "tiktokv.us",
  "tiktokv.eu", "byteoversea.com", "ibyteimg.com", "ibytedtos.com", "muscdn.com", "tikwm.com",
];

export function isAllowedMediaUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || !isSafeRemoteUrl(raw)) return false;
  const host = new URL(raw).hostname.toLowerCase();
  return MEDIA_HOST_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : undefined);
const media = (v: unknown) => (isAllowedMediaUrl(v) ? v : null);

/** Validate a browser-prefetched TikWM post. Invalid fields are dropped; never throws. */
export function parsePrefetched(raw: unknown): PrefetchedPost | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const title = str(r.title, 4_000);
  if (title === undefined) return undefined;
  const id = typeof r.id === "string" && /^\d{1,30}$/.test(r.id) ? r.id : undefined;
  const duration = typeof r.duration === "number" && r.duration > 0 && r.duration < 3_600 ? r.duration : undefined;
  const images = Array.isArray(r.images) ? r.images.filter(isAllowedMediaUrl).slice(0, 35) : null;
  const comments: PrefetchedComment[] = Array.isArray(r.comments)
    ? r.comments.slice(0, 60).flatMap((c) => {
        if (!c || typeof c !== "object") return [];
        const o = c as Record<string, unknown>;
        const text = str(o.text, 300);
        if (!text) return [];
        const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
        return [{ id: str(o.id, 40) ?? "", text, likes: num(o.likes), replyCount: num(o.replyCount) }];
      })
    : [];
  return {
    id,
    title,
    duration,
    images: images && images.length > 0 ? images : null,
    play: media(r.play),
    hdplay: media(r.hdplay),
    wmplay: media(r.wmplay),
    cover: media(r.cover),
    origin_cover: media(r.origin_cover),
    comments,
  };
}

/** Parse + validate the /api/identify body. Returns an error Response on bad input. */
export async function parseIdentifyRequest(
  request: Request
): Promise<{ url: string; excludeMalIds: number[]; prefetched?: PrefetchedPost } | Response> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) return errorResponse(413, "Request too large");
  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return errorResponse(413, "Request too large");
    body = JSON.parse(text);
  } catch {
    return errorResponse(400, "Invalid request body");
  }
  if (!body || typeof body !== "object") return errorResponse(400, "Invalid request body");

  const { url, excludeMalIds: rawExclude, prefetched: rawPrefetched } = body as {
    url?: unknown;
    excludeMalIds?: unknown;
    prefetched?: unknown;
  };
  if (!url || typeof url !== "string") return errorResponse(400, "URL is required");
  if (!isValidTikTokUrl(url)) return errorResponse(400, "Please provide a valid TikTok URL");

  const excludeMalIds = Array.isArray(rawExclude)
    ? rawExclude
        .filter((n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0)
        .slice(0, MAX_EXCLUDE_IDS)
    : [];

  return { url: url.trim(), excludeMalIds, prefetched: parsePrefetched(rawPrefetched) };
}
