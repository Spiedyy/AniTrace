import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Privacy — AniTrace",
  description: "What AniTrace does with the TikTok links you search and which services it uses.",
};

/** Keep in sync with the code: lib/tikwm.ts, lib/tracemoe.ts, lib/ai-identify.ts, lib/anilist.ts, lib/mal-auth.ts. */
const LAST_UPDATED = "30 November 2026";

/** TODO(owner): a contact address for privacy requests — required before launch/ads. */
const CONTACT = "[contact address — to be added]";

const h2: React.CSSProperties = { fontSize: "17px", fontWeight: 600, margin: "28px 0 8px" };
const p: React.CSSProperties = { margin: "0 0 10px" };

export default function PrivacyPage() {
  return (
    <main
      style={{
        maxWidth: "640px",
        margin: "0 auto",
        padding: "40px 16px 80px",
        fontSize: "14px",
        lineHeight: 1.65,
        color: "var(--color-text-secondary)",
      }}
    >
      <p style={{ margin: "0 0 24px" }}>
        <Link href="/" style={{ color: "var(--color-text-secondary)" }}>← Back to AniTrace</Link>
      </p>
      <h1 style={{ fontSize: "24px", fontWeight: 700, color: "var(--color-text-primary)", margin: "0 0 4px" }}>
        Privacy
      </h1>
      <p style={{ ...p, color: "var(--color-text-tertiary)" }}>Last updated: {LAST_UPDATED}</p>

      <p style={p}>
        AniTrace finds the anime in a TikTok video. It has no user accounts and no database: we keep as
        little as possible, for as short as possible. Contact for privacy questions: {CONTACT}.
      </p>

      <h2 style={h2}>What you give us</h2>
      <ul>
        <li>The <strong>TikTok link</strong> you paste or share.</li>
        <li>
          Only if you choose to: a <strong>MyAnimeList login</strong>, so AniTrace can add an anime to your
          &quot;Plan to Watch&quot; list.
        </li>
      </ul>

      <h2 style={h2}>Services that receive data</h2>
      <p style={p}>To answer a search, AniTrace sends data to these services. Some of them are outside the EU.</p>
      <ul>
        <li>
          <strong>TikWM</strong> (tikwm.com) — receives the TikTok link and returns the public video, caption
          and public comments. <strong>Your browser contacts TikWM directly</strong> for this (TikWM does not
          accept requests from our server), so TikWM sees your IP address. Our server forwards nothing else
          about you to TikWM.
        </li>
        <li>
          <strong>trace.moe</strong> — receives still frames from the video (or the slideshow images) to find
          the matching anime scene.
        </li>
        <li>
          <strong>Anthropic</strong> (Claude AI) — only when other methods fail: up to 8 frames or up to 4
          slideshow images, plus the post&apos;s hashtags, to recognise the anime or read titles printed on
          slides.
        </li>
        <li>
          <strong>AniList</strong> — receives possible anime titles (from hashtags, the caption, comments or
          the AI) as search terms, and returns anime details.
        </li>
        <li>
          <strong>MyAnimeList</strong> — only if you log in: handles the login and adds the anime you choose
          to your list.
        </li>
        <li>
          <strong>Render</strong> — hosts AniTrace (Frankfurt, EU). Like any web host it processes your IP
          address and keeps technical request logs.
        </li>
      </ul>

      <h2 style={h2}>What we keep, and for how long</h2>
      <ul>
        <li>
          <strong>Search results</strong> per TikTok link, in memory for up to 1 hour, so sharing the same
          video again is instant.
        </li>
        <li>
          <strong>Rate-limit counters</strong> per IP address, in memory for up to 1 hour, to stop abuse.
        </li>
        <li>
          <strong>Server logs</strong> record the steps of a search and counts (for example &quot;3 hashtags&quot;,
          &quot;12 frames&quot;), not captions or comments.
        </li>
      </ul>
      <p style={p}>Everything kept in memory is lost when the server restarts. Nothing is sold or shared for advertising.</p>

      <h2 style={h2}>Cookies and browser storage</h2>
      <ul>
        <li>
          <strong>MyAnimeList login cookies</strong> — only after you log in; strictly necessary, httpOnly,
          removed when you log out (the login session lasts up to 31 days).
        </li>
        <li>
          <strong>Session storage</strong> — if you tap &quot;Log in to save&quot;, the anime you wanted to save is
          remembered in this browser tab until the login finishes.
        </li>
      </ul>
      <p style={p}>AniTrace uses no analytics, tracking or advertising cookies.</p>

      <h2 style={h2}>Your rights</h2>
      <p style={p}>
        Under the GDPR you can ask what data we have about you, and ask us to correct or delete it. Because
        AniTrace stores nothing beyond the 1-hour memory above, there is usually nothing left to hand over.
        Log out to remove the MyAnimeList cookies; to disconnect AniTrace from your MyAnimeList account,
        revoke it in your MyAnimeList settings. You can also complain to your data protection authority.
      </p>

      <h2 style={h2}>Changes</h2>
      <p style={p}>
        If AniTrace adds advertising or analytics, this page will be updated first and you will be asked for
        consent where the law requires it.
      </p>
    </main>
  );
}
