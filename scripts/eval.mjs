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
 *   1. Relax the rate limits locally by adding to .env.local (works on Windows too):
 *        IDENTIFY_PER_IP_PER_HOUR=1000
 *        IDENTIFY_GLOBAL_PER_HOUR=1000
 *      then start `pnpm dev`. Restart it before every eval run — the result
 *      cache lives in memory and would make repeat runs look instant.
 *   2. pnpm eval                       # all fixtures
 *      pnpm eval -- --tag edited       # only one tag
 *      pnpm eval -- --exclude-tag slideshow   # skip slideshows (each slide may cost a Claude call)
 *      pnpm eval -- --base http://localhost:3000 --limit 10
 *
 * Results are written to eval/results/<timestamp>.json so runs can be compared.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
  .filter((f) => f.url && f.accept.length > 0)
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
    top1: rank === 0,
    top3: rank >= 0 && rank < 3,
    empty: ids.length === 0,
    status,
    error: data?.error ?? null,
    ms,
  };
  rows.push(row);
  const mark = row.top1 ? "✅" : row.top3 ? "🟡" : row.empty ? "⚪" : "❌";
  console.log(
    `${String(i + 1).padStart(3)}. ${mark} ${(ms / 1000).toFixed(1)}s  expected ${f.accept.join("|")}  got [${ids.join(", ")}]  ${row.topTitle ?? row.error ?? ""}`
  );
}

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
await writeFile(outFile, JSON.stringify({ base: BASE, tag: TAG, summary, rows }, null, 2));
console.log(`\nSaved ${path.relative(ROOT, outFile)}`);
