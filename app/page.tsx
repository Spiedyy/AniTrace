"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { motion, AnimatePresence } from "motion/react";
import SearchBar from "./components/SearchBar";
import ProgressBar from "./components/ProgressBar";
import ResultCard from "./components/ResultCard";
import MalLoginButton from "./components/MalLoginButton";
import Toast, { type ToastAction } from "./components/Toast";
import ShareFromTikTokTip from "./components/ShareFromTikTokTip";
import { parseSharedTikTokUrl } from "@/lib/tiktok-url";
import {
  listenForShareHandoff,
  tryCloseHandoffTab,
  tryDelegateShareToExistingTab,
} from "@/lib/share-tab-handoff";
import {
  isLikelyBackgroundFetchFailure,
  trackHiddenDuringTask,
  type InterruptedSearch,
} from "@/lib/search-interruption";
import {
  LABEL_FINISHING,
  LABEL_PAUSED,
  startStageProgress,
} from "@/lib/search-progress";
import { identifyWithProgress } from "@/lib/identify-client";
import { prefetchTikTokPost } from "@/lib/tikwm-browser";
import { useMalLogin, storePendingSave, takePendingSave, type PendingSave } from "@/lib/use-mal-login";
import type { AnimeResult } from "@/types";

type Phase = "idle" | "searching" | "results" | "error";
type WatchlistActionState = "idle" | "saving" | "added" | "already_completed";

