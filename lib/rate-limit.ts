/**
 * In-memory abuse / cost protection.
 *
 * AniTrace runs as a single Render instance, so process memory is a valid
 * shared store. If it ever runs on several instances, swap these for a shared
 * store (e.g. Upstash Redis) — the function signatures can stay the same.
 */

const MAX_KEYS = 10_000;

export interface RateLimitResult {
  ok: boolean;
  /** Seconds until the oldest hit leaves the window (only when !ok). */
  retryAfter: number;
  remaining: number;
}

export class SlidingWindowLimiter {
  private hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now
  ) {}

  check(key: string): RateLimitResult {
    const now = this.now();
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);

    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      return {
        ok: false,
        retryAfter: Math.max(1, Math.ceil((this.windowMs - (now - recent[0])) / 1000)),
        remaining: 0,
      };
    }

    recent.push(now);
    // Re-insert so Map order approximates least-recently-used.
    this.hits.delete(key);
    this.hits.set(key, recent);
    this.evict();
    return { ok: true, retryAfter: 0, remaining: this.limit - recent.length };
  }

  /** Undo the most recent hit for a key (e.g. the request was rejected later for another reason). */
  refund(key: string): void {
    const recent = this.hits.get(key);
    if (recent?.length) recent.pop();
  }

  reset(): void {
    this.hits.clear();
  }

  private evict(): void {
    while (this.hits.size > MAX_KEYS) {
      const oldest = this.hits.keys().next().value;
      if (oldest === undefined) break;
      this.hits.delete(oldest);
    }
  }
}

/** Counting semaphore with a short bounded wait — caps concurrent ffmpeg/search jobs. */
export class Semaphore {
  private active = 0;
  private waiters: (() => void)[] = [];

  constructor(private readonly max: number, private readonly maxWaiters: number) {}

  get inUse(): number {
    return this.active;
  }

  /** Resolves with a release function, or null when the queue is full or the wait times out. */
  async acquire(timeoutMs: number): Promise<(() => void) | null> {
    if (this.active < this.max) {
      this.active++;
      return this.releaser();
    }
    if (this.waiters.length >= this.maxWaiters) return null;

    return new Promise((resolve) => {
      const grant = () => {
        clearTimeout(timer);
        this.active++;
        resolve(this.releaser());
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== grant);
        resolve(null);
      }, timeoutMs);
      this.waiters.push(grant);
    });
  }

  private releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active--;
      const next = this.waiters.shift();
      if (next) next();
    };
  }
}

/** Fixed daily budget (UTC day) — used to protect prepaid Claude credit. */
export class DailyBudget {
  private day = "";
  private used = 0;

  constructor(private readonly limit: number, private readonly now: () => number = Date.now) {}

  tryConsume(): boolean {
    const today = new Date(this.now()).toISOString().slice(0, 10);
    if (today !== this.day) {
      this.day = today;
      this.used = 0;
    }
    if (this.used >= this.limit) return false;
    this.used++;
    return true;
  }

  get usedToday(): number {
    return this.used;
  }
}

function envInt(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

/**
 * Best-effort client IP. Prefers headers set by the edge proxy (Cloudflare in
 * front of Render) that clients can't forge through it; falls back to the first
 * X-Forwarded-For entry, which a client CAN spoof — that's why there is also a
 * global hourly cap below, which is the real cost guard.
 */
export function getClientIp(headers: Headers): string {
  const direct = headers.get("cf-connecting-ip") ?? headers.get("true-client-ip");
  if (direct) return direct.trim();
  const xff = headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim() || "unknown";
  return headers.get("x-real-ip")?.trim() || "unknown";
}

// ── App-wide singletons (tunable via env without a code change) ─────────────

/** Searches per IP per hour. */
export const identifyPerIpLimiter = new SlidingWindowLimiter(
  envInt("IDENTIFY_PER_IP_PER_HOUR", 20),
  60 * 60_000
);

/** Searches across all users per hour — hard ceiling on trace.moe spend. */
export const identifyGlobalLimiter = new SlidingWindowLimiter(
  envInt("IDENTIFY_GLOBAL_PER_HOUR", 300),
  60 * 60_000
);

/** Concurrent identify jobs. Render free has ~384 MB heap and little CPU. */
export const identifySlots = new Semaphore(envInt("IDENTIFY_MAX_CONCURRENT", 2), 4);

/** Claude vision/text calls per UTC day (~1 cent each). */
export const aiDailyBudget = new DailyBudget(envInt("AI_DAILY_CALL_LIMIT", 150));
