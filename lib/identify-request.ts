import type { IdentifyResponse } from "@/types";
import { isValidTikTokUrl } from "@/lib/tiktok-url";

export const MAX_EXCLUDE_IDS = 50;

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

/** Parse + validate the /api/identify body. Returns an error Response on bad input. */
export async function parseIdentifyRequest(
  request: Request
): Promise<{ url: string; excludeMalIds: number[] } | Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse(400, "Invalid request body");
  }
  if (!body || typeof body !== "object") return errorResponse(400, "Invalid request body");

  const { url, excludeMalIds: rawExclude } = body as { url?: unknown; excludeMalIds?: unknown };
  if (!url || typeof url !== "string") return errorResponse(400, "URL is required");
  if (!isValidTikTokUrl(url)) return errorResponse(400, "Please provide a valid TikTok URL");

  const excludeMalIds = Array.isArray(rawExclude)
    ? rawExclude
        .filter((n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0)
        .slice(0, MAX_EXCLUDE_IDS)
    : [];

  return { url: url.trim(), excludeMalIds };
}
