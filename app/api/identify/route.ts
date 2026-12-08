import { NextRequest } from "next/server";
import { fetchTikTokVideo, toTikWMData, type TikWMData } from "@/lib/tikwm";
import type { PrefetchedPost } from "@/lib/tikwm-browser";
import { searchByBuffer } from "@/lib/tracemoe";
import { bytesFromDataUrl, isValidSearchImage } from "@/lib/image-bytes";
import { getMediaByIds } from "@/lib/anilist";
import { extractFrames, framesForAiIdentification, orderVideoSources, type ExtractedFrame } from "@/lib/frame-extractor";
import { identifyAnimeFromImages, readAnimeNamesFromSlide } from "@/lib/ai-identify";
import {
  fetchComments,
  extractNameCandidates, extractCandidatesFromComments,
  collectReplyCandidates,
  type TikComment,
  type TikCommentCandidate,
} from "@/lib/tiktok-comments";
import { extractTitleCandidates } from "@/lib/title-parser";
import type { TraceMoeResult, IdentifyResponse } from "@/types";
import { errorResponse, parseIdentifyRequest } from "@/lib/identify-request";
import { isSafeRemoteUrl } from "@/lib/safe-url";
import {
  MIN_SIMILARITY_SINGLE,
  MIN_SIMILARITY_CONSENSUS,
  MIN_SIMILARITY_ONE_FRAME_ANSWER,
  GENERIC_TAGS,
  extractHashtags,
  rankVisualGroups,
  type TaggedResult,
} from "@/lib/matching";
import {
  getClientIp,
  identifyGlobalLimiter,
  identifyPerIpLimiter,
  identifySlots,
} from "@/lib/rate-limit";
import { TtlCache, identifyCacheKey } from "@/lib/result-cache";
import { buildTextCandidates, normalizeHashtag, type TextCandidate } from "@/lib/identify/candidates";
import {
  hashtagMatchScore,
  isUsableMedia,
  mediaToAnimeResult,
  resolveCandidates,
  resolveTitle,
  type ResolvedCandidate,
  type ResolvedMedia,
} from "@/lib/identify/resolve";
import {
  VERIFY_FRAMES_PER_CANDIDATE,
  VERIFY_MIN_SIMILARITY,
  VERIFY_RULES,
  isNearBlank,
  pickVerifyFrames,
  verifyCandidate,
} from "@/lib/identify/verify";
import type { SuggestionSource } from "@/types";
import { rankResults, suggestionTier, type RankedEntry } from "@/lib/identify/rank";
import { traceMoeSearchesPerPost } from "@/lib/identify/limits";
import { NDJSON, type IdentifyEvent, type IdentifyStage, type StageEvent } from "@/lib/identify/stages";
import { userText } from "@/lib/log";

export const maxDuration = 60;

const IS_CONSTRAINED_HOST = !!(process.env.RENDER || process.env.ANITRACE_CONSTRAINED);
/**
 * Soft deadline for one search. Render: 60 s — measured 2026-11-30, a slow
 * TikTok CDN made one post spend 116 s on frames under the old 120 s limit.
 */
const IDENTIFY_DEADLINE_MS = process.env.VERCEL ? 55_000 : IS_CONSTRAINED_HOST ? 60_000 : 120_000;
/** Frame extraction gets at most this long; then the cover image stands in. */
const FRAME_BUDGET_MS = IS_CONSTRAINED_HOST ? 35_000 : 102_000;
const MAX_TRACE_MOE_SEARCHES = traceMoeSearchesPerPost();
/** How many text candidates get a restricted trace.moe check (each costs ≤2 searches). */
const MAX_VERIFY_CANDIDATES = 3;
const MAX_VIDEO_RESULTS = 3;
const MAX_SLIDESHOW_RESULTS = 12;

const EMPTY_MESSAGE =
  "Couldn't confidently identify an anime. The video may contain heavily edited content, text overlays, or non-anime footage.";

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  Referer: "https://www.tiktok.com/",
};

const pct = (s: number | null) => (s == null ? "—" : `${(s * 100).toFixed(1)}%`);

/** Successful responses are cached for an hour so repeat shares cost nothing. */
const identifyCache = new TtlCache<IdentifyResponse>(300, 60 * 60_000);

