import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { storePendingSave, takePendingSave } from "@/lib/use-mal-login";

describe("pending save across the login redirect", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("returns the stored save once, then nothing", () => {
    storePendingSave({ malId: 36027, title: "King's Game" });
    expect(takePendingSave()).toEqual({ malId: 36027, title: "King's Game" });
    expect(takePendingSave()).toBeNull();
  });

  it("ignores tampered values", () => {
    sessionStorage.setItem("anitrace:pendingSave", JSON.stringify({ malId: "1; drop", title: 3 }));
    expect(takePendingSave()).toBeNull();
  });

  it("does not throw when storage is unavailable (private mode)", () => {
    vi.stubGlobal("sessionStorage", {
      getItem: () => { throw new Error("denied"); },
      setItem: () => { throw new Error("denied"); },
      removeItem: () => { throw new Error("denied"); },
    });
    expect(() => storePendingSave({ malId: 1, title: "x" })).not.toThrow();
    expect(takePendingSave()).toBeNull();
  });
});
