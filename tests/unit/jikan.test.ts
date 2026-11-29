import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAnimeById, resetJikanCircuit, searchAnimeByTitle } from "@/lib/jikan";

/** A fetch that never answers until its abort signal fires (like an unreachable host). */
function hangingFetch() {
  return vi.fn((_url: string, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("timeout", "TimeoutError")));
    })
  );
}

describe("jikan client", () => {
  beforeEach(() => {
    resetJikanCircuit();
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("gives up on a hanging request instead of waiting forever", async () => {
    const fetchMock = hangingFetch();
    vi.stubGlobal("fetch", fetchMock);
    const result = searchAnimeByTitle("King's Game");
    await vi.advanceTimersByTimeAsync(15_000);
    await expect(result).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2); // first try + one retry
    for (const call of fetchMock.mock.calls) expect(call[1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("skips Jikan after repeated failures, then tries again after the cooldown", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetchMock);
    for (let i = 0; i < 3; i++) {
      const p = searchAnimeByTitle(`title ${i}`);
      await vi.advanceTimersByTimeAsync(5_000);
      await p;
    }
    const callsBefore = fetchMock.mock.calls.length;

    const skipped = getAnimeById(36027);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(skipped).resolves.toBeNull();
    expect(fetchMock.mock.calls.length).toBe(callsBefore);

    await vi.advanceTimersByTimeAsync(60_000);
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ data: { mal_id: 36027 } }), { status: 200 }));
    const retried = getAnimeById(36027);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(retried).resolves.toEqual({ mal_id: 36027 });
  });

  it("a success resets the failure count", async () => {
    const ok = () => new Response(JSON.stringify({ data: [{ mal_id: 1 }] }), { status: 200 });
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError("x")).mockRejectedValueOnce(new TypeError("x")) // call 1 fails
      .mockRejectedValueOnce(new TypeError("x")).mockRejectedValueOnce(new TypeError("x")) // call 2 fails
      .mockResolvedValueOnce(ok()) // call 3 succeeds
      .mockRejectedValueOnce(new TypeError("x")).mockRejectedValueOnce(new TypeError("x")) // call 4 fails
      .mockResolvedValueOnce(ok()); // call 5 must still be attempted
    vi.stubGlobal("fetch", fetchMock);
    const results = [];
    for (let i = 0; i < 5; i++) {
      const p = searchAnimeByTitle(`t${i}`);
      await vi.advanceTimersByTimeAsync(5_000);
      results.push(await p);
    }
    expect(results[4]).toEqual({ mal_id: 1 });
  });
});
