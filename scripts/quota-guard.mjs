/**
 * trace.moe quota guard for the eval. The paid key allows 1,000 searches per
 * rolling 24 h and the LIVE app uses the same key — an eval that drains it
 * turns off visual matching for every user until usage leaves the window.
 *
 * GET /me does not spend quota.
 */
import { readFile } from "node:fs/promises";
import https from "node:https";
import path from "node:path";

/** trace.moe searches a post may spend (route caps: 12 on Render-like settings). */
export const DEFAULT_SEARCHES_PER_VIDEO = 12;
/** Slideshows search one slide per search, capped like videos (MAX_TRACE_MOE_SEARCHES). */
export const DEFAULT_SEARCHES_PER_SLIDESHOW = 12;
/** Always leave this much for the live app. */
export const DEFAULT_RESERVE = 300;

/** Worst-case searches for a list of fixtures. */
export function estimateSearches(fixtures, { perVideo = DEFAULT_SEARCHES_PER_VIDEO, perSlideshow = DEFAULT_SEARCHES_PER_SLIDESHOW } = {}) {
  return fixtures.reduce(
    (sum, f) => sum + ((f.tags ?? []).includes("slideshow") || /\/photo\//.test(f.url) ? perSlideshow : perVideo),
    0
  );
}

/**
 * Decide whether a run may start.
 * @returns {{ ok: boolean, remaining: number, after: number, message: string }}
 */
export function checkBudget(me, estimate, reserve = DEFAULT_RESERVE) {
  const remaining = me.quota - me.quotaUsed;
  const after = remaining - estimate;
  const ok = after >= reserve;
  const message = ok
    ? `trace.moe quota: ${remaining}/${me.quota} left; this run may use up to ${estimate}, leaving ≥ ${after} (reserve ${reserve}).`
    : `Refusing to run: trace.moe has ${remaining}/${me.quota} searches left, this run may use up to ${estimate}, ` +
      `which would leave ${after} — below the ${reserve} kept for the live app. ` +
      `Use --limit / --tag / --exclude-tag slideshow to run fewer posts, or wait for the 24 h window to free up.`;
  return { ok, remaining, after, message };
}

/** Read a key from the environment, then .env.local, then .env (never printed). */
export async function readEnvValue(root, name) {
  if (process.env[name]) return process.env[name];
  for (const file of [".env.local", ".env"]) {
    try {
      const text = await readFile(path.join(root, file), "utf8");
      const m = text.match(new RegExp(`^${name}=(.*)$`, "m"));
      if (m) return m[1].trim().replace(/^["']|["']$/g, "");
    } catch {
      /* file missing */
    }
  }
  return null;
}

/**
 * trace.moe /me — { quota, quotaUsed, concurrency } or null.
 * Uses node:https, not fetch: process.exit() right after a fetch trips a libuv
 * assertion on Windows (Node 25) and turns exit code 1 into 127.
 */
export function fetchQuota(key) {
  return new Promise((resolve) => {
    const req = https.get(
      "https://api.trace.moe/me",
      { headers: key ? { "x-trace-key": key } : {}, timeout: 10_000, agent: false },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (body += c));
        res.on("end", () => {
          try {
            const j = JSON.parse(body);
            if (res.statusCode !== 200 || typeof j.quota !== "number" || typeof j.quotaUsed !== "number") return resolve(null);
            resolve({ quota: j.quota, quotaUsed: j.quotaUsed, concurrency: j.concurrency });
          } catch {
            resolve(null);
          }
        });
      }
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(null));
  });
}
