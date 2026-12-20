import { describe, expect, it } from 'vitest';
import {
  evaluatePerformanceBudget,
  evaluateMemoryBudget,
  linuxMemory,
  summarizePerformanceSamples,
} from '../../../scripts/lib/performance-budget.mts';

describe('performance budgets', () => {
  it('calculates deterministic p50 and p95 values', () => {
    expect(summarizePerformanceSamples([10, 50, 20, 40, 30])).toEqual({
      count: 5,
      min: 10,
      max: 50,
      p50: 30,
      p95: 50,
    });
  });

  it('uses the stricter value between baseline regression and absolute cap', () => {
    expect(
      evaluatePerformanceBudget({
        samples: [100, 110, 120, 130, 140],
        statistic: 'p95',
        baseline: 100,
        regressionMultiplier: 1.25,
        absoluteCap: 200,
      }),
    ).toMatchObject({ value: 140, limit: 125, passed: false, baselinePending: false });
  });

  it('fails closed against the absolute cap while recording a missing baseline candidate', () => {
    expect(
      evaluatePerformanceBudget({
        samples: [5900, 6100],
        statistic: 'p95',
        baseline: null,
        regressionMultiplier: 1.25,
        absoluteCap: 6000,
      }),
    ).toMatchObject({
      value: 6100,
      limit: 6000,
      passed: false,
      baselinePending: true,
      baselineCandidate: 6100,
    });
  });
});

describe('process tree footprint', () => {
  it('parses the exact Linux rollup fields and refuses missing PSS', () => {
    expect(linuxMemory('Rss:     2048 kB\nPss:  1024 kB\nPss_Dirty:   99 kB')).toEqual({
      rssMiB: 2,
      pssMiB: 1,
    });
    expect(() => linuxMemory('Rss: 2048 kB\nPss_Dirty: 1024 kB')).toThrow();
    expect(() => evaluateMemoryBudget([{ rssMiB: 300 }], 'linux', 512)).toThrow();
  });
  it('caps peak Linux PSS and Windows working set while reporting total RSS', () => {
    const samples = [
      { rssMiB: 900, pssMiB: 512 },
      { rssMiB: 902, pssMiB: 300 },
    ];
    expect(evaluateMemoryBudget(samples, 'linux', 512)).toMatchObject({
      value: 512,
      maxTotalRssMiB: 902,
      passed: true,
    });
    expect(evaluateMemoryBudget(samples, 'linux', 511).passed).toBe(false);
    expect(evaluateMemoryBudget(samples, 'win32', 512).passed).toBe(false);
  });
});
