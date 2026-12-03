#!/usr/bin/env node
/**
 * Success-rate eval for AniTrace.
 *
 * Sends every TikTok in eval/fixtures.json to a running AniTrace server and
 * reports top-1 / top-3 accuracy, "no result" rate and latency, overall and
 * per tag (edited, mirrored, reaction, slideshow, …).
 *
 * This hits the REAL upstream APIs: it costs trace.moe searches and possibly
 * Claude credit (~1 cent per AI call). Run it on purpose, not in CI.
 *
 * trace.moe: the key allows 1,000 searches per rolling 24 h and the LIVE app
 * shares it. The eval checks /me first (free), refuses to start when the run
 * could leave less than --reserve (default 300), stops early if the reserve is
 * reached mid-run, and reports what it spent.
 *
 *   1. Add to .env.local (works on Windows too):
 *        IDENTIFY_PER_IP_PER_HOUR=1000
 *        IDENTIFY_GLOBAL_PER_HOUR=1000
 *        ANITRACE_CONSTRAINED=1     # same frame sampling + search cap (12/post) as Render
 *      then start `pnpm dev`. Restart it before every eval run — the result
 *      cache lives in memory and would make repeat runs look instant.
 *   2. pnpm eval -- --dry-run         # show quota + worst-case cost, send nothing
 *      pnpm eval                       # all fixtures
 *      pnpm eval -- --tag edited       # only one tag
 *      pnpm eval -- --exclude-tag slideshow   # skip slideshows (each slide may cost a Claude call)
 *      pnpm eval -- --base http://localhost:3000 --limit 10
 *      pnpm eval -- --reserve 500      # keep more for the live app
 *
 * Fixtures: expectedMalId (+ acceptMalIds) for anime posts; expectNoAnime: true for
 * posts without anime (music videos) — any result counts as wrong.
 *
 * Results are written to eval/results/<timestamp>.json so runs can be compared.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_RESERVE,
  checkBudget,
  estimateSearches,
  fetchQuota,
  getJson,
  readEnvValue,
  searchesPerPost,
} from "./quota-guard.mjs";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const BASE = arg("base", process.env.EVAL_BASE_URL ?? "http://localhost:3000");
const TAG = arg("tag", null);
const EXCLUDE_TAG = arg("exclude-tag", null);
const LIMIT = Number(arg("limit", "0")) || Infinity;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const fixtures = JSON.parse(await readFile(path.join(ROOT, "eval", "fixtures.json"), "utf8"))
  .map((f) => ({
    ...f,
    // acceptMalIds: any of these counts as correct (franchises with several seasons,
    // recommendation videos and slideshows that show several anime).
    accept: [f.expectedMalId, ...(f.acceptMalIds ?? [])].filter((id) => Number.isInteger(id) && id > 0),
  }))
  // expectNoAnime: a negative fixture (music video, real-life clip) — the right answer is "nothing".
  .filter((f) => f.url && (f.accept.length > 0 || f.expectNoAnime === true))
  .filter((f) => !TAG || (f.tags ?? []).includes(TAG))
  .filter((f) => !EXCLUDE_TAG || !(f.tags ?? []).includes(EXCLUDE_TAG))
  .slice(0, LIMIT);

if (fixtures.length === 0) {
  console.error("No usable fixtures. Fill eval/fixtures.json with real URLs + expectedMalId (see the example entry).");
  process.exit(1);
}

/**
 * POST JSON with node:http instead of fetch: Node's fetch gives up waiting for
 * response headers after 300 s, while the server keeps working — the orphaned
 * request then holds a concurrency slot and the next fixture gets a 503.
 */
function postJson(url, body, timeoutMs = 15 * 60_000) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = (u.protocol === "https:" ? https : http).request(
      u,
      { method: "POST", headers: { "Content-Type": "application/json" }, timeout: timeoutMs },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (text += c));
        res.on("end", () => {
          try {
            resolve({ status: res.statusCode ?? 0, data: JSON.parse(text) });
          } catch {
            resolve({ status: res.statusCode ?? 0, data: { success: false, results: [], error: text.slice(0, 200) } });
          }
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error(`client timeout after ${timeoutMs / 1000}s`)));
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
}

// ── trace.moe quota guard ───────────────────────────────────────────────────
const RESERVE = Number(arg("reserve", String(DEFAULT_RESERVE)));
const DRY_RUN = args.includes("--dry-run");
const traceKey = await readEnvValue(ROOT, "TRACE_MOE_API_KEY");
const quotaBefore = await fetchQuota(traceKey);
const health = await getJson(`${BASE}/api/health`);
const perPost = searchesPerPost(health);
if (health?.traceMoeSearchesPerPost == null) {
  console.warn(`Server didn't report its trace.moe cap (${health ? "older build" : "not reachable"}) — assuming ${perPost} per post.`);
}
const estimate = estimateSearches(fixtures, { perVideo: perPost, perSlideshow: perPost });
if (!quotaBefore) {
  console.error("Could not read trace.moe /me (no key or API down) — refusing to run blind.");
  process.exit(1);
}
const budget = checkBudget(quotaBefore, estimate, RESERVE);
console.log(budget.message);
if (quotaBefore.concurrency != null) console.log(`trace.moe concurrency for this key: ${quotaBefore.concurrency}`);
if (!budget.ok) process.exit(1);
if (DRY_RUN) {
  console.log(`Dry run: ${fixtures.length} fixture(s) would be sent to ${BASE}. Nothing sent.`);
  process.exit(0);
}

