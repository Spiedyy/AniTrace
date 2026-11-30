"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { motion, AnimatePresence } from "motion/react";
import { TIKTOK_URL_REGEX } from "@/lib/tiktok-url";

interface SearchBarProps {
  url: string;
  onChange: (value: string) => void;
  /** Search the current URL, or `override` (used by Paste, before state updates). */
  onSearch: (override?: string) => void;
  isSearching: boolean;
}

const noSubscribe = () => () => {};

/** Visually hidden but read by screen readers. */
const srOnly: React.CSSProperties = {
  position: "absolute",
  width: "1px",
  height: "1px",
  padding: 0,
  margin: "-1px",
  overflow: "hidden",
  clip: "rect(0, 0, 0, 0)",
  whiteSpace: "nowrap",
  border: 0,
};

export default function SearchBar({ url, onChange, onSearch, isSearching }: SearchBarProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  // Clipboard reading exists only in secure contexts on modern browsers.
  // useSyncExternalStore: false on the server and during hydration, the real value after.
  const canPaste = useSyncExternalStore(
    noSubscribe,
    () => !!navigator.clipboard?.readText,
    () => false
  );
  const isEmpty = !url.trim();
  const isInvalid = !isEmpty && !TIKTOK_URL_REGEX.test(url.trim());
  const isDisabled = isSearching || isEmpty;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") return;

      const target = event.target as HTMLElement | null;
      const isTypingContext =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.isContentEditable;

      if (isTypingContext && target !== inputRef.current) return;

      event.preventDefault();
      inputRef.current?.focus();
      inputRef.current?.select();
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  /** Paste from the clipboard and search straight away when it is a TikTok link. */
  const handlePaste = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) return;
      onChange(text);
      if (TIKTOK_URL_REGEX.test(text) && !isSearching) onSearch(text);
      else inputRef.current?.focus();
    } catch {
      // Permission denied: let the user paste manually.
      inputRef.current?.focus();
    }
  };

  const showPaste = canPaste && isEmpty && !isSearching;

  return (
    <div>
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          if (!isEmpty && !isSearching) onSearch();
        }}
      >
        <motion.div
          style={{
            display: "flex",
            gap: "8px",
            background: "var(--color-background-primary)",
            border: "1px solid var(--color-border-tertiary)",
            borderRadius: "14px",
            padding: "6px",
          }}
          whileFocus={{ borderColor: "var(--color-border-secondary)" }}
          transition={{ duration: 0.2 }}
        >
          <label htmlFor="tiktok-url" style={srOnly}>
            TikTok video link
          </label>
          <input
            id="tiktok-url"
            ref={inputRef}
            type="text"
            inputMode="url"
            enterKeyHint="search"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={url}
            onChange={(e) => onChange(e.target.value)}
            placeholder="https://www.tiktok.com/@user/video/..."
            aria-invalid={isInvalid || undefined}
            aria-describedby={isInvalid ? "tiktok-url-error" : undefined}
            style={{
              flex: 1,
              minWidth: 0,
              padding: "10px 12px",
              fontSize: "16px", // < 16px makes iOS Safari zoom into the field
              border: "none",
              background: "transparent",
              color: "var(--color-text-primary)",
              borderRadius: "10px",
            }}
          />
          {showPaste && (
            <button
              type="button"
              onClick={handlePaste}
              style={{
                padding: "10px 14px",
                borderRadius: "10px",
                background: "var(--color-background-secondary)",
                color: "var(--color-text-secondary)",
                fontSize: "14px",
                fontWeight: 500,
                border: "1px solid var(--color-border-tertiary)",
                cursor: "pointer",
                whiteSpace: "nowrap",
              }}
            >
              Paste
            </button>
          )}
          <motion.button
            type="submit"
            disabled={isDisabled}
            whileHover={isDisabled ? {} : { scale: 1.03 }}
            whileTap={isDisabled ? {} : { scale: 0.97 }}
            transition={{ type: "spring", stiffness: 400, damping: 25 }}
            style={{
              padding: "10px 20px",
              borderRadius: "10px",
              background: isDisabled ? "var(--color-background-secondary)" : "var(--color-accent)",
              color: isDisabled ? "var(--color-text-tertiary)" : "#fff",
              fontSize: "14px",
              fontWeight: 600,
              border: "none",
              cursor: isDisabled ? "not-allowed" : "pointer",
              whiteSpace: "nowrap",
            }}
          >
            {isSearching ? "Searching..." : "Find anime"}
          </motion.button>
        </motion.div>
      </form>
      <AnimatePresence>
        {isInvalid && (
          <motion.p
            id="tiktok-url-error"
            role="alert"
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.15 }}
            style={{
              margin: "8px 0 0 6px",
              fontSize: "12px",
              color: "var(--color-text-warning)",
            }}
          >
            Enter a valid TikTok video URL (e.g. https://www.tiktok.com/@user/video/123)
          </motion.p>
        )}
      </AnimatePresence>
    </div>
  );
}