export async function POST(request: NextRequest): Promise<Response> {
  const parsed = await parseIdentifyRequest(request);
  if (parsed instanceof Response) return parsed;
  const { url, excludeMalIds, prefetched } = parsed;

  // Cache first: a hit is free, so it doesn't count against rate limits.
  const cacheKey = identifyCacheKey(url, excludeMalIds);
  const cached = identifyCache.get(cacheKey);
  if (cached) {
    console.log("[identify] Cache hit");
    return Response.json(cached);
  }

  const ip = getClientIp(request.headers);
  const perIp = identifyPerIpLimiter.check(`ip:${ip}`);
  if (!perIp.ok) {
    return errorResponse(429, "You've hit the search limit for now. Try again a bit later.", {
      "Retry-After": String(perIp.retryAfter),
    });
  }
  const global = identifyGlobalLimiter.check("global");
  if (!global.ok) {
    identifyPerIpLimiter.refund(`ip:${ip}`);
    return errorResponse(503, "AniTrace is very busy right now. Please try again in a few minutes.", {
      "Retry-After": String(global.retryAfter),
    });
  }

  const release = await identifySlots.acquire(15_000);
  if (!release) {
    identifyPerIpLimiter.refund(`ip:${ip}`);
    identifyGlobalLimiter.refund("global");
    return errorResponse(503, "AniTrace is busy right now. Please try again in a moment.", {
      "Retry-After": "10",
    });
  }

  const run = async (onStage?: (e: StageEvent) => void) => {
    try {
      const outcome = await runIdentify(url, excludeMalIds, request.signal, onStage, prefetched);
      // Only cache real answers — never transient failures or empty results, and
      // never answers built from browser-sent data (it could be forged and would
      // then be served to everyone sharing that TikTok link).
      if (
        outcome.status === 200 &&
        outcome.data.success &&
        outcome.data.results.length > 0 &&
        !outcome.fromBrowserData
      ) {
        const { debugImages: _omit, ...cacheable } = outcome.data;
        void _omit;
        identifyCache.set(cacheKey, cacheable);
      }
      return outcome;
    } finally {
      release();
    }
  };

  // The page asks for NDJSON to show real progress; everything else gets JSON.
  if (!(request.headers.get("accept") ?? "").includes(NDJSON)) {
    const { status, data } = await run();
    return Response.json(data, { status });
  }
  return streamIdentify(run);
}

/**
 * NDJSON stream: one {"type":"stage"} line per step, then one {"type":"result"}
 * line with the same body and status the JSON response would have had.
 */
function streamIdentify(
  run: (onStage: (e: StageEvent) => void) => Promise<{ status: number; data: IdentifyResponse }>
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: IdentifyEvent<IdentifyResponse>) => {
        try {
          controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
        } catch {
          /* client gone — the abort signal stops the work */
        }
      };
      send({ type: "stage", stage: "start" });
      const { status, data } = await run((e) => send(e));
      send({ type: "result", status, data });
      try {
        controller.close();
      } catch {
        /* already closed */
      }
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": `${NDJSON}; charset=utf-8`,
      "Cache-Control": "no-store",
      // Proxies (Render, nginx) must not buffer the stream.
      "X-Accel-Buffering": "no",
    },
  });
}

type IdentifyOutcome = { status: number; data: IdentifyResponse; fromBrowserData?: boolean };

/** Shared per-request state. */
interface IdentifyContext {
  tiktokUrl: string;
  video: TikWMData;
  hashtags: Set<string>;
  captionCandidates: string[];
  excluded: Set<number>;
  commentsPromise: Promise<TikCommentCandidate[]>;
  hasTime: (reserveMs?: number) => boolean;
  startedAt: number;
  /** Every image sent to trace.moe — kept only in development (memory on Render). */
  debugImages: string[];
  /** Fires when the client disconnects — stop spending quota and CPU. */
  signal?: AbortSignal;
  /** Progress reporting for the page (no-op for plain JSON requests). */
  stage: (stage: IdentifyStage, detail?: { current: number; total: number }) => void;
}

const IS_DEV = process.env.NODE_ENV === "development";

