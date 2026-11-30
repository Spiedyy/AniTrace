/**
 * Logging that keeps user content out of server logs (GDPR): captions,
 * comments and other text people wrote are logged as their length only.
 * Steps, counts, anime titles and similarities are fine to log.
 *
 * Set IDENTIFY_VERBOSE_LOGS=1 (local .env.local only, never on Render) to see
 * the text while debugging the eval.
 */
export const VERBOSE_LOGS = process.env.IDENTIFY_VERBOSE_LOGS === "1";

/** User-written text for a log line: the text itself only in verbose mode. */
export function userText(text: string | null | undefined): string {
  const s = text ?? "";
  return VERBOSE_LOGS ? JSON.stringify(s) : `[${s.length} chars]`;
}