console.log(`Evaluating ${fixtures.length} fixture(s) against ${BASE}\n`);

const rows = [];
for (const [i, f] of fixtures.entries()) {
  const started = Date.now();
  let status = 0;
  let data = null;
  try {
    ({ status, data } = await postJson(`${BASE}/api/identify`, { url: f.url }));
  } catch (err) {
    data = { success: false, results: [], error: String(err) };
  }
  const ms = Date.now() - started;
  const ids = (data?.results ?? []).map((r) => r.malId);
  const rank = ids.findIndex((id) => f.accept.includes(id));
  const row = {
    url: f.url,
    tags: f.tags ?? [],
    expectedMalId: f.expectedMalId,
    acceptMalIds: f.accept,
    gotMalIds: ids,
    topTitle: data?.results?.[0]?.title ?? null,
    topSimilarity: data?.results?.[0]?.similarity ?? null,
    negative: f.expectNoAnime === true,
    top1: f.expectNoAnime ? ids.length === 0 : rank === 0,
    top3: f.expectNoAnime ? ids.length === 0 : rank >= 0 && rank < 3,
    // "no result" only counts as a miss when an anime was expected
    empty: ids.length === 0 && !f.expectNoAnime,
    status,
    error: data?.error ?? null,
    ms,
  };
  rows.push(row);
  const mark = row.top1 ? "✅" : row.top3 ? "🟡" : row.empty ? "⚪" : "❌";
  console.log(
    `${String(i + 1).padStart(3)}. ${mark} ${(ms / 1000).toFixed(1)}s  expected ${f.expectNoAnime ? "no anime" : f.accept.join("|")}  got [${ids.join(", ")}]  ${row.topTitle ?? row.error ?? ""}`
  );

  // Stop before eating into the live app's reserve (the estimate can be wrong).
  const now = await fetchQuota(traceKey);
  if (now && now.quota - now.quotaUsed < RESERVE && i < fixtures.length - 1) {
    console.warn(
      `\nStopping early: only ${now.quota - now.quotaUsed} trace.moe searches left (reserve ${RESERVE}). ` +
      `${fixtures.length - i - 1} fixture(s) not run.`
    );
    break;
  }
}

const quotaAfter = await fetchQuota(traceKey);
// Approximate: old usage can leave the rolling 24 h window during the run.
const spent = quotaAfter ? Math.max(0, quotaAfter.quotaUsed - quotaBefore.quotaUsed) : null;
console.log(
  `\ntrace.moe: spent ≈ ${spent ?? "?"} search(es) this run; ` +
  `${quotaAfter ? quotaAfter.quota - quotaAfter.quotaUsed : "?"} left of ${quotaBefore.quota}.`
);

function summarize(list) {
  const n = list.length || 1;
  const sorted = list.map((r) => r.ms).sort((a, b) => a - b);
  const pct = (k) => `${((list.filter((r) => r[k]).length / n) * 100).toFixed(0)}%`;
  return {
    n: list.length,
    top1: pct("top1"),
    top3: pct("top3"),
    wrongTop1: `${((list.filter((r) => !r.top1 && !r.empty).length / n) * 100).toFixed(0)}%`,
    noResult: pct("empty"),
    medianS: +(sorted[Math.floor(sorted.length / 2)] / 1000).toFixed(1),
    p90S: +(sorted[Math.floor(sorted.length * 0.9)] / 1000).toFixed(1),
  };
}

const byTag = {};
for (const tag of new Set(rows.flatMap((r) => r.tags))) {
  byTag[tag] = summarize(rows.filter((r) => r.tags.includes(tag)));
}

const summary = { overall: summarize(rows), byTag };
console.log("\nOverall:");
console.table([summary.overall]);
if (Object.keys(byTag).length) {
  console.log("By tag:");
  console.table(byTag);
}

const outDir = path.join(ROOT, "eval", "results");
await mkdir(outDir, { recursive: true });
const outFile = path.join(outDir, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
await writeFile(
  outFile,
  JSON.stringify(
    {
      base: BASE,
      tag: TAG,
      excludeTag: EXCLUDE_TAG,
      traceMoe: {
        before: quotaBefore,
        after: quotaAfter,
        spent,
        // a run with quota trouble is not comparable to others
        quotaErrors: rows.filter((r) => /quota/i.test(String(r.error))).length,
      },
      summary,
      rows,
    },
    null,
    2
  )
);
console.log(`\nSaved ${path.relative(ROOT, outFile)}`);
