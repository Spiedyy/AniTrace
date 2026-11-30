import { describeStage, type StageEvent } from "@/lib/identify/stages";

const TICK_MS = 250;
/** Share of the remaining gap to the stage ceiling covered per tick (slow ease-in). */
const CREEP = 0.04;

const LABEL_PAUSED = "Paused — switch back to this tab to continue…";
const LABEL_FINISHING = "Wrapping up…";

export interface StageProgress {
  /** Jump to a stage reported by the server. Progress never moves backwards. */
  setStage(e: StageEvent): void;
  stop(): void;
}

/**
 * Progress driven by the server's real stages (NDJSON from /api/identify).
 * Within a stage it creeps toward that stage's ceiling so the bar never looks
 * frozen, but it never passes the next stage before the server gets there.
 */
export function startStageProgress(onUpdate: (progress: number, label: string) => void): StageProgress {
  let pct = 2;
  let ceiling = 8;
  let label = "Starting search…";

  const emit = () => onUpdate(Math.round(pct), label);
  emit();
  const id = setInterval(() => {
    const target = ceiling - 1;
    if (pct < target) {
      pct = Math.min(target, pct + Math.max(0.15, (target - pct) * CREEP));
      emit();
    }
  }, TICK_MS);

  return {
    setStage(e) {
      const d = describeStage(e);
      pct = Math.max(pct, d.pct);
      ceiling = Math.max(d.ceiling, pct + 1);
      label = d.label;
      emit();
    },
    stop() {
      clearInterval(id);
    },
  };
}

export { LABEL_PAUSED, LABEL_FINISHING };
