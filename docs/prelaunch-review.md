# AniTrace — pre-launch review

Date: 2026-12-08 · Scope: whole repo at `main` (`c044195`) + the live site · No code was changed.

How this was checked: code reading, `git log -p` scans, a scan of the production client bundle
(`.next/static`), `pnpm audit` / `pnpm outdated`, harmless requests against the live site
(headers, malformed input, CORS preflight, `/_next/image`), TikTok oEmbed calls, and the logs of
today's eval runs (22 fixtures, Render-like settings). No trace.moe or Claude quota was spent for
this review. Anything not verified is marked **(unverified)**.

---

## 1. Executive summary

**Safe to launch publicly now? No — but close.** Nothing leaks secrets and the login flow is sound,
but three things should be fixed first:

1. **Next.js 16.2.3 has 38 known advisories, 5 critical (RCE).** None looked reachable on this app
   (see 1.6), but the fix is a version bump.
2. **Anyone can drain the paid quotas in minutes.** One search may use up to 12 trace.moe searches;
   the limits count searches by users, not trace.moe calls. ~84 searches (≈5 minutes from a handful
   of IPs) empty the 1,000/day trace.moe key — after that, visual matching is off for everyone until
   the 24 h window frees up. The Claude "daily" cap resets whenever Render restarts the instance.
3. **The privacy notice isn't GDPR-complete** (no controller identity or contact, no legal basis, no
   non-EU transfer information, Cloudflare not listed).

**Top 5 must-fixes before launch**

| # | Fix | Effort |
|---|---|---|
| 1 | Upgrade `next` to ≥ 16.3.8 (latest 16.5.1) and rebuild (also pulls a patched `sharp`/`postcss`) | 1–2 h incl. tests + eval |
| 2 | Quota guards: count trace.moe/Claude calls (not requests) per IP and globally, add a daily trace.moe budget that survives restarts, stop the open search when the key is low | 0.5–1 day |
| 3 | Complete `/privacy` (controller, contact, legal basis, transfers, Cloudflare, Render log retention) | 2–3 h + your legal check |
| 4 | Concurrency DoS: per-IP concurrency limit + shorter queue wait (6 slow requests currently lock everyone out) | 2–3 h |
| 5 | SSRF hardening for media fetches: re-check redirect targets, no `file:` protocol for remote ffmpeg inputs, allowlist server-side TikWM URLs too, IPv6-mapped/unspecified addresses | 3–4 h |

**Biggest strategic risk: the TikWM dependency.** Every search depends on an unofficial scraper that
already blocks the server, is outside your control and outside TikTok's terms. TikTok's own oEmbed no
longer returns the caption or thumbnail (verified today), so there is no official drop-in
replacement. See Phase 2.

---

## 2. Phase 1 — Security

### 1.1 Secrets — no findings

- No `.env*` file was ever committed (`git log --all --diff-filter=A`); `.env*` and `.vercel` are
  git-ignored.
- History scan for key patterns (`sk-ant-…`, `TRACE_MOE_API_KEY=…`, `MAL_CLIENT_SECRET=…`,
  `ghp_…`): 0 hits. All 32-hex strings in history are checksums (`scripts/build-title-index.mjs`
  SHA-256, `package.json` pnpm SHA-512) or commit ids.