async function runIdentify(
  tiktokUrl: string,
  excludeMalIds: number[],
  signal?: AbortSignal,
  onStage?: (e: StageEvent) => void,
  prefetched?: PrefetchedPost
): Promise<IdentifyOutcome> {
  const stage = (s: IdentifyStage, detail?: { current: number; total: number }) =>
    onStage?.({ type: "stage", stage: s, ...detail });
  const startedAt = Date.now();
  // An aborted request (user closed the app) has no time left: every loop that
  // spends trace.moe quota or AniList calls checks this before the next step.
  const hasTime = (reserveMs = 0) =>
    !signal?.aborted && Date.now() - startedAt < IDENTIFY_DEADLINE_MS - reserveMs;
  signal?.addEventListener("abort", () => console.log("[identify] Client disconnected — stopping"), { once: true });

  try {
    let video: TikWMData;
    let fromBrowserData = false;
    stage("download");
    try {
      video = await fetchTikTokVideo(tiktokUrl.trim());
    } catch (err) {
      // TikWM's own reason (status / "msg") — no user content. Needed to tell
      // a private video from TikWM refusing this server (rate limit, IP block).
      const reason = (err instanceof Error ? err.message : String(err)).slice(0, 200);
      console.warn("[identify] TikWM failed:", reason);
      if (!prefetched) {
        return {
          status: 422,
          data: {
            success: false,
            results: [],
            error: "Could not download TikTok video. The video may be private or the URL is invalid.",
            reason,
          },
        };
      }
      // TikWM blocks Render (403) but not users' browsers: use the post the page
      // fetched itself. Validated in parsePrefetched (media URLs on TikTok/TikWM hosts only).
      video = toTikWMData(prefetched);
      fromBrowserData = true;
      console.log(`[identify] Using browser-fetched post (${prefetched.comments.length} comment(s))`);
    }

    const hashtags = extractHashtags(video.title);
    const isSlideshow = !!video.images?.length;
    const captionCandidates = extractTitleCandidates(video.title);
    console.log(`[identify] Caption ${userText(video.title)} | ${hashtags.size} hashtag(s)`);
    console.log(
      "[identify] TikWM ok — duration:", video.duration,
      "slideshow:", isSlideshow, isSlideshow ? `(${video.images!.length} slides)` : ""
    );

    const ctx: IdentifyContext = {
      tiktokUrl: tiktokUrl.trim(),
      video,
      hashtags,
      captionCandidates,
      // "Not this anime" feedback makes these invisible to the whole pipeline.
      excluded: new Set<number>(excludeMalIds),
      commentsPromise: fromBrowserData
        ? Promise.resolve(commentCandidatesFrom(prefetched!.comments))
        : loadCommentCandidates(tiktokUrl.trim()),
      hasTime,
      startedAt,
      debugImages: [],
      signal,
      stage,
    };

    const entries = isSlideshow ? await identifySlideshow(ctx) : await identifyVideo(ctx);
    const results = rankResults(entries, isSlideshow ? MAX_SLIDESHOW_RESULTS : MAX_VIDEO_RESULTS);
    console.log(
      `[identify] Done in ${Date.now() - startedAt}ms — ${results.length} result(s):`,
      results.map((r) => `${r.title} [${r.matchSource} ${pct(r.similarity)}]`)
    );

    stage("done");
    const devExtra = IS_DEV ? { debugImages: ctx.debugImages } : {};
    return {
      fromBrowserData,
      status: 200,
      data: {
        success: true,
        results,
        ...(results.length === 0 ? { error: EMPTY_MESSAGE } : {}),
        ...devExtra,
      },
    };
  } catch (err) {
    console.error("[identify] Unexpected error:", err);
    return {
      status: 500,
      data: { success: false, results: [], error: "An unexpected error occurred. Please try again." },
    };
  }
}

/** Candidates from comments the browser sent (no reply threads: one TikWM call per thread). */
function commentCandidatesFrom(comments: TikComment[]): TikCommentCandidate[] {
  const seen = new Set<string>();
  const merged: TikCommentCandidate[] = [];
  for (const c of [...extractNameCandidates(comments), ...extractCandidatesFromComments(comments)]) {
    const key = c.text.toLowerCase();
    if (!seen.has(key)) { seen.add(key); merged.push(c); }
  }
  console.log(`[identify] Comment candidates: ${merged.length} (from ${comments.length} browser-sent comments)`);
  return merged;
}

/** Comment-based title suggestions (name/sauce answers, replies, popular comments). */
async function loadCommentCandidates(tiktokUrl: string): Promise<TikCommentCandidate[]> {
  try {
    const comments = await fetchComments(tiktokUrl);
    const nameCandidates = extractNameCandidates(comments);
    const replyNameCandidates = await collectReplyCandidates(tiktokUrl, comments, 6);
    const heuristicCandidates = extractCandidatesFromComments(comments);
    const seen = new Set<string>();
    const merged: TikCommentCandidate[] = [];
    for (const c of [...nameCandidates, ...replyNameCandidates, ...heuristicCandidates]) {
      const key = c.text.toLowerCase();
      if (!seen.has(key)) { seen.add(key); merged.push(c); }
    }
    console.log(
      `[identify] Comment candidates: ${merged.length} (from ${comments.length} comments, ${replyNameCandidates.length} from replies)`
    );
    return merged;
  } catch {
    return [];
  }
}

