# AniTrace — review plan & status

Handoff from a code review (Nov 2026). Read this, plus `AGENTS.md`, before changing code.
`AGENTS.md` applies: this is Next.js 16 — check `node_modules/next/dist/docs/` before using Next APIs.

## Context (from the owner)
- Hosting: **Render free** (single instance, ~384 MB heap, sleeps after 15 min idle).
- Users: currently just the owner; goal is growth + ads. Main flow: **sharing from the TikTok app on a phone** (iOS Shortcut / Android PWA share target).
- Main pain: **edited clips are almost never identified** — results are wrong or "no anime found", sometimes even on unedited clips.
- trace.moe: paid key. Claude: prepaid credit, ~1 cent per call, no auto-recharge — protect it.
- "% match" must be **measured, not hardcoded**.
- Cares about: GDPR, security, accessibility. In git. Dead code may be removed.

## Done (first batch — verify it is committed)
- `route.ts`: removed the early "No anime found" return when trace.moe is empty (fallbacks now run; slideshow text matches survive).
- `lib/tiktok-url.ts`: accepts any `*.tiktok.com` subdomain (vt./vm./…), length cap, `isValidTikTokUrl`.
- MAL login: popup opened synchronously (`MalLoginButton.tsx`); `/api/auth/mal` clears the stale popup cookie; `popupClosePage` falls back to navigating home without an opener.
- `lib/rate-limit.ts`: per-IP (20/h), global (300/h), concurrency (2), Claude daily cap (150) — env-tunable. `lib/result-cache.ts`: 1 h cache of successful identify responses.
- `lib/safe-url.ts` + ffmpeg `-protocol_whitelist`; streamed video download (80 MB cap); debug images dev-only; security headers in `next.config.ts`; stricter input validation (`lib/identify-request.ts`, watchlist).
- Pure helpers moved to `lib/matching.ts` (unchanged logic). Dead code removed. `ShareFromTikTokTip.tsx` intentionally **kept** (to be rendered, see below).
- Tests: Vitest (`pnpm test`, 88 tests). Eval: `pnpm eval` + `eval/fixtures.json`.
- Open manual step: delete `lib/mal-oauth.ts` if it still exists (unused).

## Rules for the next work
1. First: `pnpm install`, `pnpm test`, then commit on a branch.
2. **Get an eval baseline before changing any matching logic.** Fill `eval/fixtures.json` (20–30 real TikToks, tagged plain/edited/mirrored/reaction/slideshow), set `IDENTIFY_PER_IP_PER_HOUR=1000` and `IDENTIFY_GLOBAL_PER_HOUR=1000` in `.env.local`, restart `pnpm dev`, run `pnpm eval`. Re-run after each matching change and compare `eval/results/*.json`. Ask the owner before spending a lot of quota.
3. Incremental changes, keep tests green, add tests for every fix. No big rewrites beyond what's listed.

