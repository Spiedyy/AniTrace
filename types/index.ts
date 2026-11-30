export interface TikWMResponse {
  code: number;
  msg: string;
  data: {
    id: string;
    title: string;
    play: string;
    cover: string;
    duration: number;
    music: string;
  };
}

export interface TraceMoeResult {
  anilist: number;
  filename: string;
  episode: number | string | null;
  from: number;
  to: number;
  similarity: number;
  video: string;
  image: string;
}

export interface TraceMoeResponse {
  frameCount: number;
  error: string;
  result: TraceMoeResult[];
}

export interface AnimeResult {
  malId: number;
  title: string;
  titleEnglish: string | null;
  titleJapanese: string | null;
  imageUrl: string;
  synopsis: string;
  score: number;
  episodes: number | null;
  status: string;
  rating: string;
  season: string | null;
  year: number | null;
  genres: string[];
  studios: string[];
  malUrl: string;
  trailerUrl: string | null;
  /**
   * Measured trace.moe similarity (0–1). `null` when the match was suggested by
   * text (hashtags, caption, comments, AI) but could not be confirmed visually —
   * never a made-up number.
   */
  similarity: number | null;
  /**
   * visual   — open trace.moe search found it
   * verified — a text/AI suggestion confirmed by a trace.moe search restricted to that anime
   * text     — suggestion only, not confirmed by video
   */
  matchSource: MatchSource;
  /** Where a text suggestion came from (shown as "Suggested by …"). */
  suggestedBy?: SuggestionSource;
  matchedEpisode: number | string | null;
}

export type MatchSource = "visual" | "verified" | "text";
export type SuggestionSource = "hashtag" | "caption" | "comments" | "ai" | "slide";

export interface IdentifyResponse {
  success: boolean;
  results: AnimeResult[];
  error?: string;
  /** Upstream reason for a failure (e.g. "TikWM code -1: …") — diagnostics, no user data. */
  reason?: string;
  /** Base64 data URIs of every image sent to trace.moe — only in development */
  debugImages?: string[];
}
