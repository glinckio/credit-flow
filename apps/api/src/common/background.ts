/**
 * Helpers for background workers that claim jobs from PostgreSQL with a lease
 * (AI analysis, ADR-0011; Agentic Operations, ADR-0013).
 */

/**
 * Renews a lease every `intervalMs` while a job runs, so another worker (or a
 * restart) never mistakes a live job for an interrupted one. Renewal errors are
 * reported, never thrown: the job itself decides how to end. Returns `stop`.
 */
export function startLeaseHeartbeat(o: {
  intervalMs: number;
  renew: () => Promise<unknown>;
  onError: (err: unknown) => void;
}): () => void {
  let inFlight = false;
  const timer = setInterval(() => {
    if (inFlight) return; // a slow renewal is never stacked
    inFlight = true;
    o.renew()
      .catch(o.onError)
      .finally(() => (inFlight = false));
  }, o.intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

/** Waits for `promise`, but at most `ms`. Resolves true when it settled in time. */
export async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([
      promise.then(
        () => true,
        () => true,
      ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** How long a worker waits for its current job when the process is shutting down. */
export const SHUTDOWN_GRACE_MS = 25_000;