## Status (updated 2026-11-30)
- Done: first batch committed; items **1** (band + mirrored band frames), **2** (text proposes, video confirms; `lib/identify/*`), **3** (comment strength levels), **4** (client disconnect stops ffmpeg/downloads/searches; Jikan removed; duplicate comment pass and hashtag-split explosion gone with the rewrite; trace.moe stays sequential — concurrency 1), **5** (slideshows: trace.moe first, Claude only on unmatched slides, max 4, cover slide last; trace.moe capped at 12 per post), **6** (streamed progress stages; save button on the card + "Log in to save"; undo + "Search again"; iOS share tip restored). **7** (accessibility: accordion button with aria-expanded/aria-controls, labelled search input in a role="search" form with inputMode url + Paste, toast role="status", WCAG AA text colours in light and dark, CSS variables defined), **8** (/privacy page naming TikWM, trace.moe, Anthropic, AniList, MAL, Render; captions/comments redacted from logs unless IDENTIFY_VERBOSE_LOGS=1; contact address still a placeholder), **9** (Playwright E2E on a Pixel 7 viewport with mocked APIs: share autostart, hide/undo, search again, error retry, keyboard, axe on 3 pages — `pnpm e2e`).
- Deploy (2026-11-30): live on Render. TikWM refuses Render's IPs (HTTP 403), so the page fetches the post from TikWM in the user's browser and sends it along (validated server-side, never cached). Frame budget 35 s / search 60 s on Render. `/api/health` shows the live commit. Extra: local title index (`data/title-index.json`, ODbL), AniList batching/limiter, Jikan timeout, eval quota guard.
- Eval (14 fixtures): baseline 2/10 → 12/14 top-1, but the last run had no trace.moe quota (text only). Rerun after the quota frees up: restart `pnpm dev`, `pnpm eval -- --dry-run`, then `pnpm eval`.
- trace.moe key: 1,000 searches / 24 h, **concurrency 1**, shared with the live app (item 4's "2 at a time" is not possible).
- Eval 2026-12-03 (19 fixtures, first with trace.moe quota): 10/19 top-1. Fixes on branch `fix/visual-ranking-anilist-budget`: visual groups ranked by frames seen (not average similarity); AniList keeps 4/28 points/min for id lookups; `/api/health` reports `traceMoeSearchesPerPost` so the eval estimate matches the server. Edited fixtures (Render sampling): 6/8 top-1, 7/8 top-3, 0 empty. Remaining misses: the AI's "high confidence" guess (unverified) outranks a single-frame visual hit (#3 Hyakkano 88% came 2nd behind "Jujutsu Kaisen"; #9 "Wind Breaker"); slideshows/recommendations 0/9 — but that run had a broken Claude key and the slide reader swallowed the error; with a working key slideshows are **4/4 top-1** (slide reads now log their failures). Still open there: only 4 slides read per post (budget), and unconfirmed single-slide visual hits (72–88%, all wrong) fill the rest of the list. Fixed since: Claude's guess is checked against the video before it can rank (edited 7/8 top-1). The two `#demvamps` music videos now expect DemVAMPS (MAL 65170, owner's call), so the eval has **no negative fixtures** left — add a few real non-anime posts. Single-frame hits are NOT hidden: with Render sampling the right anime is sometimes seen on one frame only.
- Speed (2026-12-03, live on Render, same post): 41 s → 10 s. ffmpeg made one run per crop (15 per video, ~8 s each on Render's CPU, decoding TikTok's 1080p HEVC file) and hit the 35 s frame budget. Now: one run per moment for all crops, `-threads 1`, SD (576p H.264) file first on constrained hosts, comments requested while the post loads, band crops searched as they are made (latest moment first) with ffmpeg stopped on a 2-moment match. Edited eval with SD first: 7/8 top-1, same misses as with HD (#9 Aharen).
- Full eval 2026-12-05 (19 fixtures, Render sampling, all fixes): **17/19 top-1** (first run 2026-12-03: 10/19), 0 empty, median 9 s locally. Slideshows 4/4, music videos 2/2, edited 7/8. Both misses are a single-frame visual hit just over 80% while the right anime never appeared in a sampled frame: #1 (4.5-min recommendation video, 5 moments) → DAN DA DAN 81%; #9 → Aharen 83%. The one correct single-frame-only answer so far scored 89.8% (Hyakkano) — a higher bar for single-frame answers may help, but 3 data points are too few to set it.
- Follow-ups from 2026-12-03/05: add no-anime fixtures (none left) and more edited clips before tuning the single-frame bar; let posts with text suggestions also search while frames are made (changes which frames the check uses → needs an eval).
- Next: owner tests the live site on a phone; eval rerun when trace.moe quota is back; privacy contact address; ESLint config. Later: second video source, CMP + CSP before ads.

## Next batch (this month), in order
1. **Frame sampling for edits** (`lib/frame-extractor.ts`): on Render only 3 timestamps × `full`/`bottomRight` are searched; `center` is never used (scene detection off). Add a 16:9 band crop of the 9:16 frame (`crop=iw:trunc(iw*9/32)*2:0:trunc((ih-iw*9/16)/4)*2`) and an `hflip` variant; use `["band","full","bandFlip"]` on constrained hosts and 5 timestamps. Measure with the eval.
2. **Text proposes, video confirms** (+ measured %): text/hashtag/comment/AI candidates currently end the search with hardcoded similarity (0.70–0.93) and no visual check (`route.ts` early exits; `titleOverlap` passes on one 4+ letter word). Change to: resolve candidates via AniList (one query gives AniList id + `idMal` + display fields), verify with trace.moe **restricted to that anime** (confirm the `anilistID` search parameter in trace.moe's API docs first), accept with the measured similarity. Unverified candidates: `similarity: null`, `matchSource: "text"`, shown as "Suggested by comments" with no % badge, ranked below verified ones. Do this while splitting `route.ts` into `lib/identify/{candidates,verify,resolve,rank}.ts`.
3. Comment candidates (`lib/tiktok-comments.ts`): plain replies and non-question threads are all marked `fromNamePattern: true`; `extractItsTitle` catches phrases like "it's so peak". Add a strength level.
4. Performance: stop orphaned ffmpeg when an early exit answers (pass an `AbortSignal` into `extractFrames`); run trace.moe searches 2 at a time (check tier concurrency via `/me`); use Jikan `/anime/{id}` not `/full`; drop the duplicate strong-comment pass (step "5e-ii"); cap hashtag-split lookups.
5. Slideshows: call Claude only for slides without a trace.moe hit, max 4 per post.
6. UX: real progress via streamed stages (NDJSON) instead of the 45 s timer; "Add to Plan to Watch" visible on the card (logged out → "Log in to save", then complete after login); undo for "Not this anime" and an always-visible "Search again"; render `ShareFromTikTokTip` on iOS when not opened from a share.
7. Accessibility: card header as `<button aria-expanded>`, labelled input with `inputMode="url"` (+ a Paste button), toast `role="status"` with wrapping, tertiary text `#71717a` for contrast, define `--color-background-tertiary` / `--color-bg-secondary` or reuse existing vars.
8. GDPR: add `/privacy` naming processors (TikWM, trace.moe, Anthropic, Jikan/AniList, MAL, Render); log steps/counts only, not captions/comments. Before ads in the EU: a certified consent platform (CMP) and an updated CSP.
9. E2E: Playwright with a mocked API on a mobile viewport (share `?url=` autostarts, dismiss/undo/search again, error retry, keyboard nav, axe check).

## Later
Render Starter once ads start (no cold starts); CMP + ads; Upstash only if multi-instance; wrap TikWM behind `lib/video-source.ts` so a second source can be added.
