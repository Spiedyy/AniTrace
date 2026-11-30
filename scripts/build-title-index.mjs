#!/usr/bin/env node
/**
 * Build data/title-index.json — every anime title (and synonym) in compact form
 * ("kaguyasamaloveiswar"), mapped to its AniList and MAL ids. The identify flow
 * matches run-together hashtags against it in memory, so it needs no AniList
 * searches (AniList allows only ~30/minute).
 *
 * Sources:
 *   1. anime-offline-database (manami-project), ODbL 1.0 + DbCL 1.0.
 *      The project was archived on 2026-07-04; download the last release by hand:
 *      https://github.com/manami-project/anime-offline-database/releases/download/2026-27/anime-offline-database-minified.json.zst
 *      (sha256 5672cef0fd729a7f7810fc9cf7d54007612aee83fbcf44dd370359c82db6373a)
 *   2. AniList API top-up for anime starting after the archive (or not yet aired),
 *      ~10–30 requests, paced under AniList's rate limit.
 *
 * Usage (local, Node ≥ 23.8 for zstd):
 *   node scripts/build-title-index.mjs path/to/anime-offline-database-minified.json.zst
 *   node scripts/build-title-index.mjs path/to/file.json.zst --no-anilist   # offline only
 *
 * The output is a derived database: it stays under ODbL (see data/README.md).
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const EXPECTED_SHA256 = "5672cef0fd729a7f7810fc9cf7d54007612aee83fbcf44dd370359c82db6373a";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "data", "title-index.json");
/** Top up from AniList everything that starts on/after this date (YYYYMMDD) or has no date yet. */
const TOPUP_FROM = 20260101;

const args = process.argv.slice(2);
const input = args.find((a) => !a.startsWith("--"));
const useAniList = !args.includes("--no-anilist");
if (!input) {
  console.error("Usage: node scripts/build-title-index.mjs <anime-offline-database-minified.json.zst> [--no-anilist]");
  process.exit(1);
}

/** Must stay identical to compactTitle() in lib/identify/resolve.ts. */
const compact = (s) => (s ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");
/** Each title plus its "&" → "and" form ("BEAT & MOTION" is tagged #beatandmotion). */
const keysFor = (titles) => {
  const keys = new Set();
  for (const t of titles) {
    if (!t) continue;
    for (const k of [compact(t), compact(t.replace(/&/g, " and "))]) {
      if (k.length >= 3 && k.length <= 120) keys.add(k);
    }
  }
  return [...keys];
};
const idFrom = (sources, host) => {
  const m = sources.map((s) => s.match(new RegExp(`^https://${host}/anime/(\\d+)`))).find(Boolean);
  return m ? Number(m[1]) : null;
};

// ── 1. anime-offline-database ───────────────────────────────────────────────
const raw = await readFile(input);
const sha = createHash("sha256").update(raw).digest("hex");
if (sha !== EXPECTED_SHA256) {
  console.error(`Checksum mismatch: got ${sha}, expected ${EXPECTED_SHA256}. Refusing to build.`);
  process.exit(1);
}
const db = JSON.parse(zlib.zstdDecompressSync(raw).toString("utf8"));
console.log(`anime-offline-database ${db.lastUpdate}: ${db.data.length} entries`);

/** Format codes kept in the index (tie-break: a TV series beats a special with the same title). */
const FORMAT_CODE = { TV: "T", TV_SHORT: "T", ONA: "N", MOVIE: "M", OVA: "O", SPECIAL: "S", MUSIC: "X", UNKNOWN: "U" };

/** anilistId → { mal, keys:Set, format, year } */
const byAniList = new Map();
let skippedAdult = 0;
for (const e of db.data) {
  const anilist = idFrom(e.sources ?? [], "anilist\\.co");
  const mal = idFrom(e.sources ?? [], "myanimelist\\.net");
  if (!anilist || !mal) continue;
  if ((e.tags ?? []).includes("hentai")) { skippedAdult++; continue; }
  byAniList.set(anilist, {
    mal,
    keys: new Set(keysFor([e.title, ...(e.synonyms ?? [])])),
    format: FORMAT_CODE[e.type] ?? "U",
    year: e.animeSeason?.year ?? 0,
  });
}
console.log(`  kept ${byAniList.size} with both AniList and MAL ids (skipped ${skippedAdult} adult)`);

// ── 2. AniList top-up ───────────────────────────────────────────────────────
async function anilistPage(page, filter) {
  const query = `query ($page: Int) {
    Page(page: $page, perPage: 50) {
      pageInfo { hasNextPage }
      media(type: ANIME, isAdult: false, ${filter}) {
        id idMal format seasonYear startDate { year } title { romaji english } synonyms
      }
    }
  }`;
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables: { page } }),
    });
    if (res.status === 429) {
      const wait = (Number(res.headers.get("retry-after")) || 30) * 1000;
      console.log(`  AniList 429 — waiting ${wait / 1000}s`);
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }
    if (!res.ok) throw new Error(`AniList ${res.status}`);
    return (await res.json()).data.Page;
  }
  throw new Error("AniList kept rate-limiting");
}

if (useAniList) {
  let added = 0;
  let merged = 0;
  for (const filter of [`startDate_greater: ${TOPUP_FROM}`, "status: NOT_YET_RELEASED"]) {
    for (let page = 1; page <= 40; page++) {
      const p = await anilistPage(page, filter);
      for (const m of p.media) {
        if (!m.idMal) continue;
        const keys = keysFor([m.title.romaji, m.title.english, ...(m.synonyms ?? [])]);
        const entry = byAniList.get(m.id);
        const format = FORMAT_CODE[m.format] ?? "U";
        const year = m.seasonYear ?? m.startDate?.year ?? 0;
        if (entry) {
          keys.forEach((k) => entry.keys.add(k));
          if (entry.format === "U") entry.format = format;
          if (!entry.year) entry.year = year;
          merged++;
        } else {
          byAniList.set(m.id, { mal: m.idMal, keys: new Set(keys), format, year });
          added++;
        }
      }
      process.stdout.write(`\r  AniList ${filter}: page ${page}`);
      if (!p.pageInfo.hasNextPage) break;
      await new Promise((r) => setTimeout(r, 2_500)); // ~24 requests/minute
    }
    process.stdout.write("\n");
  }
  console.log(`  AniList top-up: ${added} new, ${merged} merged`);
}

// ── Write ───────────────────────────────────────────────────────────────────
const entries = [...byAniList.entries()]
  .filter(([, v]) => v.keys.size > 0)
  .sort((a, b) => a[0] - b[0])
  .map(([anilist, v]) => [anilist, v.mal, [...v.keys].join("|"), v.format, v.year]);

await mkdir(path.dirname(OUT), { recursive: true });
await writeFile(
  OUT,
  JSON.stringify({
    format: "[anilistId, malId, 'compacttitle|compactsynonym|…', formatCode T=TV/TV_SHORT N=ONA M=MOVIE O=OVA S=SPECIAL X=MUSIC U=unknown, year (0 = unknown)]",
    sources: [
      { name: "anime-offline-database", url: db.repository, lastUpdate: db.lastUpdate, license: db.license },
      ...(useAniList ? [{ name: "AniList API", url: "https://anilist.co", fetched: new Date().toISOString().slice(0, 10) }] : []),
    ],
    entries,
  })
);
const size = (await readFile(OUT)).length;
console.log(`Wrote ${path.relative(ROOT, OUT)}: ${entries.length} anime, ${(size / 1024 / 1024).toFixed(1)} MB`);
