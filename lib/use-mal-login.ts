"use client";

import { useCallback, useEffect, useRef } from "react";

/**
 * MyAnimeList login via popup, shared by the header button and "Log in to save"
 * on result cards. `startLogin()` must be called directly inside a click/tap
 * handler: mobile Safari and Chrome block window.open() after an `await`.
 * If the popup is blocked it falls back to a full-page redirect.
 */
export function useMalLogin(onLoginSuccess: () => void): () => void {
  const cleanupRef = useRef<(() => void) | null>(null);
  const onSuccessRef = useRef(onLoginSuccess);
  useEffect(() => {
    onSuccessRef.current = onLoginSuccess;
  }, [onLoginSuccess]);

  useEffect(() => () => cleanupRef.current?.(), []);

  return useCallback(() => {
    cleanupRef.current?.();
    const w = 500, h = 720;
    const left = Math.round(window.screenX + (window.outerWidth - w) / 2);
    const top = Math.round(window.screenY + (window.outerHeight - h) / 2);

    const popup = window.open(
      "",
      "mal_auth",
      `width=${w},height=${h},left=${left},top=${top},menubar=no,toolbar=no,location=yes,status=no,resizable=yes,scrollbars=yes`
    );

    if (!popup || popup.closed) {
      // Popup blocked — fall back to full-page redirect. /api/auth/mal is a route
      // handler that redirects to MAL, so it needs a real navigation, not router.push.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.href = "/api/auth/mal";
      return;
    }

    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      if (e.data?.type !== "mal_auth") return;
      cleanup();
      if (e.data.success) onSuccessRef.current();
    };

    const poll = setInterval(() => {
      if (popup.closed) cleanup();
    }, 500);

    function cleanup() {
      clearInterval(poll);
      window.removeEventListener("message", onMessage);
      cleanupRef.current = null;
    }

    cleanupRef.current = cleanup;
    window.addEventListener("message", onMessage);

    // Fetch the MAL OAuth URL from our server (it also sets the PKCE cookie),
    // then point the already-open popup at MAL's domain.
    void (async () => {
      try {
        const res = await fetch("/api/auth/mal/url?popup=1");
        if (!res.ok) throw new Error("failed");
        const { url: malUrl } = (await res.json()) as { url: string };
        if (popup.closed) return;
        popup.location.href = malUrl;
      } catch {
        cleanup();
        popup.close();
        // Route handler → needs a real navigation (see above).
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.href = "/api/auth/mal";
      }
    })();
  }, []);
}

/** A save that waits for the login to finish (survives the redirect fallback). */
const PENDING_SAVE_KEY = "anitrace:pendingSave";

export interface PendingSave {
  malId: number;
  title: string;
}

export function storePendingSave(save: PendingSave) {
  try {
    sessionStorage.setItem(PENDING_SAVE_KEY, JSON.stringify(save));
  } catch {
    /* private mode — the popup path still works */
  }
}

export function takePendingSave(): PendingSave | null {
  try {
    const raw = sessionStorage.getItem(PENDING_SAVE_KEY);
    sessionStorage.removeItem(PENDING_SAVE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as PendingSave;
    return Number.isInteger(v.malId) && v.malId > 0 && typeof v.title === "string" ? v : null;
  } catch {
    return null;
  }
}