export default function Home() {
  const [url, setUrl] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [progress, setProgress] = useState(0);
  const [progressLabel, setProgressLabel] = useState("");
  const [results, setResults] = useState<AnimeResult[]>([]);
  const [dismissedMalIds, setDismissedMalIds] = useState<Set<number>>(new Set());
  const [debugImages, setDebugImages] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  // Track the expanded card by MAL id, not list index — dismissing a card
  // shifts indexes and used to expand the wrong card.
  const [expandedMalId, setExpandedMalId] = useState<number | null>(null);
  const [toast, setToast] = useState<{ message: string; action?: ToastAction } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [watchlistStateByMalId, setWatchlistStateByMalId] = useState<Record<number, WatchlistActionState>>({});
  const pendingUpdateRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeSearchIdRef = useRef(0);
  const shareHandledRef = useRef(false);
  const tabIdRef = useRef(crypto.randomUUID());
  const interruptedSearchRef = useRef<InterruptedSearch | null>(null);
  const [shareHandoff, setShareHandoff] = useState(false);
  /** Opened via the iOS Shortcut / Android share: the share setup already works. */
  const [openedFromShare, setOpenedFromShare] = useState(false);
  /** "Log in to save": the anime to save once the MAL login finishes. */
  const pendingSaveRef = useRef<PendingSave | null>(null);
  /** Set when MAL sent us back here (redirect login) — a pending save may be waiting. */
  const returnedFromLoginRef = useRef(false);
  /** Latest runSearch, so it can retry itself after a backgrounded tab returns. */
  const runSearchRef = useRef<(url: string, excludeIds?: number[]) => Promise<void>>(async () => {});

  const showToast = useCallback((message: string, action?: ToastAction) => {
    // Reset the timer: an older toast's timeout must not hide this one early.
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ message, action });
    toastTimerRef.current = setTimeout(() => setToast(null), action ? 6000 : 3000);
  }, []);
  const hideToast = useCallback(() => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast(null);
  }, []);

  // Check login state and handle OAuth redirects on mount
  useEffect(() => {
    fetch("/api/me")
      .then((r) => r.json())
      .then((data) => setIsLoggedIn(data.loggedIn))
      .catch(() => {});

    // One-time read of MAL's redirect result after hydration; reading it during
    // render would differ between server and client (hydration mismatch).
    const params = new URLSearchParams(window.location.search);
    if (params.get("login") === "success") {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- see above
      setIsLoggedIn(true);
      returnedFromLoginRef.current = true;
      showToast("Connected to MyAnimeList!");
      window.history.replaceState({}, "", "/");
    } else if (params.get("error")) {
      showToast("Failed to connect to MyAnimeList. Please try again.");
      window.history.replaceState({}, "", "/");
    }
  }, [showToast]);

  const handleLogout = useCallback(async () => {
    await fetch("/api/auth/mal/logout", { method: "POST" });
    setIsLoggedIn(false);
    showToast("Logged out from MyAnimeList");
  }, [showToast]);

  const runSearch = useCallback(async (searchUrl: string, excludeIds: number[] = []) => {
    activeSearchIdRef.current += 1;
    const searchId = activeSearchIdRef.current;
    interruptedSearchRef.current = null;

    // Cancel any delayed state update still pending from a previous search.
    // Without this, a stale setTimeout can fire mid-search, showing an old toast
    // or resetting phase back to "results" while the new request is still in flight.
    if (pendingUpdateRef.current !== null) {
      clearTimeout(pendingUpdateRef.current);
      pendingUpdateRef.current = null;
    }
    setPhase("searching");
    setProgress(0);
    setDebugImages([]);
    setError(null);
    setExpandedMalId(null);

    const progressCtl = startStageProgress((pct, label) => {
      if (searchId !== activeSearchIdRef.current) return;
      setProgress(pct);
      setProgressLabel(label);
    });
    const stopProgress = () => progressCtl.stop();

    const visibilityTracker = trackHiddenDuringTask();

    try {
      const body: Record<string, unknown> = { url: searchUrl };
      if (excludeIds.length > 0) body.excludeMalIds = excludeIds;

      // TikWM refuses our server but not the user's browser: fetch the post here
      // and send it along. The server prefers its own fetch and validates ours.
      progressCtl.setStage({ type: "stage", stage: "download" });
      const prefetched = await prefetchTikTokPost(searchUrl);
      if (searchId !== activeSearchIdRef.current) {
        stopProgress();
        return;
      }
      if (prefetched) body.prefetched = prefetched;

      // Streams real stages ("Checking suggestions against the video…") until the result.
      const { data } = await identifyWithProgress(body, (e) => {
        if (searchId === activeSearchIdRef.current) progressCtl.setStage(e);
      });

      if (searchId !== activeSearchIdRef.current) {
        stopProgress();
        return;
      }

      stopProgress();
      setProgress(100);
      setProgressLabel(LABEL_FINISHING);

      pendingUpdateRef.current = setTimeout(() => {
        if (searchId !== activeSearchIdRef.current) return;
        pendingUpdateRef.current = null;
        if (data.debugImages?.length) setDebugImages(data.debugImages);
        if (data.success && data.results.length > 0) {
          // Merge new results with existing ones, avoiding duplicates
          setResults((prev) => {
            const existing = new Set(prev.map((r) => r.malId));
            const merged = [...prev, ...data.results.filter((r: AnimeResult) => !existing.has(r.malId))];
            return merged;
          });
          setPhase("results");
          setExpandedMalId(excludeIds.length > 0 ? null : (data.results[0]?.malId ?? null));
        } else {
          if (excludeIds.length > 0) {
            // Retry with exclusions found nothing new — stay in results phase
            setPhase("results");
            showToast(data.error || "No additional matches found.");
          } else {
            setError(
              data.error ||
                "No results found. Try a different TikTok link."
            );
            setPhase("error");
          }
        }
      }, 400);
    } catch (error) {
      if (searchId !== activeSearchIdRef.current) {
        stopProgress();
        return;
      }
      stopProgress();

      // Mobile browsers abort in-flight fetch when the tab is backgrounded, even
      // though the server keeps running. Pause and retry when the user returns.
      if (
        visibilityTracker.wasHidden() &&
        isLikelyBackgroundFetchFailure(error)
      ) {
        if (document.visibilityState === "visible") {
          void runSearchRef.current(searchUrl, excludeIds);
          return;
        }

        interruptedSearchRef.current = { url: searchUrl, excludeIds };
        setProgressLabel(LABEL_PAUSED);
        return;
      }

      setError("Network error. Please check your connection and try again.");
      setPhase("error");
    } finally {
      visibilityTracker.cleanup();
    }
  }, [showToast]);

  useEffect(() => {
    runSearchRef.current = runSearch;
  }, [runSearch]);

  // Resume identify requests interrupted by backgrounding the tab.
  useEffect(() => {
    const resume = () => {
      if (document.visibilityState !== "visible") return;
      const pending = interruptedSearchRef.current;
      if (!pending) return;
      interruptedSearchRef.current = null;
      void runSearch(pending.url, pending.excludeIds);
    };

    document.addEventListener("visibilitychange", resume);
    return () => document.removeEventListener("visibilitychange", resume);
  }, [runSearch]);

  const handleIncomingShare = useCallback(
    (shared: string) => {
      shareHandledRef.current = true;
      setOpenedFromShare(true);
      setShareHandoff(false);
      setUrl(shared);
      setResults([]);
      setDismissedMalIds(new Set());
      setWatchlistStateByMalId({});
      window.history.replaceState({}, "", "/");
      void runSearch(shared);
    },
    [runSearch]
  );

  // Existing tabs: accept shares from new Shortcut tabs instead of opening duplicates.
  useEffect(
    () => listenForShareHandoff(tabIdRef.current, handleIncomingShare),
    [handleIncomingShare]
  );

  // TikTok share (Shortcut on iOS, Share Target on Android PWA)
  useEffect(() => {
    if (shareHandledRef.current) return;

    const params = new URLSearchParams(window.location.search);
    if (params.get("login") || params.get("error")) return;

    const shared = parseSharedTikTokUrl(params);
    if (!shared) return;

    void (async () => {
      const delegated = await tryDelegateShareToExistingTab(shared, tabIdRef.current);
      window.history.replaceState({}, "", "/");

      if (delegated) {
        shareHandledRef.current = true;
        setShareHandoff(true);
        tryCloseHandoffTab();
        return;
      }

      handleIncomingShare(shared);
    })();
  }, [handleIncomingShare]);

  const handleSearch = useCallback(async (override?: string) => {
    const target = (override ?? url).trim();
    if (!target || phase === "searching") return;
    setResults([]);
    setDismissedMalIds(new Set());
    setWatchlistStateByMalId({});
    await runSearch(target);
  }, [url, phase, runSearch]);

  const handleMarkIncorrect = useCallback(
    (malId: number) => {
      setDismissedMalIds((prev) => new Set([...prev, malId]));
      const hidden = results.find((r) => r.malId === malId);
      const title = hidden ? hidden.titleEnglish || hidden.title : "Result";
      showToast(`Hid "${title}"`, {
        label: "Undo",
        onClick: () => {
          setDismissedMalIds((prev) => {
            const next = new Set(prev);
            next.delete(malId);
            return next;
          });
          hideToast();
        },
      });
    },
    [results, showToast, hideToast]
  );

  const handleRetry = useCallback(() => {
    runSearch(url.trim(), [...dismissedMalIds]);
  }, [url, runSearch, dismissedMalIds]);

  /** "Not these? Search again": look for other anime, excluding everything shown so far. */
  const handleSearchAgain = useCallback(() => {
    const excluded = [...new Set([...dismissedMalIds, ...results.map((r) => r.malId)])];
    setDismissedMalIds(new Set(excluded)); // the user said these are wrong: show only new ones
    runSearch(url.trim(), excluded);
  }, [url, runSearch, dismissedMalIds, results]);

  const handleAddToList = useCallback(
    async (malId: number, title: string) => {
      if (watchlistStateByMalId[malId] === "saving") return;
      setWatchlistStateByMalId((prev) => ({ ...prev, [malId]: "saving" }));
      try {
        const response = await fetch("/api/watchlist", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ malId }),
        });
        const data = await response.json().catch(() => null);
        if (response.ok) {
          if (data?.skipped && data?.reason === "already_completed") {
            setWatchlistStateByMalId((prev) => ({ ...prev, [malId]: "already_completed" }));
            showToast(`"${title}" is already completed on your MAL list.`);
          } else {
            setWatchlistStateByMalId((prev) => ({ ...prev, [malId]: "added" }));
            showToast(`"${title}" added to your plan to watch list!`);
          }
        } else if (response.status === 401) {
          setWatchlistStateByMalId((prev) => ({ ...prev, [malId]: "idle" }));
          showToast("Please log in with MyAnimeList first.");
        } else {
          setWatchlistStateByMalId((prev) => ({ ...prev, [malId]: "idle" }));
          showToast("Failed to add to watchlist. Please try again.");
        }
      } catch {
        setWatchlistStateByMalId((prev) => ({ ...prev, [malId]: "idle" }));
        showToast("Failed to add to watchlist. Please try again.");
      }
    },
    [showToast, watchlistStateByMalId]
  );

  const onLoginSuccess = useCallback(() => {
    setIsLoggedIn(true);
    showToast("Connected to MyAnimeList!");
    takePendingSave(); // the popup path saves from the ref below
    const pending = pendingSaveRef.current;
    pendingSaveRef.current = null;
    if (pending) void handleAddToList(pending.malId, pending.title);
  }, [showToast, handleAddToList]);

  const startLogin = useMalLogin(onLoginSuccess);

  const handleLoginToSave = useCallback(
    (malId: number, title: string) => {
      pendingSaveRef.current = { malId, title };
      storePendingSave({ malId, title }); // survives the full-page redirect fallback
      startLogin();
    },
    [startLogin]
  );

  // Redirect login (popup blocked): finish the save the user asked for before leaving.
  // Runs after the mount effect above (effects run in declaration order).
  // Saves only once the server confirms the MAL login actually worked.
  useEffect(() => {
    if (!returnedFromLoginRef.current) return;
    returnedFromLoginRef.current = false;
    const pending = takePendingSave();
    if (!pending) return;
    fetch("/api/me")
      .then((r) => r.json())
      .then((me: { loggedIn?: boolean }) => {
        if (me.loggedIn) void handleAddToList(pending.malId, pending.title);
      })
      .catch(() => {});
  }, [handleAddToList]);

  return (
    <div
      style={{
        fontFamily: "var(--font-geist-sans), sans-serif",
        maxWidth: "640px",
        margin: "0 auto",
        padding: "40px 16px 80px",
      }}
    >
      {/* Header */}
      <div style={{ textAlign: "center", marginBottom: "32px" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: "10px",
            marginBottom: "6px",
          }}
        >
          <svg width="36" height="36" viewBox="0 0 48 48" fill="none">
            <defs>
              <linearGradient id="hg" x1="0" y1="0" x2="48" y2="48" gradientUnits="userSpaceOnUse">
                <stop stopColor="#6366f1" />
                <stop offset="1" stopColor="#a855f7" />
              </linearGradient>
            </defs>
            <rect width="48" height="48" rx="12" fill="url(#hg)" />
            {/* Outer ring */}
            <circle cx="24" cy="24" r="16" stroke="white" strokeOpacity="0.22" strokeWidth="1.5" fill="none" />
            {/* Inner lens ring */}
            <circle cx="24" cy="24" r="10.5" stroke="white" strokeOpacity="0.65" strokeWidth="1.5" fill="none" />
            {/* Crosshair ticks */}
            <line x1="24" y1="5" x2="24" y2="10" stroke="white" strokeOpacity="0.65" strokeWidth="2" strokeLinecap="round" />
            <line x1="24" y1="38" x2="24" y2="43" stroke="white" strokeOpacity="0.65" strokeWidth="2" strokeLinecap="round" />
            <line x1="5" y1="24" x2="10" y2="24" stroke="white" strokeOpacity="0.65" strokeWidth="2" strokeLinecap="round" />
            <line x1="38" y1="24" x2="43" y2="24" stroke="white" strokeOpacity="0.65" strokeWidth="2" strokeLinecap="round" />
            {/* Play triangle */}
            <polygon points="21,18 21,30 32,24" fill="white" />
          </svg>
          <h1
            style={{
              margin: 0,
              fontSize: "24px",
              fontWeight: 700,
              color: "var(--color-text-primary)",
              letterSpacing: "-0.5px",
            }}
          >
            AniTrace
          </h1>
        </div>
        <p
          style={{
            margin: 0,
            fontSize: "14px",
            color: "var(--color-text-secondary)",
          }}
        >
          Paste a TikTok link, find the anime
        </p>
      </div>

      {/* MAL Login */}
      <MalLoginButton
        isLoggedIn={isLoggedIn}
        onLogout={handleLogout}
        onLogin={startLogin}
      />

      {/* Search input */}
      <SearchBar
        url={url}
        onChange={setUrl}
        onSearch={handleSearch}
        isSearching={phase === "searching"}
      />

      {phase === "idle" && <ShareFromTikTokTip openedFromShare={openedFromShare || shareHandoff} />}


      {shareHandoff && (
        <p
          style={{
            marginTop: "16px",
            padding: "12px 14px",
            fontSize: "13px",
            lineHeight: 1.5,
            color: "var(--color-text-secondary)",
            background: "var(--color-background-primary)",
            border: "1px solid var(--color-border-tertiary)",
            borderRadius: "12px",
          }}
        >
          Link sent to your open AniTrace tab. Switch back to Safari to see the
          search — you can close this tab.
        </p>
      )}

      {/* Progress */}
      {phase === "searching" && (
        <ProgressBar progress={progress} label={progressLabel} />
      )}

      {/* Debug image strip — only shown in development when debugImages are present */}
      {debugImages.length > 0 && (
        <details style={{ marginTop: "24px" }}>
          <summary
            style={{
              cursor: "pointer",
              fontSize: "12px",
              color: "var(--color-text-tertiary)",
              userSelect: "none",
              marginBottom: "8px",
            }}
          >
            🔍 Debug — {debugImages.length} frame{debugImages.length !== 1 ? "s" : ""} analyzed
          </summary>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            {debugImages.map((src, i) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={i}
                src={src}
                alt={`Frame ${i + 1}`}
                style={{
                  height: "200px",
                  maxWidth: "120px",
                  borderRadius: "8px",
                  border: "1px solid var(--color-border-tertiary)",
                  objectFit: "contain",
                  background: "var(--color-background-secondary)",
                }}
              />
            ))}
          </div>
        </details>
      )}

      {/* Error state */}
      <AnimatePresence>
        {phase === "error" && error && (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.2 }}
            style={{
              marginTop: "24px",
              padding: "16px",
              borderRadius: "12px",
              background: "var(--color-background-warning)",
              color: "var(--color-text-warning)",
              fontSize: "14px",
              lineHeight: 1.5,
            }}
          >
            {error}
            <div style={{ marginTop: "12px" }}>
              <motion.button
                onClick={() => {
                  // Retry the same link; without one, go back to the empty state.
                  if (url.trim()) {
                    void runSearch(url.trim());
                  } else {
                    setPhase("idle");
                    setError(null);
                  }
                }}
                whileHover={{ scale: 1.03 }}
                whileTap={{ scale: 0.97 }}
                style={{
                  padding: "6px 14px",
                  borderRadius: "8px",
                  background: "var(--color-background-secondary)",
                  color: "var(--color-text-secondary)",
                  fontSize: "12px",
                  fontWeight: 500,
                  border: "1px solid var(--color-border-tertiary)",
                  cursor: "pointer",
                }}
              >
                Try again
              </motion.button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Results */}
      {phase === "results" && results.length > 0 && (() => {
        const visibleResults = results.filter((r) => !dismissedMalIds.has(r.malId));
        const allDismissed = visibleResults.length === 0;
        return (
          <div style={{ marginTop: "24px" }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                marginBottom: "12px",
              }}
            >
              <h2
                style={{
                  margin: 0,
                  fontSize: "16px",
                  fontWeight: 600,
                  color: "var(--color-text-primary)",
                }}
              >
                Results
              </h2>
              <span
                style={{ fontSize: "12px", color: "var(--color-text-tertiary)" }}
              >
                {visibleResults.length} match{visibleResults.length !== 1 ? "es" : ""} found
              </span>
            </div>

            {allDismissed ? (
              <div
                style={{
                  padding: "24px 16px",
                  borderRadius: "12px",
                  background: "var(--color-background-secondary)",
                  textAlign: "center",
                }}
              >
                <p style={{ margin: "0 0 12px", fontSize: "14px", color: "var(--color-text-secondary)" }}>
                  None of these matched? Let us try other identification methods.
                </p>
                <button
                  onClick={handleRetry}
                  style={{
                    padding: "10px 20px",
                    borderRadius: "10px",
                    background: "var(--color-text-primary)",
                    color: "var(--color-background-primary)",
                    fontSize: "13px",
                    fontWeight: 500,
                    border: "none",
                    cursor: "pointer",
                  }}
                >
                  Try other methods
                </button>
              </div>
            ) : (
              <div
                style={{ display: "flex", flexDirection: "column", gap: "12px" }}
              >
                {visibleResults.map((anime) => (
                  <ResultCard
                    key={anime.malId}
                    anime={anime}
                    isLoggedIn={isLoggedIn}
                    onAddToList={handleAddToList}
                    onLoginToSave={handleLoginToSave}
                    watchlistActionState={watchlistStateByMalId[anime.malId] ?? "idle"}
                    onMarkIncorrect={handleMarkIncorrect}
                    expanded={expandedMalId === anime.malId}
                    onToggle={() =>
                      setExpandedMalId(expandedMalId === anime.malId ? null : anime.malId)
                    }
                  />
                ))}
              </div>
            )}

            {!allDismissed && (
              <div style={{ marginTop: "16px", textAlign: "center" }}>
                <button
                  type="button"
                  onClick={handleSearchAgain}
                  style={{
                    padding: "8px 16px",
                    borderRadius: "10px",
                    background: "var(--color-background-secondary)",
                    color: "var(--color-text-secondary)",
                    fontSize: "13px",
                    fontWeight: 500,
                    border: "1px solid var(--color-border-tertiary)",
                    cursor: "pointer",
                  }}
                >
                  Not the right anime? Search again
                </button>
              </div>
            )}

            <div
              style={{
                marginTop: "20px",
                padding: "14px 16px",
                background: "var(--color-background-secondary)",
                borderRadius: "12px",
                fontSize: "12px",
                color: "var(--color-text-tertiary)",
                lineHeight: 1.6,
              }}
            >
              <strong style={{ color: "var(--color-text-secondary)" }}>
                How it works:
              </strong>{" "}
              AniTrace analyzes your TikTok clip and matches it against anime
              databases to find what you&apos;re watching, with full show details
              when available.
            </div>
          </div>
        );
      })()}

      {/* Idle empty state */}
      {phase === "idle" && (
        <div
          style={{
            textAlign: "center",
            marginTop: "48px",
            color: "var(--color-text-tertiary)",
          }}
        >
          <svg
            width="48"
            height="48"
            viewBox="0 0 48 48"
            fill="none"
            style={{ opacity: 0.4, marginBottom: "12px" }}
          >
            <circle
              cx="22"
              cy="22"
              r="14"
              stroke="currentColor"
              strokeWidth="2"
            />
            <line
              x1="32"
              y1="32"
              x2="42"
              y2="42"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>
          <p style={{ margin: 0, fontSize: "14px" }}>
            Paste a TikTok URL above to identify the anime
          </p>
          <p style={{ margin: "4px 0 0", fontSize: "12px" }}>
            Works with anime clips, edits, AMVs, and scene compilations
          </p>
        </div>
      )}

      <footer
        style={{
          marginTop: "48px",
          textAlign: "center",
          fontSize: "11px",
          color: "var(--color-text-tertiary)",
        }}
      >
        Anime data: <a href="https://anilist.co" style={{ color: "inherit" }}>AniList</a>,{" "}
        <a href="https://trace.moe" style={{ color: "inherit" }}>trace.moe</a> and{" "}
        <a href="https://github.com/manami-project/anime-offline-database" style={{ color: "inherit" }}>
          anime-offline-database
        </a>{" "}
        (<a href="https://opendatacommons.org/licenses/odbl/1-0/" style={{ color: "inherit" }}>ODbL</a>).
        {" · "}
        <a href="/privacy" style={{ color: "inherit" }}>Privacy</a>
      </footer>

      <Toast message={toast?.message ?? null} action={toast?.action} />
    </div>
  );
}
