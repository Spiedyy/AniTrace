import { spawn } from "child_process";
import { readFile, rm, mkdir, stat } from "fs/promises";
import { createWriteStream } from "fs";
import { Readable, Transform } from "stream";
import { pipeline } from "stream/promises";
import { tmpdir } from "os";
import path from "path";
import crypto from "crypto";
import { AsyncLocalStorage } from "async_hooks";
import { isValidSearchImage, TRACE_MOE_MAX_BYTES } from "@/lib/image-bytes";
import { isSafeRemoteUrl } from "@/lib/safe-url";

/**
 * Low-memory / time-boxed hosts (Vercel functions, Render free). Set
 * ANITRACE_CONSTRAINED=1 locally to get the same frame sampling as Render —
 * the eval should measure what users get, and it spends far less trace.moe quota.
 */
const IS_CONSTRAINED = !!(process.env.VERCEL || process.env.RENDER || process.env.ANITRACE_CONSTRAINED);

// eslint-disable-next-line @typescript-eslint/no-require-imports
const ffmpegBin: string = require("ffmpeg-static");

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

/** Skip creator intro / commentary at the start of reaction-style TikToks. */
const INTRO_SKIP_RATIO = 0.22;
const INTRO_SKIP_MIN_S = 3;

/** Native-ish TikTok frame — up to 720p, typically well under trace.moe's 1 MB cap. */
const FULL_SCALE = "scale=720:1280:force_original_aspect_ratio=decrease";
/** Inset crops are already zoomed — 640 px is enough for matching. */
const CROP_SCALE = "scale=640:640:force_original_aspect_ratio=decrease";
const FALLBACK_SCALE = "scale=640:640:force_original_aspect_ratio=decrease";

/**
 * Multiple crops per timestamp — reaction videos often show anime in a small
 * inset while the creator talks full-screen. The `full` variant is the entire
 * TikTok frame; corner variants are fallbacks for PiP layouts.
 */
/**
 * 16:9 band from the middle of a 9:16 frame — where edits usually place the
 * anime (letterboxed, with blur/text above and below). Needs ih ≥ iw·9/16, so it
 * simply fails (and is skipped) on landscape videos.
 */
const BAND_CROP = "crop=iw:trunc(iw*9/32)*2:0:trunc((ih-iw*9/16)/4)*2";

export const FRAME_VARIANTS = {
  band: BAND_CROP + "," + CROP_SCALE,
  /** Mirrored edits (common to dodge copyright detection). */
  bandFlip: BAND_CROP + ",hflip," + CROP_SCALE,
  full: FULL_SCALE,
  center:
    "crop=iw:trunc(ih*0.70/2)*2:0:trunc(ih*0.15/2)*2," + CROP_SCALE,
  bottomRight:
    "crop=trunc(iw*0.48/2)*2:trunc(ih*0.48/2)*2:trunc(iw*0.52/2)*2:trunc(ih*0.52/2)*2," +
    CROP_SCALE,
  topRight:
    "crop=trunc(iw*0.48/2)*2:trunc(ih*0.48/2)*2:trunc(iw*0.52/2)*2:0," + CROP_SCALE,
  bottomLeft:
    "crop=trunc(iw*0.48/2)*2:trunc(ih*0.48/2)*2:0:trunc(ih*0.52/2)*2," + CROP_SCALE,
} as const;

export type FrameVariant = keyof typeof FRAME_VARIANTS;

export interface ExtractedFrame {
  base64: string;
  variant: FrameVariant;
  /** Seconds into the video. */
  timestampSec: number;
}

function introSkipSeconds(duration: number): number {
  return Math.min(
    Math.max(INTRO_SKIP_MIN_S, duration * INTRO_SKIP_RATIO),
    Math.max(0, duration * 0.45)
  );
}

/** Prepended to every ffmpeg call (input options apply to the single -i). */
export const FFMPEG_SAFE_ARGS = [
  "-hide_banner",
  "-protocol_whitelist", "file,http,https,tcp,tls,crypto",
] as const;

/** TikTok clips are short; anything larger is not a clip we want to process. */
const MAX_VIDEO_BYTES = 80 * 1024 * 1024;