/** Resolve caption/hashtag candidates now and comment candidates once comments arrive. */
async function resolveAllCandidates(ctx: IdentifyContext): Promise<ResolvedCandidate[]> {
  const early = resolveCandidates(
    buildTextCandidates({ hashtags: ctx.hashtags, captionCandidates: ctx.captionCandidates, comments: [] }),
    ctx.excluded
  );
  const late = ctx.commentsPromise.then((comments) =>
    resolveCandidates(buildTextCandidates({ hashtags: [], captionCandidates: [], comments }), ctx.excluded)
  );
  const all = [...(await early), ...(await late.catch(() => []))];
  const seen = new Set<number>();
  const out = all
    .sort((a, b) => a.candidate.priority - b.candidate.priority)
    .filter((r) => (seen.has(r.media.id) ? false : (seen.add(r.media.id), true)));
  console.log(
    "[identify] Resolved candidates:",
    out.map((r) => `${r.candidate.source}:${userText(r.candidate.text)} → ${r.media.title.english ?? r.media.title.romaji}`)
  );
  return out;
}

function unverifiedEntry(rc: ResolvedCandidate): RankedEntry {
  return {
    tier: suggestionTier(rc.candidate.source),
    priority: rc.candidate.priority,
    result: mediaToAnimeResult(rc.media, {
      similarity: null,
      matchSource: "text",
      suggestedBy: rc.candidate.source,
    }),
  };
}

/** Does one of the post's (non-generic) hashtags name this anime? */
function hashtagsName(hashtags: Set<string>, media: ResolvedMedia): boolean {
  for (const raw of hashtags) {
    const tag = normalizeHashtag(raw);
    if (GENERIC_TAGS.has(tag) || tag.length < 5) continue;
    if (hashtagMatchScore(tag, media) > 0) return true;
  }
  return false;
}

/** Distinct moments (video seconds, or slides) on which this anime scored at least `min`. */
function frameAgreement(tagged: TaggedResult[], anilistId: number, min: number): number {
  return new Set(tagged.filter((t) => t.result.anilist === anilistId && t.result.similarity >= min).map((t) => t.frame)).size;
}

/** An open-search hit we can trust: seen on 2+ frames, or matching a text suggestion. */
function hasStrongVisual(tagged: TaggedResult[], candidateIds: Set<number>): boolean {
  const ids = new Set(tagged.filter((t) => t.result.similarity >= MIN_SIMILARITY_SINGLE).map((t) => t.result.anilist));
  for (const id of ids) {
    if (candidateIds.has(id) || frameAgreement(tagged, id, MIN_SIMILARITY_SINGLE) >= 2) return true;
  }
  return false;
}

