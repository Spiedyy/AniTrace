# AniTrace — end goal (for now)

Agreed with the owner on 2026-12-08. This is the basis for what we build next and what we don't.
Details and evidence: `docs/prelaunch-review.md`, `docs/review-plan.md`.

## The goal

**A growing public web app (PWA)** that tells people which anime is in a TikTok they share — fast,
honest ("no anime found" beats a wrong answer), and cheap to run.

- **Who:** anime fans on their phones, sharing from the TikTok app (iOS Shortcut / Android share
  target) or pasting a link.
- **Scale target (12 months):** a few hundred to a few thousand users a day.
- **Money:** ads later, once there is traffic. **Budget until then: €10–50 per month** for hosting,
  trace.moe and Claude together.
- **Not now:** a native app, a public API, accounts of our own. The code should not block them
  (see "Built to grow" below), but we don't build them yet.

## What "good" means (measured with `pnpm eval`)

| Measure | Now (2026-12-08, 22 fixtures) | Target before public launch |
|---|---|---|
| Right first answer | 20/22 | ≥ 90% on a larger fixture set (40+ posts, incl. 5+ without anime) |
| Wrong answers | 0 | ≤ 5% — "no anime found" is preferred over a guess |
| Time to answer (live, warm) | ~10 s | ≤ 12 s; no cold starts once on a paid Render plan |

## Features at launch

| Keep | Why |
|---|---|
| Hashtag / caption matching + local title index | Source of most right answers; free |
| trace.moe on video frames | The only measured confirmation (% badge) |
| Slideshow reading with Claude (≤ 4 slides) | All slideshows depend on it |
| Comment mining | Owner's choice. Contributed 0 of 18 right answers in the eval, so it must stay cheap: low AniList priority (done), no reply fetching, and it must be named in the privacy notice |
| MAL login + "Plan to Watch" | Optional; the only reason for cookies |
| Streamed progress (generic text), iOS share tip, "Not this anime" / search again | Core share flow |

| Cut | Why |
|---|---|
| Claude vision fallback ("which anime is this?" from frames) | 0 of 28 calls right in the eval; costs credit |

## TikTok data: the plan (proposed — owner to confirm)

Keep working the current way, but make it replaceable, so a TikWM outage or block costs a day of
work instead of the whole app:

1. **Keep TikWM via the user's browser** as the main source (works today, free).
2. **Put it behind `lib/video-source.ts`** — the identify pipeline only sees "post data", never TikWM.
3. **Add a fallback the app controls: screenshot / screen-recording upload.** Lower accuracy on
   edits (no caption/hashtags), but it always works and carries little legal risk.
4. **Keep a paid TikTok data provider as plan B** (same idea as TikWM, with an SLA; costs per call,
   still scraping) — only if TikWM breaks and upload isn't enough.
5. **Don't build on TikTok's official APIs**: oEmbed no longer returns caption or thumbnail
   (checked 2026-12-08), and the other APIs don't cover other people's videos for commercial use.

## Built to grow (without building it yet)

- The identify pipeline moves out of `app/api/identify/route.ts` into `lib/identify/pipeline.ts`, so a
  future native app or API can reuse it unchanged.
- Limits, budgets and the result cache move to a small persistent store when we leave a single
  instance (e.g. Upstash Redis free tier).
- Upgrades follow usage, inside the budget: Render Starter first (no cold starts), then a larger
  trace.moe plan when the daily searches run out.

## Before public launch (from the pre-launch review)

1. ~~Next.js upgrade~~ — done 2026-12-08 (16.5.1, `pnpm audit` clean).
2. Quota guards that count trace.moe/Claude calls per IP and per day, and survive restarts.
3. Make the result cache work on Render (repeat shares free).
4. Per-IP concurrency limit (stop one user from making everyone wait).
5. SSRF hardening of media downloads (redirects, ffmpeg protocols, IPv6, body cap).
6. Complete `/privacy` (operator, contact, legal basis, transfers, Cloudflare, comments) — the
   contact address is needed for this.
7. Cut the Claude vision fallback; keep comments cheap (above).
8. Grow the eval to 40+ posts, incl. no-anime ones.

## Open decisions

- Confirm the TikTok data plan above.
- Privacy contact address (and the operator name to show).
- When to move to Render Starter (≈ when cold starts start costing users).
