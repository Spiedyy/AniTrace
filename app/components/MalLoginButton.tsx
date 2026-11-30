"use client";

import { motion } from "motion/react";

interface MalLoginButtonProps {
  isLoggedIn: boolean;
  onLogout: () => void;
  /** Starts the MAL login popup (from useMalLogin) — call directly in the click. */
  onLogin: () => void;
}

export default function MalLoginButton({ isLoggedIn, onLogout, onLogin }: MalLoginButtonProps) {
  const buttonBase: React.CSSProperties = {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    padding: "6px 14px",
    borderRadius: "10px",
    fontSize: "12px",
    fontWeight: 500,
    cursor: "pointer",
    transition: "all 0.15s",
  };

  return (
    <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: "16px" }}>
      {isLoggedIn ? (
        <motion.button
          onClick={onLogout}
          whileHover={{ scale: 1.03 }}
          whileTap={{ scale: 0.97 }}
          transition={{ type: "spring", stiffness: 400, damping: 25 }}
          style={{
            ...buttonBase,
            background: "var(--color-background-success)",
            color: "var(--color-text-success)",
            border: "1px solid transparent",
          }}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 6L9 17l-5-5" />
          </svg>
          MAL connected · Logout
        </motion.button>
      ) : (
        <motion.button
          onClick={onLogin}
          whileHover={{ scale: 1.03 }}
          whileTap={{ scale: 0.97 }}
          transition={{ type: "spring", stiffness: 400, damping: 25 }}
          style={{
            ...buttonBase,
            background: "var(--color-background-secondary)",
            color: "var(--color-text-secondary)",
            border: "1px solid var(--color-border-tertiary)",
          }}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10" />
            <path d="M12 8v4l2 2" />
          </svg>
          Login with MAL
        </motion.button>
      )}
    </div>
  );
}