async function identifyVideo(ctx: IdentifyContext): Promise<RankedEntry[]> {
  const { video, hasTime } = ctx;
  const sources = orderVideoSources(video);

  // Frames download while the text candidates resolve.
  ctx.stage("frames");
  const frameDeadlineAt = ctx.startedAt + Math.min(FRAME_BUDGET_MS, IDENTIFY_DEADLINE_MS - 18_000);
  // The budget also cancels a download/ffmpeg run in progress (keeps frames so far),
  // so a slow TikTok CDN can't overrun it by a whole download timeout.
  /** Stops ffmpeg once the search has its answer — CPU other searches can use. */
  const stopFrames = new AbortController();
  const frameSignal = AbortSignal.any([
    ...(ctx.signal ? [ctx.signal] : []),
    AbortSignal.timeout(Math.max(1_000, frameDeadlineAt - Date.now())),
    stopFrames.signal,
  ]);
  // Crops arrive per moment (latest first) while ffmpeg works on the rest.
  const arrived: ExtractedFrame[] = [];
  let framesDone = false;
  let wake: (() => void) | null = null;
  const wakeUp = () => { const w = wake; wake = null; w?.(); };
  const framesPromise = extractFrames(
    sources[0], video.duration, sources.slice(1), frameDeadlineAt, frameSignal,
    (batch) => { arrived.push(...batch); wakeUp(); }
  )
    .catch((err) => { console.warn("[identify] Frame extraction error:", err); return [] as ExtractedFrame[]; })
    .finally(() => { framesDone = true; wakeUp(); });
  const resolved = await resolveAllCandidates(ctx);

  const entries: RankedEntry[] = [];
  let searchesLeft = MAX_TRACE_MOE_SEARCHES;
  let quotaDepleted = false;
  const tagged: TaggedResult[] = [];
  const candidateIds = new Set(resolved.map((r) => r.media.id));
  const searchedKeys = new Set<string>();
  const frameKey = (f: ExtractedFrame) => `${f.variant}@${f.timestampSec}`;
  let frameNo = 0;
  let strongVisual = false;

  /** One open trace.moe search; true when two moments agree (stop searching). */
  const searchFrame = async (f: ExtractedFrame): Promise<boolean> => {
    searchedKeys.add(frameKey(f));
    const n = ++frameNo;
    const { base64, variant, timestampSec } = f;
    const bytes = bytesFromDataUrl(base64);
    if (!bytes) return false;
    // Near-blank frames/crops (fades, black, tiny corners) match random anime at 95%+.
    if (isNearBlank(variant, bytes.length)) {
      console.log(`[identify] Frame ${n} ${variant}@${timestampSec.toFixed(1)}s skipped — near-blank (${bytes.length} B)`);
      return false;
    }
    try {
      searchesLeft--;
      const res = await searchByBuffer(bytes, "image/jpeg");
      // Tag by moment, not by crop: band + full of the same second are one sighting.
      for (const r of res.result ?? []) tagged.push({ result: r, frame: Math.round(timestampSec) });
      const top = (res.result ?? [])[0];
      console.log(
        `[identify] Frame ${n} ${variant}@${timestampSec.toFixed(1)}s (${Math.round(bytes.length / 1024)} KB):`,
        top ? `${pct(top.similarity)} ${top.filename}` : "no results"
      );
      if (hasStrongVisual(tagged, candidateIds)) {
        console.log(`[identify] Early exit — strong visual match after frame ${n}`);
        return true;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes(": 402")) {
        console.warn("[identify] trace.moe quota or concurrency limit reached (402)");
        quotaDepleted = true;
      } else {
        console.warn(`[identify] Frame ${n} search failed:`, msg);
      }
    }
    return false;
  };

  // Step 0 — no text suggestion to check first: search band crops as they come
  // out of ffmpeg. They arrive latest first, the same order the search below
  // uses, so this changes when frames are searched, not which. Render
  // (2026-12-03): 7.5 s of frames used to come before the first search.
  if (resolved.length === 0) {
    for (;;) {
      // Claude may be asked later; keep the searches its check needs (step 2).
      if (quotaDepleted || !hasTime() || searchesLeft <= VERIFY_FRAMES_PER_CANDIDATE) break;
      const next = arrived.find((f) => f.variant === "band" && !searchedKeys.has(frameKey(f)));
      if (next) {
        if (frameNo === 0) ctx.stage("visual");
        if (await searchFrame(next)) {
          strongVisual = true;
          stopFrames.abort();
          break;
        }
        continue;
      }
      if (framesDone) break;
      await new Promise<void>((r) => { wake = r; });
    }
  }

  const frames = await framesPromise;
  console.log(`[identify] Extracted frame variants: ${frames.length}${strongVisual ? " (stopped early)" : ""}`);
  if (IS_DEV) ctx.debugImages.push(...frames.map((f) => f.base64));

  // No video frames (e.g. the server can't download the video): the cover image
  // stands in for them — for checking suggestions, the open search and the AI.
  let cover: Awaited<ReturnType<typeof fetchImage>> = null;
  if (frames.length === 0) {
    for (const [label, url] of [["origin cover", video.originCoverUrl], ["cover", video.coverUrl]] as const) {
      if (!url || !hasTime()) continue;
      cover = await fetchImage(url, label);
      if (cover) break;
    }
    if (cover && IS_DEV) ctx.debugImages.push(cover.dataUrl);
    console.log(`[identify] No video frames — using the cover image: ${cover ? "yes" : "unavailable"}`);
  }
  const verifyFrames = frames.length > 0
    ? pickVerifyFrames(frames)
    : cover
      ? [{ bytes: cover.bytes, timestampSec: 0, variant: "cover" }]
      : [];
  /** Candidates whose restricted search found the anime but it didn't look like the video. */
  const contradicted = new Set<number>();

  const verify = async (media: ResolvedMedia, label: string, source: SuggestionSource) => {
    if (!verifyFrames.length || quotaDepleted || searchesLeft <= 0 || !hasTime(5_000)) return null;
    const rule = VERIFY_RULES[source];
    const outcome = await verifyCandidate(
      media.id,
      verifyFrames.slice(0, Math.min(VERIFY_FRAMES_PER_CANDIDATE, searchesLeft)),
      searchByBuffer,
      rule
    );
    searchesLeft -= outcome.searches;
    quotaDepleted ||= outcome.quotaDepleted;
    console.log(
      `[identify] Verify ${label} → ${media.title.english ?? media.title.romaji}: ` +
      `${pct(outcome.similarity)} ${outcome.verified ? "✓ confirmed" : "✗"}`
    );
    // Only doubtful sources can be contradicted. A creator's own hashtag/caption
    // stays a suggestion even when edits keep the measured similarity low.
    if (!outcome.verified && outcome.similarity != null && (source === "comments" || source === "ai")) {
      contradicted.add(media.id);
    }
    return outcome;
  };

  // Step 1 — text proposes, video confirms.
  if (resolved.length > 0 && verifyFrames.length > 0) ctx.stage("verify");
  for (const rc of resolved.slice(0, MAX_VERIFY_CANDIDATES)) {
    const outcome = await verify(rc.media, `${rc.candidate.source}:${userText(rc.candidate.text)}`, rc.candidate.source);
    if (outcome?.verified) {
      entries.push({
        tier: 0,
        result: mediaToAnimeResult(rc.media, {
          similarity: outcome.similarity,
          matchSource: "verified",
          episode: outcome.episode,
          suggestedBy: rc.candidate.source,
        }),
      });
      return entries; // confirmed — no need to spend more quota
    }
  }

  // Step 2 — open visual search, unless a candidate was already confirmed.
  let coverOnly = false;

  // Claude is only asked when no creator-written suggestion (hashtag/caption) is
  // waiting (step 4). Then keep enough searches to check its guess against the
  // video: in the 2026-12-03 eval the open search spent the whole cap, and two
  // unchecked "high confidence" guesses outranked measured visual matches.
  const creatorSuggestion = resolved.some(
    (r) => (r.candidate.source === "hashtag" || r.candidate.source === "caption") && !contradicted.has(r.media.id)
  );
  const keepForAiCheck = creatorSuggestion ? 0 : Math.min(VERIFY_FRAMES_PER_CANDIDATE, verifyFrames.length);

  if (frames.length > 0 && frameNo === 0) ctx.stage("visual");
  if (!strongVisual) {
    for (const f of frames) {
      if (quotaDepleted || !hasTime() || searchesLeft <= keepForAiCheck) break;
      if (searchedKeys.has(frameKey(f))) continue; // already searched in step 0
      if (await searchFrame(f)) break;
    }
  }

  // No frames at all (download failed) → search the cover image.
  if (frames.length === 0 && cover && !quotaDepleted && searchesLeft > 0 && hasTime()) {
    coverOnly = true;
    searchesLeft--;
    try {
      const res = await searchByBuffer(cover.bytes, cover.mimeType);
      console.log("[identify] (cover) trace.moe results:", res.result?.length ?? 0);
      for (const r of res.result ?? []) tagged.push({ result: r, frame: -1 });
    } catch (err) {
      console.warn("[identify] (cover) search failed:", err instanceof Error ? err.message : err);
    }
  }

  // Step 3 — turn visual groups into results with their measured similarity.
  // The cover image gets the same bar as a video frame. It used to accept
  // 47–60%, which turned noise into answers (owner's no-anime fixture
  // 2026-12-08: a live-action sketch → "Re:ZERO" at 54%).
  const minSingle = MIN_SIMILARITY_SINGLE;
  const groups = rankVisualGroups(tagged, minSingle, MIN_SIMILARITY_CONSENSUS).slice(0, 3);
  const groupMedia = groups.length > 0 && hasTime(2_000) ? await getMediaByIds(groups.map((g) => g.anilistId)) : new Map();
  for (const group of groups) {
    const media = groupMedia.get(group.anilistId);
    if (!isUsableMedia(media) || ctx.excluded.has(media.idMal)) continue;
    const { best, frameCount } = group;
    const corroborated = candidateIds.has(group.anilistId) || hashtagsName(ctx.hashtags, media);
    const confirmed = !coverOnly && (frameCount >= 2 || corroborated);
    // Consensus-only groups (several sub-80% hits from one frame) are noise: don't show them.
    if (frameCount === 0) continue;
    // Unconfirmed one-frame hits need more (see MIN_SIMILARITY_ONE_FRAME_ANSWER).
    if (!confirmed && best.similarity < MIN_SIMILARITY_ONE_FRAME_ANSWER) {
      console.log(
        `[identify] Visual: ${media.title.english ?? media.title.romaji} ${pct(best.similarity)} on 1 frame — below the one-frame bar, hidden`
      );
      continue;
    }
    console.log(
      `[identify] Visual: ${media.title.english ?? media.title.romaji} ${pct(best.similarity)} ` +
      `on ${frameCount} frame(s)${corroborated ? ", matches text" : ""} → ${confirmed ? "confirmed" : "single-frame"}`
    );
    entries.push({
      tier: confirmed ? 0 : 2,
      result: mediaToAnimeResult(media, { similarity: best.similarity, matchSource: "visual", episode: best.episode }),
    });
  }

  // Step 4 — AI vision, only when nothing is confirmed and no creator-written
  // suggestion (hashtag/caption) is waiting: protects Claude credit.
  const confirmed = entries.some((e) => e.tier === 0);
  const aiFrames = frames.length > 0 ? framesForAiIdentification(frames, 8) : cover ? [cover.dataUrl] : [];
  if (!confirmed && !creatorSuggestion && aiFrames.length > 0 && hasTime(7_000)) {
    ctx.stage("ai");
    const aiEntry = await identifyWithAi(ctx, aiFrames, verify);
    if (aiEntry) entries.push(aiEntry);
  }

  // Step 5 — unconfirmed text suggestions, ranked below confirmed matches, no % badge.
  // Contradicted ones (trace.moe knows the anime, but the video doesn't look like it)
  // are dropped: that is how "romance" → "Romance" style junk got shown before.
  // Only the first hashtag suggestion (longest tag = usually the title) goes in the
  // normal list; further ones are often character names that happen to match an
  // obscure anime ("#miyuki" → "Miyuki") and are shown only when nothing else is.
  let hashtagSuggestionShown = false;
  for (const rc of resolved) {
    if (contradicted.has(rc.media.id)) continue;
    const entry = unverifiedEntry(rc);
    if (rc.candidate.source === "hashtag") {
      if (hashtagSuggestionShown) entry.tier = 3;
      hashtagSuggestionShown = true;
    }
    entries.push(entry);
  }
  return entries;
}