- Production client bundle (`.next/static`, built from today's code): no key, no key name, no
  `x-trace-key`, no Anthropic host. No `NEXT_PUBLIC_*` variables; no `process.env` in client files.
  Secrets are read only in server code (`lib/ai-identify.ts:4`, `lib/mal-auth.ts:31-58`,
  `lib/tracemoe.ts`).
- Logs: `lib/mal-auth.ts:62` logs MAL's error body on a failed token exchange — MAL error bodies
  hold no tokens, but log `res.status` only. **Low.**

### 1.2 `/api/identify` — input, SSRF, quota

| Sev | Where | Finding / scenario | Fix |
|---|---|---|---|
| **High** | `lib/rate-limit.ts:157-169`, `app/api/identify/route.ts:103-125`, `lib/identify/limits.ts` | **Quota burn.** Limits count requests: 20/IP/h, 300 global/h. Each request may use up to 12 trace.moe searches + up to 4 Claude calls (slideshows). 300 × 12 = 3,600 trace.moe searches/h allowed vs 1,000 per 24 h on the key. ~84 crafted searches (5 IPs, or one IP over ~4 h) empty the key; nothing in the app watches the remaining quota. Forged `prefetched` slideshows with 35 images maximise spend per request. | Budget in calls: a per-IP and global *trace.moe-search* budget, a daily trace.moe budget (read `/me` on start, persist), stop the open search below a reserve; Claude budget per IP too. |
| **Medium** | `app/api/identify/route.ts:133-138` | **The 1-hour result cache never stores anything on Render**: answers built from browser-sent data aren't cached (to stop cache poisoning), and on Render *every* search uses browser data because TikWM returns 403 to the server (confirmed in your Render logs). Repeat shares of a viral video cost full quota each time. | Cache by TikTok video id **plus** a hash of the media URLs the result was measured on, or cache only trace.moe-confirmed results whose frames came from the video id in the URL (needs the id check below). |
| **Medium** | `lib/rate-limit.ts:110-135`, `:172` | **Caps reset on restart.** Hourly limiters and the Claude `DailyBudget` live in memory; Render free sleeps after 15 idle minutes and restarts on each deploy, so the "daily" Claude cap is really "per wake-up". | Persist counters (small KV, e.g. Upstash Redis free tier) or at least seed the trace.moe budget from trace.moe's `/me`. |
| **Medium** | `lib/rate-limit.ts:169`, `route.ts:118` | **Cheap denial of service.** 2 concurrent jobs + 4 waiters (15 s wait). Six slow searches (long videos, ~15–60 s each) make every other user get 503 "busy". | Per-IP concurrency of 1, shorter waits, reject when the same IP already has a job queued. |
| **Medium** | `lib/frame-extractor.ts:147` (`fetch`), `:196-215` (ffmpeg download), `:81-84` | **Redirects aren't re-checked.** `fetch` follows redirects to any host, ffmpeg too; `isSafeRemoteUrl` only checks the first URL. A redirect from an allowlisted host (incl. `tikwm.com`, a third party) to an internal address would be followed. ffmpeg's whitelist includes `file` even for remote inputs, so a remote HLS/concat playlist could reference local files. Requires control of a TikTok/TikWM host → realistic only if TikWM is malicious or compromised. | `redirect: "manual"` + re-validate each hop (or `redirect: "error"`); for URL inputs use `-protocol_whitelist http,https,tcp,tls,crypto`; force `-f mp4` for downloads. |
| **Low** | `lib/safe-url.ts:6-21` | String-only check: no DNS resolution (DNS rebinding), and IPv6 forms like `[::ffff:7f00:1]` (127.0.0.1) and `[::]` pass. Mitigated for browser data by the host allowlist (`lib/identify-request.ts:26-35`). | Resolve and check the IP before connecting (custom `lookup`), add IPv4-mapped/unspecified IPv6 to the deny list. |
| **Low** | `lib/tikwm.ts:58-80` | URLs from the **server-side** TikWM response are only `isSafeRemoteUrl`-checked, not host-allowlisted like browser data. Dormant today (TikWM blocks Render). | Run `isAllowedMediaUrl` on both paths (one `toTikWMData`). |
| **Low** | `lib/identify-request.ts:78-82` | The body is read fully (`request.text()`) before its length is checked; a chunked request without `Content-Length` is buffered in memory. Cloudflare/Render may cap bodies **(unverified)**. | Read the stream with a byte cap. |
| **Low** | `lib/identify-request.ts:41-73` | A forged `prefetched` post can claim any caption/hashtags/comments for any URL. Results aren't cached (good), so the impact is limited to the forger's own answer — plus quota (above). | Check `prefetched.id` equals the video id in the URL when the URL has one. |

Verified OK: malformed JSON → 400; non-TikTok URL → 400 (`lib/tiktok-url.ts`); `excludeMalIds`
capped (50); comments/title/images capped; media URLs from the browser restricted to TikTok/TikWM
hosts; no stack traces in any error response tried.

### 1.3 ffmpeg and resources

- Timeouts: 12 s per ffmpeg run / download on Render, 35 s frame budget, 60 s request deadline;
  aborts kill ffmpeg (`SIGKILL`) and the temp dir is always removed (`frame-extractor.ts` `finally`). ✔
- Download size cap 80 MB, streamed to disk ✔ — but the **ffmpeg fallback download** (`:196-215`) has
  no size cap (bounded only by the 12 s timeout). **Low**: add `-fs 80M`.
- Memory: frames are kept as base64 data URLs in memory (15 crops ≈ 0.5–1.5 MB per search) —
  fine for 2 concurrent jobs in 384 MB. One ffmpeg at a time per job, `-threads 1` on Render. ✔
- CPU: ffmpeg on Render's fractional CPU is the throughput limit (~5–8 s per search, see Phase 3).

### 1.4 Rate limiting and client IP

- **(unverified, probably OK)** `getClientIp` (`lib/rate-limit.ts:146`) trusts `cf-connecting-ip`,
  then `true-client-ip`, then the first `X-Forwarded-For`. The live site answers through Cloudflare
  (`Server: cloudflare`, `CF-RAY`), which **sets** `CF-Connecting-IP` itself, so spoofing that header
  should not work. Not verified: whether every request reaches Render through Cloudflare, and whether
  a client-sent `True-Client-IP` survives. How to verify safely: temporarily log
  `cf-connecting-ip`/`x-forwarded-for` (not the values, just whether a forged one was replaced).
- Global and Claude caps are enforced in code (`route.ts:110`, `ai-identify.ts:32/102`) ✔ — but see
  "caps reset on restart" above.

### 1.5 MAL OAuth, cookies, CSRF

| Sev | Where | Finding | Fix |
|---|---|---|---|
| OK | `app/api/auth/mal/*`, `lib/mal-auth.ts` | PKCE (MAL only supports `plain`), random 128-bit `state` checked against an httpOnly cookie, fixed `redirect_uri` from env, popup posts only to `window.location.origin`. Tokens in httpOnly, `secure` (prod), `sameSite=lax` cookies; refresh on 401; logout clears all four cookies. | — |
| **Low** | `app/api/watchlist/route.ts:38`, `app/api/auth/mal/logout/route.ts:4` | CSRF protection relies only on `SameSite=Lax` (cross-site POSTs carry no cookies — fine in current browsers). **Logout** needs no cookie, so any site can log a user out (annoyance only). | Check `Origin`/`Sec-Fetch-Site` on all POST routes. |
| **Low** | `app/api/auth/mal/callback/route.ts:16-20` | MAL's `error` value is echoed into the redirect (`/?error=…`, URL-encoded; React escapes it) and logged. | Map to a fixed set of codes. |
| Info | `app/api/me/route.ts` | Every page load calls MAL `/users/@me` when logged in. | Fine now; cache per session later. |

### 1.6 Headers, CSP, CORS

Live headers verified: CSP, HSTS (2 years), `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`,
`Permissions-Policy`; no `X-Powered-By`. CORS: the `OPTIONS` preflight returns 204 with **no**
`Access-Control-Allow-Origin` → cross-origin calls are blocked ✔.
- **Low:** CSP allows `'unsafe-inline'` scripts (Next bootstrap + the MAL popup page). Nonces later.
- **Info:** `next.config.ts` has `allowedDevOrigins: ["192.168.178.157"]` (dev-only, harmless; local
  IP in the repo).

### 1.7 Dependencies (`pnpm audit`: 54 advisories — 5 critical, 24 high)

| Package | Advisories | Reachable here? | Action |
|---|---|---|---|
| `next` 16.2.3 | 5 critical (RCE in `next/og`, image optimizer with AVIF/SVG, `use cache`, Windows hosting), 13 high, 17 moderate, 3 low | Probably not: `/_next/image` rejects remote URLs and SVG on the live site (400), `next/og` is only used for the build-time `apple-icon`, no `use cache`, Linux host. **Not proven.** | **Upgrade to ≥ 16.3.8 (latest 16.5.1) before launch.** |
| `sharp` 0.34.5 (via next) | 3 high (libvips/librsvg/libheif) | Only through the image optimizer | Comes with the Next upgrade |
| `postcss` | 2 high, 2 moderate (source-map file read) | Build time only | Upgrade |
| `nanoid`, `source-map-js` | high | dev only | Routine |

Also outdated: `@anthropic-ai/sdk` 0.95 → 1.18 (major), `react` 19.2 → 19.3, `motion` 12 → 15.

### 1.8 GDPR

What is processed:
- **IP addresses:** Cloudflare + Render (request logs), in-memory rate-limit keys (≤ 1 h); users'
  browsers send their IP to **TikWM** directly.
- **TikTok link, caption, hashtags, public comments** (comments are other people's personal data):
  sent to AniList as search terms; captions/comments are **not** logged (`lib/log.ts`) ✔ — verified
  in today's logs (`Caption [84 chars]`).
- **Frames/slide images** → trace.moe, Anthropic. Hashtags → Anthropic.
- **MAL tokens:** httpOnly cookies only, never logged ✔.

`/privacy` gaps (**High** for a public, later ad-funded launch):
1. No controller identity (name/address) and the contact is a placeholder (`app/privacy/page.tsx:13`).
2. No legal basis per purpose (likely legitimate interest for search, contract/consent for MAL).
3. No information on transfers outside the EU (Anthropic and likely trace.moe/AniList/TikWM are
   outside the EU **(locations unverified)**) or their safeguards.
4. Cloudflare (in front of Render) isn't listed; Render's log retention isn't stated **(unverified)**.
5. TikTok commenters' data: say that public comments are processed transiently to find titles, and
   on what basis (or stop using comments — see Phase 4).
6. Ads later need a certified CMP and an updated policy (already noted in the page). ✔

---

## 3. Phase 2 — TikTok data source

### What depends on TikWM today

| Data | How it's fetched on Render | Used for | If TikWM goes away |
|---|---|---|---|
| Post info (caption, hashtags, duration, cover, video/slide URLs) | **User's browser** → `tikwm.com/api/` (`lib/tikwm-browser.ts`); the server's own call gets 403 (`lib/tikwm.ts`) | Everything | **No search works** (422 for every post) |
| Video file | Server downloads from TikTok's CDN with the URLs TikWM returned (`tiktokcdn-us.com`) | Frames | Frames gone → only text |
| Comments (top 50) | Browser → `tikwm.com/api/comment/list` | Comment candidates | Small loss (see below) |
| Comment replies | Server → `/api/comment/reply/list` — **dead on Render** (403) | — | Nothing |

Failure modes: TikWM changes its JSON, adds a captcha/Cloudflare challenge for browsers, rate-limits
users (1 req/s today), shuts down, or TikTok blocks TikWM. The CSP (`connect-src … tikwm.com`) and
the user's IP being sent to TikWM also tie the app to it.

### Legal / ToS (not legal advice)

- TikWM is an unofficial scraper; TikTok's Terms prohibit automated collection. A public, ad-funded
  app built on it carries real risk: TikTok can block it at any time and, at scale, send takedown or
  cease-and-desist letters. The risk sits mostly with TikWM, but you're knowingly relying on it.
- Users' browsers call a third party (TikWM, operator and location **unknown**) — that's a data
  transfer you must disclose; you can't sign a processing agreement with it.
- Processing commenters' text is processing third parties' personal data for which you have no
  relationship; minimising (dropping comments) lowers this.

### What each source contributes (today's eval, 20 anime posts, 18 right)

From the eval logs (`[identify] Done …` lines), where the **first answer** came from:

| Source of the right first answer | Posts |
|---|---|
| Creator hashtag / caption text | 10 (+2 that were confirmed on frames but whose hashtag alone gives the same answer) |
| Slide images read by Claude (slideshows) | 4 |
| Video frames alone | 2 |
| Comments | **0** |
| Claude vision fallback | **0** (28 calls across today's runs, none correct, none confirmed by the video) |

### Alternatives (ranked: reliability · cost · legal risk · effort · expected quality)

Quality is an **estimate** from the table above, not a measured eval run (that would cost quota —
ask first).

| # | Option | Reliability | Cost | Legal risk | Effort | Expected quality vs today (18/20) |
|---|---|---|---|---|---|---|
| 1 | **User uploads a screenshot or screen recording** (web upload now, native share later) | High (no third party) | trace.moe/Claude only | Low | M (upload UI + pipeline entry) | Recording: ~6–8/20 (frames + slides, no text). Screenshot: fewer. Good for clean scenes, weak for edits. |
| 2 | **Keep TikWM via the browser, behind `lib/video-source.ts`, with option 1 as fallback** | Low–medium | Free | Medium–high | S–M | 18/20 while TikWM works; option 1's quality when it doesn't |
| 3 | Paid TikTok data provider (scraping-as-a-service) | Medium (SLA, but same upstream) | Per call **(prices unverified)** | Medium–high (still scraping) | S (swap source) | ~18/20 |
| 4 | Native app share extension: TikTok shares only the link; the extension can't read the video. It could ask the user to share a screen recording instead | High | Free | Low | L (native app) | Like option 1 |
| 5 | Official TikTok APIs | — | — | Low | — | **Not usable:** oEmbed now returns only embed HTML (no caption, no thumbnail — verified 2026-12-08) and fails for photo posts (`400 Something went wrong`); the Display API only covers the logged-in user's own videos and the Research API is for non-commercial research **(from TikTok's docs as known; re-check)**. |
| — | Make comments optional / drop them | — | Saves AniList lookups | Lowers GDPR risk | S | No change on the eval (0 first answers) |

**Recommendation:** do 2 now (abstraction + keep TikWM), build 1 as the guaranteed fallback before
TikWM fails, and drop comments.

### Proposed `lib/video-source.ts`

```ts
export interface PostData {
  postId: string | null;            // TikTok video/photo id when known
  caption: string;                  // creator text (hashtags included)
  durationSec: number | null;
  video?: { urls: string[] };       // ordered: SD first on constrained hosts
  slides?: string[];                // photo posts
  cover?: string | null;
  comments?: { text: string; likes: number }[];   // optional, may be dropped
  origin: "server" | "browser" | "upload";
  trusted: boolean;                 // false for browser/upload → never shared-cached
}

export interface VideoSource {
  name: string;                     // "tikwm-server" | "tikwm-browser" | "upload" | "provider-x"
  fetch(input: { url?: string; prefetched?: unknown; upload?: Blob },
        ctx: { signal: AbortSignal }): Promise<PostData | null>;
}

/** Try sources in order; the identify pipeline only ever sees PostData. */
export async function resolvePost(sources: VideoSource[], input, ctx): Promise<PostData | null>;
```

The pipeline (`runIdentify`) would take `PostData` instead of `TikWMData` + `prefetched`; the host
allowlist, id check and trust flag live in the sources, so a new source never touches matching code.

---

## 4. Phase 3 — Scalability and code health

### Per-search resource use (measured today, Render-like settings)

- trace.moe: ~10 searches per search on average in the eval (221 for 22 posts; cap 12; a clear
  2-frame match stops at 2–3).
- Claude: video fallback ≤ 1 call (only when nothing is confirmed and no creator hashtag), slideshows
  ≤ 4 calls. Roughly 0.5–1 call per search on this fixture mix (~1 cent per call per your numbers).
- AniList: ~5–9 lookups per search (local limit 28/min).
- Render: ~10 s end-to-end live (4 s TikWM in the browser, ~6 s server), 2 concurrent jobs.

### What breaks first

| Daily users (~1.5 searches each) | First to break | Then | Needed |
|---|---|---|---|
| **100** (~150 searches) | **trace.moe key**: 150 × ~10 = ~1,500 > 1,000/day | Cold starts (30–60 s after 15 idle min) on Render free | Working cache (repeats are free), a bigger trace.moe plan **(prices unverified)**, Render Starter for no sleep |
| **1,000** (~1,500) | trace.moe (~15k/day); Claude cap 150/day (~750–1,500 calls) | Render throughput at peaks (2 jobs × ~6 s ≈ 20 searches/min); AniList at peaks | Paid trace.moe tier, Claude budget ~$10–15/day or cut the vision fallback, a stronger Render instance, persistent cache/limits (Redis) |
| **10,000** (~15k) | trace.moe concurrency 1 (one search at a time, ~0.3 s each → ~200k/day theoretical, but latency explodes); AniList (≈75k lookups/day ≈ 52/min avg > 28) | ffmpeg CPU on one instance; in-memory limiter/cache stop working with >1 instance | Higher trace.moe concurrency or self-hosting, AniList results cached persistently + bigger local index, a worker queue for ffmpeg, several instances with shared Redis |

Cost per identification can't be computed without trace.moe's price list **(unverified)**; the Claude
part is ~0.5–1 cent at today's mix, ~0 if the vision fallback is cut (slides still cost).

### Caching opportunities

1. **Make the result cache work on Render** (see 1.2) — highest value: viral posts get shared
   repeatedly.
2. Persist AniList id/search results (they change rarely) — removes most AniList load.
3. Cache trace.moe results per frame hash (perceptual hash) — reposts/re-uploads of the same clip.
4. Key caches by TikTok video id, not the share URL (`vm.tiktok.com/…` and full URLs differ).

### Architecture

The pipeline is mostly in `lib/identify/*`, but `runIdentify`, `identifyVideo`, `identifySlideshow`,
`identifyWithAi` and the step logic still live in `app/api/identify/route.ts` (836 lines; route files
may only export handlers). For a native app or public API:
- move the pipeline to `lib/identify/pipeline.ts` with injected dependencies (video source, trace.moe,
  AniList, Claude, clock) — the route becomes a thin HTTP adapter;
- a native app can already use the JSON/NDJSON API; a *public* API needs API keys, per-key quotas and
  a stable versioned response type.

### Tech debt

| Must fix before launch | Can wait |
|---|---|
| Next.js upgrade | `vercel.json`, `public/vercel.svg`, `process.env.VERCEL` branches (2) — Vercel leftovers |
| Quota/budget guards | Stray `package-lock.json` (pnpm is used; Render runs pnpm) + the stray `~/pnpm-lock.yaml` outside the repo |
| Result cache dead on Render | Server-side comment/reply fetching (`lib/tiktok-comments.ts`) — dead on Render |
| | `@anthropic-ai/sdk` 0.95 → 1.x; model `claude-haiku-4-5` → newer Haiku (check price) |
| | `route.ts` split (above) |

`lib/mal-oauth.ts` no longer exists ✔. `.vercel/` is local-only (git-ignored) — delete if unused.

---

## 5. Phase 4 — Features: keep / change / cut

| Feature | Verdict | Why |
|---|---|---|
| Caption/hashtag text candidates | **Keep** | Source of 10–12 of 18 right answers; free; low legal risk (creator's own text) |
| Local title index (ODbL) | **Keep** | Saves AniList lookups; resolves most hashtags; keep the ODbL attribution |
| trace.moe on video frames | **Keep** | The only way to confirm with a measured %; needs quota guards |
| Slideshow reading with Claude | **Keep, capped** | 4/4 slideshows depend on it; ≤ 4 calls per post — add a per-IP Claude budget |
| Streamed progress | **Keep** | Cheap, now generic text |
| iOS share tip | **Keep** | Core share flow; no cost |
| MAL login + Plan to Watch | **Keep (optional)** | Low cost, sound implementation; it's the only reason for cookies |
| TikTok comment mining | **Cut** (or off by default) | 0 of 18 right first answers; up to 4 AniList lookups per search; third-party personal data; extra TikWM call |
| Claude vision fallback (identify from frames) | **Cut** (or behind a flag) | 28 calls today, 0 correct; costs credit; its wrong "high confidence" answers needed extra checks |
| Server-side TikWM path + reply fetching | **Change** | Dead on Render; keep only behind `video-source.ts` |
| "Not this anime" / search again | **Keep** | Cheap, useful feedback |

---

## 6. Action plan

### Before launch (≈ 2–3 days)

| Item | Effort |
|---|---|
| Upgrade Next.js (≥ 16.3.8) + deps; run tests, e2e, eval | 2 h |
| Quota guards: budgets in trace.moe/Claude calls per IP + global, daily trace.moe budget seeded from `/me`, reserve stop | 0.5–1 d |
| Fix the result cache on Render (video id + media hash, or confirmed-only) | 3–4 h |
| Per-IP concurrency + shorter queue | 2–3 h |
| SSRF hardening (redirects, ffmpeg protocols, server-path allowlist, IPv6, body cap, `-fs`) | 3–4 h |
| `/privacy` completion + contact (and your own legal check) | 2–3 h |
| Origin/Sec-Fetch-Site check on POST routes | 1 h |
| Cut comment mining and the Claude vision fallback (then re-run the eval) | 2–3 h |

### Soon after launch

| Item | Effort |
|---|---|
| `lib/video-source.ts` abstraction | 0.5–1 d |
| Screenshot / screen-recording upload as a fallback source | 1–2 d |
| Persistent store for limits, budgets and caches (e.g. Upstash Redis) | 0.5–1 d |
| Render Starter (no cold starts), monitoring/alerts for quota and errors | 2 h + cost |
| Remove Vercel leftovers, stray lockfile, dead server-side comment code; split `route.ts` | 0.5 d |

### Later (ads and/or native app)

| Item | Effort |
|---|---|
| Certified CMP + CSP for the ad network, updated privacy notice | 1–2 d |
| Paid trace.moe tier / higher concurrency; AniList persistent cache | depends on plan |
| Native app with share extension + screen-recording flow, using the same API | weeks |
| Public API: keys, quotas, versioned responses | 2–3 d |
| CSP nonces instead of `'unsafe-inline'` | 0.5 d |

---

## 7. Could not verify

- Whether Cloudflare/Render overwrite client-sent `CF-Connecting-IP` / `True-Client-IP` /
  `X-Forwarded-For` on every request (per-IP limit bypass).
- Whether the Next.js critical advisories are reachable in this app (they look unreachable).
- trace.moe, Render and paid-provider prices; Render's log retention; where TikWM, trace.moe and
  AniList process data.
- The quality numbers for alternative sources are estimates from today's eval logs, not eval runs.