/**
 * Abort signal of the extractFrames() call this code runs under. Kept in
 * AsyncLocalStorage so every ffmpeg spawn and download inside one extraction
 * can be stopped (client gone, answer found) without threading a parameter
 * through every helper. Orphaned ffmpeg processes on Render free cost CPU and
 * memory that the next search needs.
 */
const abortContext = new AsyncLocalStorage<AbortSignal | undefined>();
const currentSignal = () => abortContext.getStore();
const isAborted = () => currentSignal()?.aborted === true;

async function spawnFfmpeg(
  args: string[],
  timeoutMs = IS_CONSTRAINED ? 15_000 : 60_000
): Promise<{ ok: boolean; stderr: string }> {
  const signal = currentSignal();
  if (signal?.aborted) return { ok: false, stderr: "aborted" };
  return new Promise((resolve) => {
    // Only the protocols we actually need. ffmpeg otherwise accepts file:,
    // concat:, data: … and the input URLs come from a third party (TikWM).
    const child = spawn(ffmpegBin, [...FFMPEG_SAFE_ARGS, ...args]);
    const onAbort = () => {
      child.kill("SIGKILL");
      finish(false);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const stderrChunks: string[] = [];
    child.stderr?.on("data", (chunk: Buffer) => stderrChunks.push(chunk.toString()));

    let done = false;
    // finish() only runs from events/timers, i.e. after this line.
    const timer = setTimeout(() => {
      child.kill();
      finish(false);
    }, timeoutMs);
    function finish(ok: boolean) {
      if (!done) {
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        resolve({ ok, stderr: stderrChunks.join("") });
      }
    }

    child.on("close", (code) => finish(code === 0));
    child.on("error", (err) => {
      console.warn("[frame-extractor] spawn error:", err.message);
      finish(false);
    });
  });
}

async function downloadVideo(url: string, dest: string): Promise<boolean> {
  const controller = new AbortController();
  const timeoutMs = IS_CONSTRAINED ? 12_000 : 45_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const outer = currentSignal();
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": UA, Referer: "https://www.tiktok.com/" },
      signal: outer ? AbortSignal.any([controller.signal, outer]) : controller.signal,
    });
    if (!res.ok) {
      console.warn(`[frame-extractor] Fetch ${res.status} for video URL`);
      return false;
    }
    const declared = Number(res.headers.get("content-length") ?? 0);
    if (declared > MAX_VIDEO_BYTES) {
      console.warn(`[frame-extractor] Video too large (${declared} bytes) — skipping`);
      return false;
    }
    if (!res.body) return false;

    // Stream straight to disk instead of buffering the whole video in memory
    // (Render free has a ~384 MB heap shared by concurrent searches).
    let received = 0;
    const limiter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        received += chunk.length;
        if (received > MAX_VIDEO_BYTES) cb(new Error("video exceeds size limit"));
        else cb(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(res.body as import("stream/web").ReadableStream),
      limiter,
      createWriteStream(dest)
    );

    const contentType = res.headers.get("content-type") ?? "";
    const size = (await stat(dest)).size;
    console.log(
      `[frame-extractor] Downloaded ${size.toLocaleString()} bytes — ${contentType || "no content-type"}`
    );
    if (size < 100_000) {
      console.warn("[frame-extractor] File too small — likely an error page, not a video");
      return false;
    }
    return true;
  } catch (err) {
    console.warn("[frame-extractor] Fetch download error:", err);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function downloadWithFfmpeg(url: string, dest: string): Promise<boolean> {
  // Must stay under Vercel maxDuration — 90s previously guaranteed FUNCTION_INVOCATION_TIMEOUT.
  const { ok, stderr } = await spawnFfmpeg(
    [
      "-user_agent", UA,
      "-headers", "Referer: https://www.tiktok.com/\r\n",
      "-i", url,
      "-c", "copy",
      "-y", dest,
    ],
    IS_CONSTRAINED ? 12_000 : 90_000
  );
  if (!ok) {
    const tail = stderr.split("\n").filter(Boolean).slice(-4).join(" | ");
    console.warn(`[frame-extractor] ffmpeg download failed — ${tail}`);
  } else {
    console.log("[frame-extractor] ffmpeg download succeeded");
  }
  return ok;
}

async function captureFrame(
  source: string,
  seekSec: number,
  vf: string,
  framePath: string,
  isUrl: boolean,
  jpegQuality = 4
): Promise<boolean> {
  const args = [
    ...(isUrl ? ["-user_agent", UA, "-headers", "Referer: https://www.tiktok.com/\r\n"] : []),
    ...(IS_CONSTRAINED ? ["-threads", "1"] : []),
    "-ss", seekSec.toFixed(3),
    "-i", source,
    "-vf", vf,
    "-vframes", "1",
    "-q:v", String(jpegQuality),
    framePath,
    "-y",
  ];
  const { ok } = await spawnFfmpeg(args, IS_CONSTRAINED ? 12_000 : 45_000);
  if (!ok) return false;
  try {
    await readFile(framePath);
    return true;
  } catch {
    return false;
  }
}

async function readValidatedFrame(
  source: string,
  seekSec: number,
  vf: string,
  framePath: string,
  isUrl: boolean,
  variant: FrameVariant
): Promise<Buffer | null> {
  const quality = variant === "full" ? 4 : 5;
  let ok = await captureFrame(source, seekSec, vf, framePath, isUrl, quality);
  if (!ok) return null;

  let raw = await readFile(framePath).catch(() => null);
  if (!raw || !isValidSearchImage(raw)) return null;

  // If 720p full frame exceeds trace.moe's 1 MB limit, retry at 640p.
  if (raw.length > TRACE_MOE_MAX_BYTES && variant === "full") {
    ok = await captureFrame(source, seekSec, FALLBACK_SCALE, framePath, isUrl, 5);
    if (!ok) return null;
    raw = await readFile(framePath).catch(() => null);
    if (!raw || !isValidSearchImage(raw)) return null;
  }

  return raw;
}

const jpegQualityFor = (variant: FrameVariant) => (variant === "full" ? 4 : 5);

/**
 * ffmpeg arguments that decode ONE frame at `seekSec` and write every crop from
 * it (split filter). Render's fraction of a CPU took ~8 s per ffmpeg run; one
 * run per crop (15 per video) overran the 35 s frame budget (2026-12-03 logs).
 */
export function buildCaptureArgs(
  source: string,
  seekSec: number,
  outputs: { variant: FrameVariant; out: string }[],
  { isUrl, singleThread }: { isUrl: boolean; singleThread: boolean }
): string[] {
  const n = outputs.length;
  const graph = n === 1
    ? `[0:v]${FRAME_VARIANTS[outputs[0].variant]}[o0]`
    : `[0:v]split=${n}${outputs.map((_, i) => `[s${i}]`).join("")};` +
      outputs.map((o, i) => `[s${i}]${FRAME_VARIANTS[o.variant]}[o${i}]`).join(";");
  return [
    "-y",
    ...(isUrl ? ["-user_agent", UA, "-headers", "Referer: https://www.tiktok.com/\r\n"] : []),
    // Decoder threads only add overhead on a fraction of a core.
    ...(singleThread ? ["-threads", "1"] : []),
    "-ss", seekSec.toFixed(3),
    "-i", source,
    "-filter_complex", graph,
    ...outputs.flatMap((o, i) => [
      "-map", `[o${i}]`, "-frames:v", "1", "-q:v", String(jpegQualityFor(o.variant)), o.out,
    ]),
  ];
}

async function toFrame(
  raw: Buffer | null,
  variant: FrameVariant,
  timestampSec: number
): Promise<ExtractedFrame | null> {
  if (!raw || !isValidSearchImage(raw)) return null;
  return { base64: `data:image/jpeg;base64,${raw.toString("base64")}`, variant, timestampSec };
}

/** Old path, one ffmpeg run per crop: only used when the combined run fails. */
async function capturePerVariant(
  source: string,
  timestampSec: number,
  framePathFor: (v: FrameVariant) => string,
  variants: FrameVariant[],
  isUrl: boolean
): Promise<ExtractedFrame[]> {
  const frames: ExtractedFrame[] = [];
  for (const variant of variants) {
    try {
      const raw = await readValidatedFrame(source, timestampSec, FRAME_VARIANTS[variant], framePathFor(variant), isUrl, variant);
      const frame = await toFrame(raw, variant, timestampSec);
      if (frame) frames.push(frame);
    } catch {
      // skip unreadable output
    }
  }
  return frames;
}

/**
 * All crops at one timestamp from a single ffmpeg run. If that run fails — one
 * crop can sink the whole graph, e.g. the 16:9 band on a landscape video — each
 * crop is retried on its own so the others still come through.
 */
export async function captureVariantsAtTimestamp(
  source: string,
  timestampSec: number,
  tmpDir: string,
  prefix: string,
  variants: FrameVariant[],
  isUrl: boolean
): Promise<ExtractedFrame[]> {
  const framePathFor = (v: FrameVariant) => path.join(tmpDir, `${prefix}_${v}_${Math.round(timestampSec * 1000)}.jpg`);
  const outputs = variants.map((variant) => ({ variant, out: framePathFor(variant) }));
  const { ok } = await spawnFfmpeg(
    buildCaptureArgs(source, timestampSec, outputs, { isUrl, singleThread: IS_CONSTRAINED }),
    IS_CONSTRAINED ? 12_000 : 45_000
  );
  if (!ok) {
    if (isAborted()) return [];
    return capturePerVariant(source, timestampSec, framePathFor, variants, isUrl);
  }

  const frames: ExtractedFrame[] = [];
  for (const { variant, out } of outputs) {
    let raw = await readFile(out).catch(() => null);
    // A 720p full frame over trace.moe's 1 MB limit: redo just that one at 640p.
    if (raw && raw.length > TRACE_MOE_MAX_BYTES && variant === "full") {
      raw = (await captureFrame(source, timestampSec, FALLBACK_SCALE, out, isUrl, 5))
        ? await readFile(out).catch(() => null)
        : null;
    }
    const frame = await toFrame(raw, variant, timestampSec);
    if (frame) frames.push(frame);
  }
  return frames;
}

/** Videos longer than this are big files (a 234 s one: ~20 MB). */
const LONG_VIDEO_S = 120;

/**
 * Read frames from the link before trying a full download? On constrained
 * hosts the download has 12 s; a 4-minute TikTok didn't make it, the frame
 * budget ran out, and only the cover image was left (2026-12-08). ffmpeg on the
 * link fetches just the parts around the 5 sampled moments.
 */
export function readFromLinkFirst(duration: number, constrained = IS_CONSTRAINED): boolean {
  return constrained && duration > LONG_VIDEO_S;
}

export interface VideoSources {
  hdVideoUrl: string | null;
  tikwmProxyUrl: string;
  videoUrl: string;
  wmVideoUrl: string | null;
}

/**
 * Download order. TikTok's HD file is usually 1080p HEVC; the SD `play` file is
 * ~576p H.264 at a similar size and decodes ~5x cheaper — on constrained hosts
 * that is the difference between finishing and hitting the frame budget.
 * trace.moe compares at ≤640 px, so SD loses little.
 */
export function orderVideoSources(video: VideoSources, constrained = IS_CONSTRAINED): string[] {
  const order = constrained
    ? [video.videoUrl, video.hdVideoUrl, video.tikwmProxyUrl, video.wmVideoUrl]
    : [video.hdVideoUrl, video.tikwmProxyUrl, video.videoUrl, video.wmVideoUrl];
  return [...new Set(order.filter((u): u is string => !!u))];
}

function dedupeTimestamps(timestamps: number[], minGapSec = 1.2): number[] {
  const sorted = [...timestamps].sort((a, b) => a - b);
  const out: number[] = [];
  for (const ts of sorted) {
    if (out.length === 0 || ts - out[out.length - 1] >= minGapSec) {
      out.push(ts);
    }
  }
  return out;
}

/** Scene cuts after the intro — skips commentary at the start. */
async function collectSceneTimestamps(
  videoPath: string,
  duration: number,
  sceneThreshold = 0.12
): Promise<number[]> {
  const { stderr } = await spawnFfmpeg(
    [
      "-i", videoPath,
      "-vf", `select=gt(scene,${sceneThreshold}),showinfo`,
      "-fps_mode", "vfr",
      "-f", "null", "-",
    ],
    IS_CONSTRAINED ? 15_000 : 120_000
  );

  const introSkip = introSkipSeconds(duration);
  const timestamps: number[] = [];
  for (const m of stderr.matchAll(/pts_time:([\d.]+)/g)) {
    const ts = parseFloat(m[1]);
    if (ts >= introSkip) timestamps.push(ts);
  }

  console.log(
    `[frame-extractor] Scene detection: ${timestamps.length} cut(s) after ${introSkip.toFixed(1)}s intro skip`
  );
  return dedupeTimestamps(timestamps);
}

function buildEvenTimestamps(duration: number, count = IS_CONSTRAINED ? 5 : 6): number[] {
  const introSkip = introSkipSeconds(duration);
  const start = Math.max(introSkip, duration * 0.25);
  const end = duration * 0.97;
  if (end <= start) return [Math.min(introSkip, duration * 0.5)];

  const timestamps: number[] = [];
  const step = count > 1 ? (end - start) / (count - 1) : 0;
  for (let i = 0; i < count; i++) {
    timestamps.push(start + step * i);
  }
  return timestamps;
}

/** Prefer full frames first; PiP corner crops are fallbacks for reaction layouts. */
export function sortFramesForSearch(frames: ExtractedFrame[]): ExtractedFrame[] {
  const variantPriority: Record<FrameVariant, number> = {
    band: 0,
    full: 1,
    bandFlip: 2,
    center: 3,
    bottomRight: 4,
    topRight: 5,
    bottomLeft: 6,
  };

  return [...frames].sort((a, b) => {
    const variantDiff = variantPriority[a.variant] - variantPriority[b.variant];
    if (variantDiff !== 0) return variantDiff;
    return b.timestampSec - a.timestampSec;
  });
}

/** Flat base64 list for AI fallback — later frames and inset crops first. */
export function framesForAiIdentification(frames: ExtractedFrame[], limit = 8): string[] {
  return sortFramesForSearch(frames)
    .slice(0, limit)
    .map((f) => f.base64);
}

async function extractFromSource(
  source: string,
  duration: number,
  tmpDir: string,
  sceneTimestamps: number[],
  prefix: string,
  deadlineAt?: number,
  onFrames?: (batch: ExtractedFrame[]) => void
): Promise<ExtractedFrame[]> {
  const isUrl = source.startsWith("http://") || source.startsWith("https://");
  // Band first: most edits letterbox the anime in the middle of the 9:16 frame.
  const pipVariants: FrameVariant[] = IS_CONSTRAINED
    ? ["band", "full", "bandFlip"]
    : ["band", "full", "bandFlip", "bottomRight", "topRight"];
  const evenVariants: FrameVariant[] = IS_CONSTRAINED
    ? ["band", "full", "bandFlip"]
    : ["band", "full", "bandFlip", "bottomRight", "topRight"];

  const sceneSample = IS_CONSTRAINED ? [] : dedupeTimestamps(sceneTimestamps).slice(-6);
  const allTimestamps = planTimestamps(duration, sceneSample);

  console.log(
    `[frame-extractor] Sampling ${allTimestamps.length} timestamp(s):`,
    allTimestamps.map((t) => t.toFixed(1) + "s").join(", ")
  );

  const frames: ExtractedFrame[] = [];
  for (const ts of allTimestamps) {
    if (isAborted()) {
      console.warn(`[frame-extractor] Aborted after ${frames.length} frame(s) — stopping extraction`);
      break;
    }
    if (deadlineAt != null && Date.now() >= deadlineAt) {
      console.warn(
        `[frame-extractor] Deadline reached after ${frames.length} frame(s) — stopping extraction`
      );
      break;
    }
    const isSceneCut = sceneSample.some((s) => Math.abs(s - ts) < 0.5);
    const variants = isSceneCut ? pipVariants : evenVariants;
    const batch = await captureVariantsAtTimestamp(
      source,
      ts,
      tmpDir,
      prefix,
      variants,
      isUrl
    );
    frames.push(...batch);
    if (batch.length > 0) onFrames?.(batch);
  }

  return frames;
}

/**
 * Moments to sample, LATEST FIRST. The open search tries band crops latest
 * first, so each band crop can be searched the moment it exists (see onFrames).
 */
export function planTimestamps(duration: number, sceneSample: number[]): number[] {
  const maxTimestamps = IS_CONSTRAINED ? 5 : 10;
  return dedupeTimestamps([...buildEvenTimestamps(duration), ...sceneSample])
    .slice(-maxTimestamps)
    .reverse();
}

/**
 * Main entry point.
 *
 * Extracts multiple crops per timestamp (full frame + inset corners) and skips
 * the opening commentary segment common in reaction TikToks.
 *
 * @param deadlineAt - Optional wall-clock ms deadline; extraction stops early to leave
 *   time for trace.moe / enrichment on Vercel.
 * @param signal - Abort: kills running ffmpeg, stops the download and returns
 *   the frames extracted so far.
 * @param onFrames - Called with each moment's crops as soon as they exist
 *   (latest moment first), so the search can start before extraction ends.
 */
export function extractFrames(
  videoUrl: string,
  duration: number,
  altVideoUrls: string[] = [],
  deadlineAt?: number,
  signal?: AbortSignal,
  onFrames?: (batch: ExtractedFrame[]) => void
): Promise<ExtractedFrame[]> {
  return abortContext.run(signal, () => extractFramesInner(videoUrl, duration, altVideoUrls, deadlineAt, onFrames));
}

async function extractFramesInner(
  videoUrl: string,
  duration: number,
  altVideoUrls: string[],
  deadlineAt?: number,
  onFrames?: (batch: ExtractedFrame[]) => void
): Promise<ExtractedFrame[]> {
  const id = crypto.randomBytes(8).toString("hex");
  const tmpDir = path.join(tmpdir(), `anitrace-${id}`);
  const videoPath = path.join(tmpDir, "input.mp4");

  try {
    await mkdir(tmpDir, { recursive: true });

    const urlsToTry = [videoUrl, ...altVideoUrls].filter((u) => {
      if (isSafeRemoteUrl(u)) return true;
      if (u) console.warn("[frame-extractor] Refusing unsafe video URL");
      return false;
    });

    /** ffmpeg reads frames straight from the link (HTTP range requests, no full download). */
    const fromLinks = async (urls: string[]): Promise<ExtractedFrame[]> => {
      for (const url of urls) {
        if (isAborted() || (deadlineAt != null && Date.now() >= deadlineAt)) break;
        console.log(`[frame-extractor] Direct URL extraction from ${new URL(url).hostname}`);
        const frames = await extractFromSource(url, duration, tmpDir, [], "url", deadlineAt, onFrames);
        if (frames.length > 0) {
          console.log(`[frame-extractor] Direct URL extraction succeeded: ${frames.length} variants`);
          return sortFramesForSearch(frames);
        }
      }
      return [];
    };

    if (readFromLinkFirst(duration) && urlsToTry.length > 0) {
      const frames = await fromLinks(urlsToTry.slice(0, 1));
      if (frames.length > 0) return frames;
      if (isAborted()) return [];
    }

    let downloaded = false;
    for (const url of urlsToTry) {
      if (isAborted()) {
        console.warn("[frame-extractor] Aborted before download");
        return [];
      }
      if (deadlineAt != null && Date.now() >= deadlineAt) {
        console.warn("[frame-extractor] Deadline reached before download — aborting");
        return [];
      }
      if (await downloadVideo(url, videoPath)) {
        downloaded = true;
        break;
      }
      console.log("[frame-extractor] Fetch failed — retrying with ffmpeg download");
      if (await downloadWithFfmpeg(url, videoPath)) {
        downloaded = true;
        break;
      }
    }

    if (downloaded) {
      const sceneTimestamps = IS_CONSTRAINED
        ? []
        : await collectSceneTimestamps(videoPath, duration);
      const frames = await extractFromSource(
        videoPath,
        duration,
        tmpDir,
        sceneTimestamps,
        "dl",
        deadlineAt,
        onFrames
      );
      console.log("[frame-extractor] Total frame variants (downloaded):", frames.length);
      return sortFramesForSearch(frames);
    }

    if (isAborted()) return [];
    console.log("[frame-extractor] Download failed — trying direct URL extraction");
    const frames = await fromLinks(urlsToTry);
    if (frames.length > 0) return frames;

    console.warn("[frame-extractor] All strategies failed — returning empty");
    return [];
  } catch (err) {
    console.warn("[frame-extractor] Failed:", err);
    return [];
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
