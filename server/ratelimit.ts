export interface RateLimits {
  perCaller: number;
  total: number;
  windowMs: number;
  callers: number;
}

export const DEFAULT_LIMITS: RateLimits = {
  perCaller: 40,
  total: 600,
  windowMs: 60_000,
  callers: 10_000,
};

/** Fixed windows, in memory, with a fixed number of callers remembered. */
export function createRateLimit(limits: RateLimits = DEFAULT_LIMITS, now = () => Date.now()) {
  const callers = new Map<string, { start: number; count: number }>();
  let total = { start: 0, count: 0 };
  return {
    /** Seconds until the caller may try again, or `0` when the request is let through. */
    check(caller: string): number {
      const time = now();
      let entry = callers.get(caller);
      if (!entry || time - entry.start >= limits.windowMs) {
        callers.delete(caller);
        if (callers.size >= limits.callers) callers.delete(callers.keys().next().value!);
        entry = { start: time, count: 0 };
        callers.set(caller, entry);
      }
      const wait = (start: number) => Math.max(1, Math.ceil((start + limits.windowMs - time) / 1000));
      // A caller over its own limit does not use up what is left for everybody else.
      if (entry.count >= limits.perCaller) return wait(entry.start);
      if (time - total.start >= limits.windowMs) total = { start: time, count: 0 };
      if (total.count >= limits.total) return wait(total.start);
      entry.count++;
      total.count++;
      return 0;
    },
    get size() {
      return callers.size;
    },
  };
}
