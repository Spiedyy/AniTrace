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

  it("returns null for a term when AniList rate-limits (429), and does not cache the failure", async () => {
    const fetchMock = vi.fn(async () => new Response("", { status: 429 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await searchMediaBatch([{ search: "x", perPage: 5 }])).toEqual([null]);
    await searchMediaBatch([{ search: "x", perPage: 5 }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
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
