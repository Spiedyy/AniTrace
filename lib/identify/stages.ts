/**
 * Identify stages, shared by the API route (which reports them) and the page
 * (which shows them). Progress is driven by what the server is really doing,
 * not by a timer.
 */
export type IdentifyStage =
  | "start"
  | "download"
  | "reading"
  | "frames"
  | "verify"
  | "visual"
  | "ai"
  | "slides"
  | "done";

export interface StageInfo {
  /** Progress (0–100) when the stage starts. */
  pct: number;
  label: string;
}

export const STAGES: Record<IdentifyStage, StageInfo> = {
  // Labels say what is happening, not which sources or services are used (owner's call).
  start: { pct: 3, label: "Starting search…" },
  download: { pct: 8, label: "Loading the video…" },
  reading: { pct: 18, label: "Looking at the post…" },
  frames: { pct: 30, label: "Analyzing the video…" },
  verify: { pct: 55, label: "Comparing scenes…" },
  visual: { pct: 65, label: "Searching for a match…" },
  ai: { pct: 85, label: "Taking a closer look…" },
  slides: { pct: 20, label: "Looking at the slides…" },
  done: { pct: 100, label: "Almost done…" },
};

/** Where a stage's progress may creep up to while it runs (the next stage's start). */
export const STAGE_CEILING: Record<IdentifyStage, number> = {
  start: 8,
  download: 18,
  reading: 30,
  frames: 54,
  verify: 64,
  visual: 84,
  ai: 96,
  slides: 90,
  done: 100,
};

export interface StageEvent {
  type: "stage";
  stage: IdentifyStage;
  /** For slideshows: slide n of total. */
  current?: number;
  total?: number;
}

export interface ResultEvent<T = unknown> {
  type: "result";
  status: number;
  data: T;
}

export type IdentifyEvent<T = unknown> = StageEvent | ResultEvent<T>;

/** Content type the page asks for to get stage events. */
export const NDJSON = "application/x-ndjson";

/** Progress and label for a stage event (slides advance per slide). */
export function describeStage(e: StageEvent): StageInfo & { ceiling: number } {
  const info = STAGES[e.stage];
  if (e.stage === "slides" && e.total && e.current) {
    const span = STAGE_CEILING.slides - info.pct;
    return {
      pct: Math.round(info.pct + (span * (e.current - 1)) / e.total),
      ceiling: Math.round(info.pct + (span * e.current) / e.total),
      label: `Looking at slide ${e.current} of ${e.total}…`,
    };
  }
  return { ...info, ceiling: STAGE_CEILING[e.stage] };
}
