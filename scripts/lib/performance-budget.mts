export type PerformanceStatistic = 'p50' | 'p95' | 'max';

export type PerformanceSampleSummary = {
  count: number;
  min: number;
  max: number;
  p50: number;
  p95: number;
};

function percentile(sortedSamples: number[], percentileValue: number): number {
  const index = Math.max(0, Math.ceil((percentileValue / 100) * sortedSamples.length) - 1);
  return sortedSamples[index]!;
}

export function summarizePerformanceSamples(samples: number[]): PerformanceSampleSummary {
  if (samples.length === 0 || samples.some((sample) => !Number.isFinite(sample) || sample < 0)) {
    throw new Error('PERFORMANCE_SAMPLES_INVALID');
  }

  const sortedSamples = [...samples].sort((left, right) => left - right);
  return {
    count: sortedSamples.length,
    min: sortedSamples[0]!,
    max: sortedSamples.at(-1)!,
    p50: percentile(sortedSamples, 50),
    p95: percentile(sortedSamples, 95),
  };
}

export function evaluatePerformanceBudget({
  samples,
  statistic,
  baseline,
  regressionMultiplier,
  absoluteCap,
}: {
  samples: number[];
  statistic: PerformanceStatistic;
  baseline: number | null;
  regressionMultiplier: number;
  absoluteCap: number;
}) {
  if (
    !Number.isFinite(absoluteCap) ||
    absoluteCap <= 0 ||
    !Number.isFinite(regressionMultiplier) ||
    regressionMultiplier < 1 ||
    (baseline !== null && (!Number.isFinite(baseline) || baseline < 0))
  ) {
    throw new Error('PERFORMANCE_BUDGET_INVALID');
  }

  const summary = summarizePerformanceSamples(samples);
  const value = summary[statistic];
  const baselinePending = baseline === null;
  const limit = baselinePending
    ? absoluteCap
    : Math.min(baseline * regressionMultiplier, absoluteCap);

  return {
    summary,
    statistic,
    value,
    limit,
    absoluteCap,
    baseline,
    baselinePending,
    baselineCandidate: baselinePending ? value : null,
    passed: value <= limit,
  };
}

// Electron maps the same libraries in multiple processes. Keep the raw total
// alongside the proportional footprint, never substitute zero on read failure.
export function linuxMemory(rollup: string) {
  const rss = Number(/^Rss:\s+(\d+) kB$/mu.exec(rollup)?.[1]);
  const pss = Number(/^Pss:\s+(\d+) kB$/mu.exec(rollup)?.[1]);
  if (!(rss > 0 && pss >= 0 && pss <= rss)) throw new Error('INVALID_LINUX_MEMORY');
  return { rssMiB: rss / 1024, pssMiB: pss / 1024 };
}

export function evaluateMemoryBudget(
  samples: { rssMiB: number; pssMiB?: number }[],
  platform: string,
  limit: number,
) {
  const metric = platform === 'linux' ? 'pssMiB' : 'rssMiB';
  const values = samples.map((sample) => sample[metric]);
  if (
    !samples.length ||
    !values.every((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0) ||
    !samples.every(({ rssMiB }) => Number.isFinite(rssMiB) && rssMiB > 0)
  )
    throw Error('MEMORY_METRIC_UNAVAILABLE');
  const value = Math.max(...values);
  return {
    metric,
    value,
    limit,
    maxTotalRssMiB: Math.max(...samples.map((s) => s.rssMiB)),
    passed: value <= limit,
  };
}
