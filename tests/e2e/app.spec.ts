import { test, expect, type Page, type Route } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const TIKTOK = "https://www.tiktok.com/@erachi27/video/7679514681223957791";

const anime = (malId: number, title: string, extra: Record<string, unknown> = {}) => ({
  malId,
  title,
  titleEnglish: title,
  titleJapanese: null,
  imageUrl: "",
  synopsis: `${title} synopsis.`,
  score: 7.1,
  episodes: 12,
  status: "FINISHED",
  rating: "",
  season: "fall",
  year: 2017,
  genres: ["Drama"],
  studios: ["Studio"],
  malUrl: `https://myanimelist.net/anime/${malId}`,
  trailerUrl: null,
  similarity: 0.87,
  matchSource: "visual",
  matchedEpisode: 3,
  ...extra,
});

const KINGS_GAME = anime(36027, "King's Game");
const AKAME = anime(22199, "Akame ga Kill!", { similarity: null, matchSource: "text", suggestedBy: "hashtag" });
const TENSURA = anime(37430, "That Time I Got Reincarnated as a Slime");

type Reply = { status?: number; data: Record<string, unknown> };

/** Mock /api/identify with a queue of replies; streams NDJSON when the page asks for it. */
async function mockIdentify(page: Page, replies: Reply[]) {
  const bodies: Record<string, unknown>[] = [];
  await page.route("**/api/identify", async (route: Route) => {
    const req = route.request();
    bodies.push(req.postDataJSON());
    const reply = replies[Math.min(bodies.length - 1, replies.length - 1)];
    const status = reply.status ?? 200;
    if ((req.headers()["accept"] ?? "").includes("application/x-ndjson")) {
      const lines = [
        { type: "stage", stage: "start" },
        { type: "stage", stage: "frames" },
        { type: "stage", stage: "done" },
        { type: "result", status, data: reply.data },
      ].map((l) => JSON.stringify(l)).join("\n") + "\n";
      await route.fulfill({ status: 200, contentType: "application/x-ndjson", body: lines });
    } else {
      await route.fulfill({ status, json: reply.data });
    }
  });
  return bodies;
}

test.beforeEach(async ({ page }) => {
  await page.route("**/api/me", (r) => r.fulfill({ json: { loggedIn: false } }));
  // The page asks TikWM for the post first; answer "no" so tests stay offline and fast.
  await page.route("https://www.tikwm.com/**", (r) => r.fulfill({ json: { code: -1, msg: "mocked" } }));
});

test("a TikTok share (?url=) starts the search by itself", async ({ page }) => {
  const bodies = await mockIdentify(page, [{ data: { success: true, results: [KINGS_GAME, AKAME] } }]);
  await page.goto(`/?url=${encodeURIComponent(TIKTOK)}`);

  await expect(page.getByRole("button", { name: /^King's Game/ })).toBeVisible();
  expect(bodies[0]).toMatchObject({ url: TIKTOK });
  await expect(page).toHaveURL(/\/$/); // share parameters are cleaned from the address bar
  // measured match shows a %, a text suggestion shows where it came from
  await expect(page.getByText("87% match")).toBeVisible();
  await expect(page.getByText("Suggested by hashtags")).toBeVisible();
});

test("hiding a result can be undone", async ({ page }) => {
  await mockIdentify(page, [{ data: { success: true, results: [KINGS_GAME, AKAME] } }]);
  await page.goto(`/?url=${encodeURIComponent(TIKTOK)}`);
  const card = page.getByRole("button", { name: /^King's Game/ });
  await expect(card).toBeVisible();

  await page.getByRole("button", { name: "Not this anime: King's Game" }).click();
  await expect(card).toBeHidden();
  await expect(page.getByRole("status")).toContainText(`Hid "King's Game"`);

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(card).toBeVisible();
});

test("“Search again” excludes what was shown and shows only new results", async ({ page }) => {
  const bodies = await mockIdentify(page, [
    { data: { success: true, results: [KINGS_GAME, AKAME] } },
    { data: { success: true, results: [TENSURA] } },
  ]);
  await page.goto(`/?url=${encodeURIComponent(TIKTOK)}`);
  await expect(page.getByRole("button", { name: /^King's Game/ })).toBeVisible();

  await page.getByRole("button", { name: /Search again/ }).click();

  await expect(page.getByRole("button", { name: /^That Time I Got Reincarnated/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^King's Game/ })).toBeHidden();
  expect((bodies[1].excludeMalIds as number[]).sort()).toEqual([22199, 36027]);
});

test("an error can be retried", async ({ page }) => {
  await mockIdentify(page, [
    { status: 422, data: { success: false, results: [], error: "Could not download TikTok video." } },
    { data: { success: true, results: [KINGS_GAME] } },
  ]);
  await page.goto(`/?url=${encodeURIComponent(TIKTOK)}`);
  await expect(page.getByText("Could not download TikTok video.")).toBeVisible();

  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("button", { name: /^King's Game/ })).toBeVisible();
});

test("works with the keyboard alone", async ({ page }) => {
  await mockIdentify(page, [{ data: { success: true, results: [KINGS_GAME, AKAME] } }]);
  await page.goto("/");

  // Tab to the labelled link field
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press("Tab");
    if (await page.evaluate(() => document.activeElement?.id === "tiktok-url")) break;
  }
  await expect(page.getByRole("textbox", { name: "TikTok video link" })).toBeFocused();
  await page.keyboard.type(TIKTOK);
  await page.keyboard.press("Enter");

  const first = page.getByRole("button", { name: /^King's Game/ });
  await expect(first).toHaveAttribute("aria-expanded", "true"); // first result opens by default
  const second = page.getByRole("button", { name: /^Akame ga Kill/ });
  await second.focus();
  await page.keyboard.press("Enter");
  await expect(second).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(`#${await second.getAttribute("aria-controls")}`)).toBeVisible();
});

/** Wait until the result cards' fade-in has finished (axe measures contrast mid-fade otherwise). */
const cardsSettled = (page: Page) =>
  page.waitForFunction(() =>
    [...document.querySelectorAll("h3 button[aria-controls]")].every((b) => {
      for (let e: Element | null = b; e; e = e.parentElement) {
        if (parseFloat(getComputedStyle(e).opacity) < 1) return false;
      }
      return true;
    })
  );

test.describe("accessibility (axe)", () => {
  const seriousViolations = async (page: Page) =>
    (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze()).violations
      .filter((v) => v.impact === "serious" || v.impact === "critical")
      .map((v) => `${v.id}: ${v.help} — ${v.nodes.map((n) => `${n.target.join(" ")} (${n.any[0]?.message ?? ""})`).join("; ")}`);

  test("start page", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("textbox", { name: "TikTok video link" })).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });

  test("results", async ({ page }) => {
    await mockIdentify(page, [{ data: { success: true, results: [KINGS_GAME, AKAME] } }]);
    await page.goto(`/?url=${encodeURIComponent(TIKTOK)}`);
    await expect(page.getByRole("button", { name: /^King's Game/ })).toBeVisible();
    await cardsSettled(page);
    expect(await seriousViolations(page)).toEqual([]);
  });

  test("privacy page", async ({ page }) => {
    await page.goto("/privacy");
    expect(await seriousViolations(page)).toEqual([]);
  });
});
