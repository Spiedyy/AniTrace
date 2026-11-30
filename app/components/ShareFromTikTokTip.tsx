"use client";

import { useSyncExternalStore } from "react";

const noSubscribe = () => () => {};

/** iPhone/iPad Safari (iPadOS reports itself as a Mac with touch). */
export function isIOS(ua: string, maxTouchPoints: number): boolean {
  return /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && maxTouchPoints > 1);
}

/**
 * How to share from TikTok to AniTrace without copy-paste. iPhone lists no
 * websites in TikTok's share menu, so this explains the one-time Shortcuts
 * setup. Shown only on iOS, and not when the page was opened from a share
 * (that user already has it set up). Restored from commit a39b6cd^.
 */
export default function ShareFromTikTokTip({ openedFromShare }: { openedFromShare: boolean }) {
  // Server and hydration render: null/false (no mismatch); real values afterwards.
  const origin = useSyncExternalStore(noSubscribe, () => window.location.origin, () => null);
  const show = useSyncExternalStore(
    noSubscribe,
    () => isIOS(navigator.userAgent, navigator.maxTouchPoints ?? 0),
    () => false
  );

  if (!show || openedFromShare || !origin) return null;
  const shareUrl = `${origin}/?url=`;

  return (
    <details
      style={{
        marginTop: "16px",
        fontSize: "13px",
        color: "var(--color-text-secondary)",
        lineHeight: 1.5,
      }}
    >
      <summary
        style={{
          cursor: "pointer",
          userSelect: "none",
          color: "var(--color-text-tertiary)",
        }}
      >
        Share from TikTok (no copy-paste)
      </summary>
      <div style={{ marginTop: "10px", paddingLeft: "4px" }}>
        <p style={{ margin: "0 0 10px" }}>
          iPhone does not list websites in TikTok&apos;s share menu. Use a one-time
          Shortcuts setup — then Share → your shortcut → AniTrace opens and searches.
        </p>
        <ol style={{ margin: 0, paddingLeft: "18px" }}>
          <li>Open the <strong>Shortcuts</strong> app → <strong>+</strong> → name it &quot;AniTrace&quot;.</li>
          <li>
            Tap <strong>ⓘ</strong> (Details) → turn on <strong>Show in Share Sheet</strong> →
            accept <strong>URLs</strong> and <strong>Text</strong> only.
          </li>
          <li>
            Add action <strong>Open URL</strong> and set the URL to{" "}
            <code style={{ fontSize: "12px" }}>{shareUrl}</code> followed by{" "}
            <strong>Shortcut Input</strong> (tap the URL field → select Shortcut Input).
          </li>
          <li>In TikTok: Share → scroll the app row → <strong>AniTrace</strong>.</li>
        </ol>
      </div>
    </details>
  );
}
