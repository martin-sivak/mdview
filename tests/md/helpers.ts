// Shared by the test files.
import { expect } from "vitest";

/**
 * Linear-time check without absolute thresholds (a busy CI machine is slow
 * but not quadratic): after a warm-up, best of 5 at size n and at 2n. Linear
 * work roughly doubles; quadratic work quadruples, and the inputs are sized
 * so a quadratic regression takes far longer (seconds) than the 100 ms floor
 * that keeps short timings, where a GC pause can triple one sample, from
 * making the ratio noisy.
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
  const t2 = await best(make(2 * n));
  expect(t2, `${label}: ${t1.toFixed(1)} ms at n, ${t2.toFixed(1)} ms at 2n`).toBeLessThan(Math.max(3 * t1, 100));
}
