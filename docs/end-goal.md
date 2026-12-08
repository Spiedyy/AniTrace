# AniTrace — end goal

Agreed with the owner on 2026-12-08 (three rounds of questions). This is the basis for what we build
and, just as important, in which order. Evidence and details: `docs/prelaunch-review.md`,
`docs/review-plan.md`.

## Vision

**"What anime is this?" answered in one tap, from wherever people watch clips** — starting with TikTok,
later YouTube Shorts, Instagram Reels and X — and then helping them **watch it** (where to stream it)
and **keep it** (save it to a list).

- **For:** casual viewers first (one tap, no account, a clear answer or an honest "no anime found");
  depth for anime fans behind a tap (episode, details, lists).
- **Form:** a public web app / PWA. **No native app** for now — revisit only if the web app really
  takes off.
- **Scale (12 months):** a few hundred to a few thousand users a day.
- **Language:** English first; UI built so other languages (e.g. Spanish, Portuguese) can be added.
- **Pace and budget:** a few hours a week; €10–50 per month until revenue pays for more.

The pace is the main constraint: everything below is ordered so each step is small, useful on its
own, and doesn't need the next one.

## Roadmap

### Phase 0 — Public launch (TikTok, web)

From the pre-launch review:
1. ~~Next.js upgrade~~ — done 2026-12-08 (16.5.1, `pnpm audit` clean).
2. Quota guards counting trace.moe/Claude calls per IP and per day, surviving restarts.
3. Make the result cache work on Render (repeat shares free).
4. Per-IP concurrency limit.
5. SSRF hardening of media downloads.
6. Cut the Claude vision fallback (0/28 right); keep comment mining cheap.
7. Complete `/privacy` (operator, contact, legal basis, transfers, Cloudflare, comments).
8. Grow the eval to 40+ posts incl. 5+ without anime.
9. `lib/video-source.ts`, so the TikTok source (TikWM) can be swapped — and YouTube can plug in (phase 2).

**Launch bar:** ≥ 90% right first answer on the larger eval, ≤ 5% wrong, ≤ 12 s warm.

### Phase 1 — Where to watch (first after launch)

Show where the anime can be streamed in the user's country (Crunchyroll, Netflix, …) on the result
card. Helps every user, and it's the first income: **affiliate links**, which need no ad cookies.
Open questions: data source for streaming availability (AniList has external/streaming links per
anime; region data may need another source — to research), which affiliate programs accept a small
app.

### Phase 2 — YouTube Shorts

Second platform, chosen because YouTube has an official API (title/description/thumbnail): lowest
legal and technical risk. Plugs in as a new `video-source`. Then reassess Instagram Reels and X (no
usable official API → scraping again, like TikWM).

### Phase 3 — Saving and accounts

- Now: save to MAL (exists). Next: AniList, and a search history on the device (no server data).
- Later: **own accounts** (sign-in, synced history and lists). Needs a database, more GDPR work and
  privacy-notice updates — only once there are regular users asking for it.

### Phase 4 — Growth channels

In order of risk and effort: word of mouth + good result pages (SEO) → **Discord / Telegram bot**
(reuses the identify API) → **browser extension** (button on TikTok/YouTube/X on desktop).

### Phase 5 — More revenue

Once there is steady traffic: **display ads** (needs a certified consent platform + CSP update),
**premium tier** (no ads, more searches, history — needs accounts), **API subscriptions** with rate
limits (needs accounts, API keys, billing), **donations/tips** (can come any time; trivial).

## Features

| Keep | Why |
|---|---|
| Hashtag / caption matching + local title index | Most right answers; free |
| trace.moe on video frames | The only measured confirmation (% badge, episode) |
| Slideshow reading with Claude (≤ 4 slides) | All slideshows depend on it |
| Comment mining | Owner's choice; contributed 0 of 18 right answers in the eval, so keep it cheap (low AniList priority — done; no reply fetching) and named in the privacy notice |
| MAL login + Plan to Watch | Saving is part of the vision |
| Streamed progress, iOS share tip, "Not this anime" / search again | Core share flow |

| Cut | Why |
|---|---|
| Claude vision fallback (identify from frames) | 0 of 28 calls right; costs credit |

## TikTok data plan (proposed — not yet confirmed)

Keep the current way working, make it replaceable:
1. TikWM via the user's browser stays the main source (free, works today).
2. Behind `lib/video-source.ts` (phase 0, item 9).
3. Screenshot / screen-recording upload as a fallback the app controls — also covers clips from any
   other app. Lower accuracy on edits (no caption/hashtags).
4. Plan B: a paid TikTok data provider, only if TikWM breaks and upload isn't enough.
5. Not TikTok's official APIs: oEmbed no longer returns caption or thumbnail (checked 2026-12-08).

## Ideas parked for later (owner: "come back to this later")

- **Answering "what anime is this?" comments on TikTok.** Fast growth, but TikTok bans automated
  accounts (and may block links to the domain). Options when we come back: skip it, manual replies
  with an AniTrace "copy answer + link" helper, or a bot with that risk accepted.
- Identify the song / OP-ED in an edit.
- Exact episode + timestamp shown more prominently (trace.moe already returns it for confirmed matches).
- More platforms: Instagram Reels, X.
- Native app with a share extension.

## Open decisions

- Confirm the TikTok data plan above.
- Privacy contact address and the operator name to show.
- When to move to Render Starter (≈ when cold starts start costing users).
- Where-to-watch data source and affiliate programs (research in phase 1).
