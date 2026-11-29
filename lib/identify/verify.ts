/**
 * Confirm a text candidate against the video: a trace.moe search restricted to
 * that one anime (`anilistID` filter). The similarity it returns is real and is
 * what the user sees as "% match".
 */
import type { TraceMoeResponse } from "@/types";
import type { ExtractedFrame } from "@/lib/frame-extractor";
import type { SearchOptions } from "@/lib/tracemoe";
import { bytesFromDataUrl } from "@/lib/image-bytes";

/** A restricted search at or above this counts as "the video shows this anime". */
export const VERIFY_MIN_SIMILARITY = 0.85;
/** trace.moe searches spent per candidate (stops early on a hit). */
export const VERIFY_FRAMES_PER_CANDIDATE = 2;
/** Full frames smaller than this are near-blank (fades, black frames) and match anything. */
export const MIN_FULL_FRAME_BYTES = 12_000;

export type SearchFn = (
  bytes: Uint8Array,
  mimeType: string,
  options?: SearchOptions
) => Promise<TraceMoeResponse>;

export interface FrameBytes {
  bytes: Uint8Array;
  timestampSec: number;
  variant: string;
}

/**
 * The frames most likely to show clean anime footage: full frames with the most
 * detail (largest JPEG), one per timestamp. Falls back to any variant.
 */
export function pickVerifyFrames(frames: ExtractedFrame[], count = VERIFY_FRAMES_PER_CANDIDATE): FrameBytes[] {
  const decoded: FrameBytes[] = [];
  for (const f of frames) {
    const bytes = bytesFromDataUrl(f.base64);
    if (bytes) decoded.push({ bytes, timestampSec: f.timestampSec, variant: f.variant });
  }
  const full = decoded.filter((f) => f.variant === "full" && f.bytes.length >= MIN_FULL_FRAME_BYTES);
  const pool = full.length > 0 ? full : decoded;
  const picked: FrameBytes[] = [];
  const usedTimestamps = new Set<number>();
  for (const f of [...pool].sort((a, b) => b.bytes.length - a.bytes.length)) {
    const ts = Math.round(f.timestampSec);
    if (usedTimestamps.has(ts)) continue;
    usedTimestamps.add(ts);
    picked.push(f);
    if (picked.length >= count) break;
  }
  return picked;
}

export interface VerifyOutcome {
  verified: boolean;
  /** Best measured similarity for this anime, or null if trace.moe returned nothing. */
  similarity: number | null;
  episode: number | string | null;
  searches: number;
  quotaDepleted: boolean;
}

export async function verifyCandidate(
  anilistId: number,
  frames: FrameBytes[],
  search: SearchFn,
  minSimilarity = VERIFY_MIN_SIMILARITY
): Promise<VerifyOutcome> {
  let best: { similarity: number; episode: number | string | null } | null = null;
  let searches = 0;
  for (const frame of frames) {
    try {
      searches++;
      const res = await search(frame.bytes, "image/jpeg", { anilistId });
      for (const r of res.result ?? []) {
        if (r.anilist !== anilistId) continue; // defensive: the filter should guarantee this
        if (!best || r.similarity > best.similarity) best = { similarity: r.similarity, episode: r.episode };
      }
      if (best && best.similarity >= minSimilarity) break;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes(": 402")) {
        return { verified: false, similarity: best?.similarity ?? null, episode: best?.episode ?? null, searches, quotaDepleted: true };
      }
    }
  }
  return {
    verified: !!best && best.similarity >= minSimilarity,
    similarity: best?.similarity ?? null,
    episode: best?.episode ?? null,
    searches,
    quotaDepleted: false,
  };
}
