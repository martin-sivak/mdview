// Shared by the test files.
import { expect } from "vitest";

/**
 * Linear-time check without absolute thresholds (a busy CI machine is slow
 * but not quadratic): after a warm-up, best of 5 at size n and at 4n. Linear
 * work roughly quadruples; quadratic work grows 16-fold, so the 8x limit
 * leaves room for noise on a small build machine (a 2-core runner has shown
 * 3.4x for linear work between n and 2n). The 200 ms floor keeps short
 * timings, where a GC pause can triple one sample, from making the ratio noisy.
 */
export async function expectLinear(label: string, make: (n: number) => string, run: (src: string) => void, n: number) {
  // yields between samples: a run of synchronous samples blocks the worker long enough for vitest's RPC to time out
  const breathe = () => new Promise((resolve) => setTimeout(resolve, 0));
  const best = async (src: string) => {
    let t = Infinity;
    for (let i = 0; i < 5; i++) {
      await breathe();
      const s = performance.now();
      run(src);
      t = Math.min(t, performance.now() - s);
    }
    return t;
  };
  run(make(n));
  const t1 = await best(make(n));
  const t2 = await best(make(4 * n));
  expect(t2, `${label}: ${t1.toFixed(1)} ms at n, ${t2.toFixed(1)} ms at 4n`).toBeLessThan(Math.max(8 * t1, 200));
}