async function identifyWithAi(
  ctx: IdentifyContext,
  images: string[],
  verify: (media: ResolvedMedia, label: string, source: SuggestionSource) => Promise<{ verified: boolean; similarity: number | null; episode: number | string | null } | null>
): Promise<RankedEntry | null> {
  try {
    const hashtagList = [...ctx.hashtags];
    const ai = await identifyAnimeFromImages(images, { hashtags: hashtagList });
    if (!ai?.title) return null;
    let media: ResolvedMedia | null = null;
    for (const t of [ai.title, ...ai.alternativeTitles].filter(Boolean).slice(0, 3)) {
      media = await resolveTitle(t, ctx.excluded);
      if (media) break;
    }
    if (!media) {
      console.warn(`[identify] AI said "${ai.title}" (${ai.confidence}) but AniList has no match — dropping`);
      return null;
    }
    const outcome = await verify(media, `ai:"${ai.title}"`, "ai");
    if (outcome?.verified) {
      return {
        tier: 0,
        result: mediaToAnimeResult(media, {
          similarity: outcome.similarity, matchSource: "verified", episode: outcome.episode, suggestedBy: "ai",
        }),
      };
    }
    // Unconfirmed AI guesses are only shown when the AI was confident and the video didn't contradict it.
    if (ai.confidence === "low" || (outcome && outcome.similarity != null)) return null;
    return {
      tier: 1,
      priority: 5,
      result: mediaToAnimeResult(media, { similarity: null, matchSource: "text", suggestedBy: "ai" }),
    };
  } catch (err) {
    console.warn("[identify] AI identification error:", err);
    return null;
  }
}

