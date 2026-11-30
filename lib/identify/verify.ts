/**
 * Confirm a text candidate against the video: a trace.moe search restricted to
 * that one anime (`anilistID` filter). The similarity it returns is real and is
 * what the user sees as "% match".
 */
import type { SuggestionSource, TraceMoeResponse } from "@/types";
import type { ExtractedFrame } from "@/lib/frame-extractor";
import type { SearchOptions } from "@/lib/tracemoe";
import { bytesFromDataUrl } from "@/lib/image-bytes";

/** A restricted search at or above this counts as "the video shows this anime". */
export const VERIFY_MIN_SIMILARITY = 0.85;

/**
 * How sure the restricted search must be, by who suggested the title.
 * Creators' hashtags/captions are usually right, but edits (zoom, filters,
 * text) lower the measured similarity — King's Game measured 67% on a correct
 * edit. Comments are often junk, so they need two agreeing frames.
 */
export const VERIFY_RULES: Record<SuggestionSource, { minSimilarity: number; requireAll: boolean }> = {
  hashtag: { minSimilarity: 0.8, requireAll: false },
  caption: { minSimilarity: 0.8, requireAll: false },
  slide: { minSimilarity: 0.8, requireAll: false },
  ai: { minSimilarity: VERIFY_MIN_SIMILARITY, requireAll: false },
  comments: { minSimilarity: VERIFY_MIN_SIMILARITY, requireAll: true },
};
/** trace.moe searches spent per candidate (stops early on a hit). */
export const VERIFY_FRAMES_PER_CANDIDATE = 2;
/** Full frames smaller than this are near-blank (fades, black frames) and match anything. */
export const MIN_FULL_FRAME_BYTES = 12_000;
/** Same for crops (band, corners): a 4–5 KB crop matched random anime at 96–99%. */
export const MIN_CROP_FRAME_BYTES = 9_000;

export function isNearBlank(variant: string, byteLength: number): boolean {
  return byteLength < (variant === "full" ? MIN_FULL_FRAME_BYTES : MIN_CROP_FRAME_BYTES);
}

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
 * The frames most likely to show clean anime footage: the middle 16:9 band and
 * the full frame, most detailed (largest JPEG) first, alternating, one per
 * timestamp. Near-blank frames are never used. Falls back to any variant.
 */
export function pickVerifyFrames(frames: ExtractedFrame[], count = VERIFY_FRAMES_PER_CANDIDATE): FrameBytes[] {
  const decoded: FrameBytes[] = [];
  for (const f of frames) {
    const bytes = bytesFromDataUrl(f.base64);
    if (bytes && !isNearBlank(f.variant, bytes.length)) {
      decoded.push({ bytes, timestampSec: f.timestampSec, variant: f.variant });
    }
  }
  const bySize = (v: string) =>
    decoded.filter((f) => f.variant === v).sort((a, b) => b.bytes.length - a.bytes.length);
  const band = bySize("band");
  const full = bySize("full");
  const interleaved: FrameBytes[] = [];
  for (let i = 0; i < Math.max(band.length, full.length); i++) {
    if (band[i]) interleaved.push(band[i]);
    if (full[i]) interleaved.push(full[i]);
  }
  const pool = interleaved.length > 0 ? interleaved : [...decoded].sort((a, b) => b.bytes.length - a.bytes.length);
  const picked: FrameBytes[] = [];
  const usedTimestamps = new Set<number>();
  for (const f of pool) {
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

/**
 * @param requireAll - every frame must reach `minSimilarity` (agreement), not just one.
 */
export async function verifyCandidate(
  anilistId: number,
  frames: FrameBytes[],
  search: SearchFn,
  { minSimilarity = VERIFY_MIN_SIMILARITY, requireAll = false } = {}
): Promise<VerifyOutcome> {
  let best: { similarity: number; episode: number | string | null } | null = null;
  let searches = 0;
  let passedFrames = 0;
  for (const frame of frames) {
    try {
      searches++;
      const res = await search(frame.bytes, "image/jpeg", { anilistId });
      let frameBest = 0;
      for (const r of res.result ?? []) {
        if (r.anilist !== anilistId) continue; // defensive: the filter should guarantee this
        frameBest = Math.max(frameBest, r.similarity);
        if (!best || r.similarity > best.similarity) best = { similarity: r.similarity, episode: r.episode };
      }
      if (frameBest >= minSimilarity) passedFrames++;
      else if (requireAll) break; // one disagreeing frame is enough to reject
      if (!requireAll && passedFrames > 0) break;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes(": 402")) {
        return { verified: false, similarity: best?.similarity ?? null, episode: best?.episode ?? null, searches, quotaDepleted: true };
      }
    }
  }
  const verified = requireAll ? frames.length > 0 && passedFrames === frames.length : passedFrames > 0;
  return {
    verified,
    similarity: best?.similarity ?? null,
    episode: best?.episode ?? null,
    searches,
    quotaDepleted: false,
  };
}
