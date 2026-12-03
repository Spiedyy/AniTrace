import { afterEach, describe, expect, it, vi } from "vitest";

const create = vi.fn();
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = { create };
  },
}));

describe("readAnimeNamesFromSlide", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    create.mockReset();
  });

  it("logs why a slide read failed instead of looking like an empty slide (2026-12-03: bad key)", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const { readAnimeNamesFromSlide } = await import("@/lib/ai-identify");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    create.mockRejectedValue(Object.assign(new Error("401 invalid x-api-key"), { status: 401 }));

    expect(await readAnimeNamesFromSlide("data:image/jpeg;base64,AAAA")).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    const line = warn.mock.calls[0].join(" ");
    expect(line).toMatch(/slide text read failed/);
    expect(line).toMatch(/401/);
    expect(line).not.toContain("AAAA"); // no image data in logs
  });

  it("returns the titles Claude read", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const { readAnimeNamesFromSlide } = await import("@/lib/ai-identify");
    create.mockResolvedValue({ content: [{ type: "text", text: '["Goblin Slayer", "x"]' }] });
    expect(await readAnimeNamesFromSlide("data:image/jpeg;base64,AAAA")).toEqual(["Goblin Slayer"]);
  });
});
