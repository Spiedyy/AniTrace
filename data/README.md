# data/

## title-index.json

Compact anime titles (lowercase, letters and digits only) mapped to AniList and
MyAnimeList ids. The identify flow matches run-together hashtags such as
`#kaguyasama` against it in memory (`lib/title-index.ts`), so it needs no AniList
searches for them.

Format: `{ format, sources, entries: [[anilistId, malId, "title|synonym|…"], …] }`.

### Sources and license

- **anime-offline-database** by manami-project, release `2026-27` (last update
  2026-07-04; the project was archived that day).
  <https://github.com/manami-project/anime-offline-database>
  Licensed under the [Open Data Commons Open Database License (ODbL) v1.0](https://opendatacommons.org/licenses/odbl/1-0/)
  and the [Database Contents License (DbCL) v1.0](https://opendatacommons.org/licenses/dbcl/1-0/).
- **AniList API** top-up for anime starting on or after 2026-01-01 or not yet
  released (<https://anilist.co>).

`title-index.json` is a derived database of anime-offline-database and is
therefore made available under the **ODbL v1.0** as well. The app credits the
sources in the page footer.

### Rebuilding

1. Download the last release asset by hand (5.75 MB, sha256
   `5672cef0fd729a7f7810fc9cf7d54007612aee83fbcf44dd370359c82db6373a`):
   <https://github.com/manami-project/anime-offline-database/releases/download/2026-27/anime-offline-database-minified.json.zst>
   — keep it outside the repo.
2. `node scripts/build-title-index.mjs path/to/anime-offline-database-minified.json.zst`
   (Node ≥ 23.8 locally for zstd; refuses to build on a checksum mismatch.
   The AniList top-up takes ~1–2 minutes; add `--no-anilist` to skip it.)

Rerun step 2 now and then so newly announced anime are found.
