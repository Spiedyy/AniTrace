import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getMediaByIds, resetAniListState, searchMediaBatch } from "@/lib/anilist";

const media = (id: number, romaji: string) => ({ id, idMal: id + 1, title: { romaji, english: null, native: "" } });

describe("anilist client", () => {
  beforeEach(() => resetAniListState());
  afterEach(() => vi.unstubAllGlobals());

  it("sends several searches as ONE request and caches each term", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const { variables } = JSON.parse(String(init?.body));
      const data: Record<string, unknown> = {};
      Object.keys(variables).forEach((k, i) => {
        data[`t${i}`] = { media: [media(i + 1, String(variables[k]))] };
      });
      return new Response(JSON.stringify({ data }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const first = await searchMediaBatch([
      { search: "ousama", perPage: 20 },
      { search: "spare", perPage: 20 },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first.map((p) => p?.[0].title.romaji)).toEqual(["ousama", "spare"]);

    // Cached terms are not fetched again; only the new one is.
    const second = await searchMediaBatch([
      { search: "Spare", perPage: 20 },
      { search: "beat", perPage: 20 },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body)).variables).toEqual({ s0: "beat" });
    expect(second.map((p) => p?.[0].title.romaji)).toEqual(["spare", "beat"]);
  });

  it("retries a 429 once, then returns null without caching the failure", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => new Response("", { status: 429, headers: { "Retry-After": "1" } }));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const first = searchMediaBatch([{ search: "x", perPage: 5 }]);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await first).toEqual([null]);
    expect(fetchMock).toHaveBeenCalledTimes(2); // original + one retry

    const second = searchMediaBatch([{ search: "x", perPage: 5 }]);
    await vi.advanceTimersByTimeAsync(1_500);
    await second;
    expect(fetchMock).toHaveBeenCalledTimes(4); // not cached
    vi.useRealTimers();
  });

  it("recovers when the retry succeeds", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("", { status: 429, headers: { "Retry-After": "1" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { t0: { media: [media(3, "ok")] } } }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const p = searchMediaBatch([{ search: "y", perPage: 5 }]);
    await vi.advanceTimersByTimeAsync(1_500);
    expect((await p)[0]?.[0].title.romaji).toBe("ok");
    vi.useRealTimers();
  });

  it("charges the local limiter one point per search, not per request", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const { variables } = JSON.parse(String(init?.body));
      const data: Record<string, unknown> = {};
      Object.keys(variables).forEach((_, i) => (data[`t${i}`] = { media: [] }));
      return new Response(JSON.stringify({ data }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    // 28 points per minute: a 20-search batch fits, a second one must wait (> 6 s → skipped).
    const terms = (p: string) => Array.from({ length: 20 }, (_, i) => ({ search: `${p}${i}`, perPage: 5 }));
    await searchMediaBatch(terms("a"));
    const second = searchMediaBatch(terms("b"));
    await vi.advanceTimersByTimeAsync(7_000);
    expect(await second).toEqual(Array(20).fill(null));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("keeps budget for id lookups after text searches have used theirs (eval #6/#7)", async () => {
    // 2026-12-03 eval: comment/hashtag searches emptied the window, so the AniList
    // lookup for a 98.8% two-frame trace.moe match was skipped and the match lost.
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const { variables } = JSON.parse(String(init?.body));
      if ("ids" in variables) {
        return new Response(JSON.stringify({ data: { Page: { media: [media(5, "match")] } } }), { status: 200 });
      }
      const data: Record<string, unknown> = {};
      Object.keys(variables).forEach((_, i) => (data[`t${i}`] = { media: [] }));
      return new Response(JSON.stringify({ data }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    // Text searches ask for every slot in the window (same minute, no time passes)…
    const terms = (p: string, n: number) => Array.from({ length: n }, (_, i) => ({ search: `${p}${i}`, perPage: 5 }));
    await searchMediaBatch(terms("a", 20));
    void searchMediaBatch(terms("b", 8));
    await vi.advanceTimersByTimeAsync(0);
    // …and the id lookup for a visual match still goes through, without waiting.
    const lookup = getMediaByIds([5]);
    await vi.advanceTimersByTimeAsync(0);
    expect((await lookup).get(5)?.title.romaji).toBe("match");
    await vi.advanceTimersByTimeAsync(7_000); // let the waiting batch give up
    vi.useRealTimers();
  });

  it("lets comment lookups use only part of the minute, so the next post's hashtags still go through", async () => {
    // 2026-12-05 eval: comment lookups (mostly noise) used the window and a
    // creator's hashtag was skipped → no answer for a post the app knew.
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const { variables } = JSON.parse(String(init?.body));
      const data: Record<string, unknown> = {};
      Object.keys(variables).forEach((_, i) => (data[`t${i}`] = { media: [media(i + 1, "x")] }));
      return new Response(JSON.stringify({ data }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const terms = (p: string, n: number) => Array.from({ length: n }, (_, i) => ({ search: `${p}${i}`, perPage: 1 }));

    expect((await searchMediaBatch(terms("c", 16), { priority: "low" })).every((p) => p !== null)).toBe(true);
    const moreComments = searchMediaBatch(terms("d", 1), { priority: "low" });
    await vi.advanceTimersByTimeAsync(7_000);
    expect(await moreComments).toEqual([null]); // comment budget used up → skipped

    const hashtag = searchMediaBatch(terms("tag", 1));
    await vi.advanceTimersByTimeAsync(0);
    expect((await hashtag)[0]).not.toBeNull(); // normal lookups still fit
    vi.useRealTimers();
  });

  it("looks up several trace.moe AniList ids in one request", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ data: { Page: { media: [media(5, "a"), media(9, "b")] } } }), { status: 200 })
    );
    vi.stubGlobal("fetch", fetchMock);
    const map = await getMediaByIds([5, 9]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect([...map.keys()]).toEqual([5, 9]);
  });
});