async function fetchImage(url: string, label: string) {
  if (!isSafeRemoteUrl(url)) {
    console.warn(`[identify] (${label}) refusing unsafe image URL`);
    return null;
  }
  try {
    const res = await fetch(url, { headers: BROWSER_HEADERS });
    if (!res.ok) { console.warn(`[identify] (${label}) fetch failed: ${res.status}`); return null; }
    const mimeType = res.headers.get("content-type")?.split(";")[0].trim() ?? "image/jpeg";
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!isValidSearchImage(bytes)) { console.warn(`[identify] (${label}) invalid image`); return null; }
    return { bytes, mimeType, dataUrl: `data:${mimeType};base64,${Buffer.from(bytes).toString("base64")}` };
  } catch (err) {
    console.warn(`[identify] (${label}) fetch error:`, err instanceof Error ? err.message : err);
    return null;
  }
}

/** Claude reads at most this many slides per post (~1 cent each). */
const MAX_AI_SLIDES = Number(process.env.IDENTIFY_MAX_AI_SLIDES) || 4;
/** A slide whose own trace.moe hit is at least this good needs no Claude read. */
const SLIDE_VISUAL_HIT = VERIFY_MIN_SIMILARITY;

/**
 * Photo slideshows: each slide may show a different anime.
 *  1. trace.moe searches each slide (at most MAX_TRACE_MOE_SEARCHES per post).
 *  2. Claude reads the printed title only on slides trace.moe could not match,
 *     at most MAX_AI_SLIDES per post. Slide 1 is often a cover ("Best Romance
 *     Anime 2015–2026"), so it gets a read only if budget is left at the end.
 *  3. Caption, hashtags and comments suggest titles as for videos.
 * A suggestion that trace.moe also found on a slide counts as confirmed.
 */
