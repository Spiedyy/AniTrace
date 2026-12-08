import { afterEach, describe, expect, it, vi } from "vitest";
import { identifyWithProgress } from "@/lib/identify-client";
import { startStageProgress } from "@/lib/search-progress";
import { describeStage, NDJSON, STAGES } from "@/lib/identify/stages";

/** A Response whose body arrives in the given chunks (split mid-line on purpose). */
function chunked(chunks: string[], contentType = NDJSON) {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const ch of chunks) c.enqueue(enc.encode(ch));
      c.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": contentType } });
}

describe("identifyWithProgress", () => {
  it("reports stages and returns the result, even when lines are split across chunks", async () => {
    const lines = [
      { type: "stage", stage: "download" },
      { type: "stage", stage: "frames" },
      { type: "result", status: 200, data: { success: true, results: [] } },
    ].map((l) => JSON.stringify(l) + "\n").join("");
    const fetchImpl = vi.fn(async () => chunked([lines.slice(0, 17), lines.slice(17, 60), lines.slice(60)]));
    const stages: string[] = [];

    const out = await identifyWithProgress({ url: "x" }, (e) => stages.push(e.stage), fetchImpl as never);

    expect(stages).toEqual(["download", "frames"]);
    expect(out).toEqual({ status: 200, data: { success: true, results: [] } });
    const init = fetchImpl.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>).Accept).toContain(NDJSON);
  });

  it("falls back to JSON (cache hits, 429s)", async () => {
    const fetchImpl = vi.fn(async () => Response.json({ success: false, results: [], error: "slow down" }, { status: 429 }));
    const out = await identifyWithProgress({ url: "x" }, () => {}, fetchImpl as never);
    expect(out.status).toBe(429);
    expect(out.data.error).toBe("slow down");
  });

  it("throws a TypeError when the stream breaks off (handled like a backgrounded tab)", async () => {
    const fetchImpl = vi.fn(async () => chunked([JSON.stringify({ type: "stage", stage: "download" }) + "\n"]));
    await expect(identifyWithProgress({ url: "x" }, () => {}, fetchImpl as never)).rejects.toBeInstanceOf(TypeError);
  });
});

describe("stage-driven progress", () => {
  afterEach(() => vi.useRealTimers());

  it("jumps to each stage, creeps toward its ceiling, and never goes backwards", () => {
    vi.useFakeTimers();
    const seen: number[] = [];
    const p = startStageProgress((pct) => seen.push(pct));
    p.setStage({ type: "stage", stage: "verify" });
    expect(seen.at(-1)).toBe(55);
    vi.advanceTimersByTime(60_000);
    expect(seen.at(-1)).toBe(63); // creeps up to just below the next stage (64)
    p.setStage({ type: "stage", stage: "download" }); // late/out-of-order event
    expect(seen.at(-1)).toBe(63);
    p.stop();
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
  });

  it("never tells users which sources are used (owner, 2026-12-08)", () => {
    const labels = [
      ...Object.values(STAGES).map((s) => s.label),
      describeStage({ type: "stage", stage: "slides", current: 3, total: 10 }).label,
    ];
    for (const label of labels) {
      expect(label).not.toMatch(/\b(ai|tiktok|hashtags?|comments?|captions?|suggestions?|frames?|trace|anilist|claude)\b/i);
    }
  });

  it("advances per slide in slideshows", () => {
    expect(describeStage({ type: "stage", stage: "slides", current: 3, total: 10 })).toMatchObject({
      label: "Looking at slide 3 of 10…",
    });
    const a = describeStage({ type: "stage", stage: "slides", current: 1, total: 10 }).pct;
    const b = describeStage({ type: "stage", stage: "slides", current: 10, total: 10 }).pct;
    expect(b).toBeGreaterThan(a);
  });
});
