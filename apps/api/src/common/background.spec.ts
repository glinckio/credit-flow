import { settlesWithin, startLeaseHeartbeat } from './background.js';

describe('startLeaseHeartbeat', () => {
  afterEach(() => vi.useRealTimers());

  it('renews on every interval until stopped, without stacking slow renewals', async () => {
    vi.useFakeTimers();
    let calls = 0;
    let release!: () => void;
    const stop = startLeaseHeartbeat({
      intervalMs: 1000,
      renew: () => {
        calls++;
        return calls === 2 ? new Promise<void>((r) => (release = r)) : Promise.resolve();
      },
      onError: () => undefined,
    });
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000); // 2nd renewal hangs
    await vi.advanceTimersByTimeAsync(3000); // skipped while it hangs
    expect(calls).toBe(2);
    release();
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(3);
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toBe(3);
  });

  it('reports renewal errors instead of throwing', async () => {
    vi.useFakeTimers();
    const errors: unknown[] = [];
    const stop = startLeaseHeartbeat({
      intervalMs: 10,
      renew: () => Promise.reject(new Error('db down')),
      onError: (e) => errors.push(e),
    });
    await vi.advanceTimersByTimeAsync(10);
    stop();
    expect(errors).toHaveLength(1);
  });
});

describe('settlesWithin', () => {
  it('tells whether the promise settled (even rejected) before the limit', async () => {
    expect(await settlesWithin(Promise.resolve(), 50)).toBe(true);
    expect(await settlesWithin(Promise.reject(new Error('x')), 50)).toBe(true);
    expect(await settlesWithin(new Promise(() => undefined), 20)).toBe(false);
  });
});