async function identifySlideshow(ctx: IdentifyContext): Promise<RankedEntry[]> {
  const { video, hasTime } = ctx;
  const tagged: TaggedResult[] = [];
  const slideCandidates: TextCandidate[] = [];
  let searchesLeft = MAX_TRACE_MOE_SEARCHES;
  let quotaDepleted = false;
  let aiReads = 0;
  let deferredCover: { label: string; dataUrl: string } | null = null;

  const readSlideText = async (label: string, dataUrl: string) => {
    aiReads++;
    const names = await readAnimeNamesFromSlide(dataUrl);
    if (names.length > 0) console.log(`[identify] (${label}) AI read text: ${names.join(", ")}`);
    for (const name of names) slideCandidates.push({ text: name, source: "slide", priority: 0 });
  };

  for (let i = 0; i < video.images!.length; i++) {
    if (!hasTime(5_000)) break;
    ctx.stage("slides", { current: i + 1, total: video.images!.length });
    const label = `slide ${i + 1}`;
    const image = await fetchImage(video.images![i], label);
    if (!image) continue;
    if (IS_DEV) ctx.debugImages.push(image.dataUrl);

    let best = 0;
    if (searchesLeft > 0 && !quotaDepleted) {
      searchesLeft--;
      try {
        const res = await searchByBuffer(image.bytes, image.mimeType);
        for (const r of res.result ?? []) {
          tagged.push({ result: r, frame: i });
          best = Math.max(best, r.similarity);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes(": 402")) quotaDepleted = true;
        console.warn(`[identify] (${label}) trace.moe failed:`, msg);
      }
    }

    if (best >= SLIDE_VISUAL_HIT) continue; // trace.moe already knows this slide
    if (i === 0 && video.images!.length > 1) {
      deferredCover = { label, dataUrl: image.dataUrl }; // likely a title card
    } else if (aiReads < MAX_AI_SLIDES && hasTime(5_000)) {
      await readSlideText(label, image.dataUrl);
    }
  }
  if (deferredCover && aiReads < MAX_AI_SLIDES && hasTime(5_000)) {
    await readSlideText(deferredCover.label, deferredCover.dataUrl);
  }
  console.log(
    `[identify] Slideshow: ${video.images!.length} slides, ${MAX_TRACE_MOE_SEARCHES - searchesLeft} trace.moe search(es), ${aiReads} AI read(s)`
  );

  ctx.stage("reading");
  const [slideResolved, otherResolved] = await Promise.all([
    resolveCandidates(slideCandidates, ctx.excluded),
    resolveAllCandidates(ctx),
  ]);
  const resolved = [...slideResolved, ...otherResolved];

  const entries: RankedEntry[] = [];
  const confirmedIds = new Set<number>();
  for (const rc of resolved) {
    const hits = tagged.filter((t) => t.result.anilist === rc.media.id);
    const best = hits.reduce<TraceMoeResult | null>((a, t) => (!a || t.result.similarity > a.similarity ? t.result : a), null);
    if (best && best.similarity >= MIN_SIMILARITY_CONSENSUS) {
      confirmedIds.add(rc.media.id);
      entries.push({
        tier: 0,
        result: mediaToAnimeResult(rc.media, {
          similarity: best.similarity, matchSource: "verified", episode: best.episode, suggestedBy: rc.candidate.source,
        }),
      });
    } else {
      entries.push(unverifiedEntry(rc));
    }
  }

  // Unconfirmed trace.moe hits on a single slide are posters/key art matching
  // random anime (eval 2026-12-03: 8 of them at 72–88%, all wrong). Hide them
  // once slide text or a creator suggestion has named something; keep them as
  // the fallback when nothing else was found, and keep hits seen on 2+ slides.
  const textFound = entries.some((e) => e.tier <= 1);
  const slideGroups = rankVisualGroups(tagged)
    .filter((g) => !confirmedIds.has(g.anilistId))
    .filter((g) => !textFound || g.frameCount >= 2);
  const slideMedia = slideGroups.length > 0 ? await getMediaByIds(slideGroups.map((g) => g.anilistId)) : new Map();
  for (const group of slideGroups) {
    const media = slideMedia.get(group.anilistId);
    if (!isUsableMedia(media) || ctx.excluded.has(media.idMal)) continue;
    const { best } = group;
    entries.push({
      tier: 2,
      result: mediaToAnimeResult(media, { similarity: best.similarity, matchSource: "visual", episode: best.episode }),
    });
  }
  return entries;
}
