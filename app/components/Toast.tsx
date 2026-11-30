"use client";

import { motion, AnimatePresence } from "motion/react";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

interface ToastProps {
  message: string | null;
  /** Optional button, e.g. "Undo" after hiding a result. */
  action?: ToastAction;
}

export default function Toast({ message, action }: ToastProps) {
  return (
    // role="status" + aria-live: screen readers announce toasts without moving focus.
    <div role="status" aria-live="polite" aria-atomic="true">
      <AnimatePresence>
        {message && (
          <motion.div
            key="toast"
            initial={{ opacity: 0, y: -12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12 }}
            transition={{ type: "spring", stiffness: 400, damping: 30 }}
            style={{
              position: "fixed",
              top: "24px",
              right: "16px",
              left: "16px",
              marginLeft: "auto",
              width: "fit-content",
              maxWidth: "min(420px, calc(100vw - 32px))",
              display: "flex",
              alignItems: "center",
              gap: "12px",
              padding: "10px 16px",
              borderRadius: "12px",
              background: "var(--color-text-primary)",
              color: "var(--color-background-primary)",
              fontSize: "13px",
              fontWeight: 500,
              lineHeight: 1.4,
              zIndex: 999,
              boxShadow: "0 4px 24px rgba(0,0,0,0.18)",
              // Long titles wrap instead of running off narrow phone screens.
              whiteSpace: "normal",
              overflowWrap: "anywhere",
            }}
          >
            <span>{message}</span>
            {action && (
              <button
                type="button"
                onClick={action.onClick}
                style={{
                  flexShrink: 0,
                  padding: "4px 10px",
                  borderRadius: "8px",
                  border: "1px solid currentColor",
                  background: "transparent",
                  color: "inherit",
                  fontSize: "12px",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                {action.label}
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
