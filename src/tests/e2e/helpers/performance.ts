import { expect, type TestInfo } from '@playwright/test';
import budgetsJson from '../../../../config/performance/budgets.json';
import {
  evaluatePerformanceBudget,
  type PerformanceStatistic,
} from '../../../../scripts/lib/performance-budget.mts';

type PerformanceMetric =
  | 'coldStartupMs'
  | 'warmStartupMs'
  | 'routeInteractionMs'
  | 'accountInteractionMs'
  | 'controlledActivationMs'
  | 'idleCpuMedianPercent'
  | 'idleCpuP95Percent';

type MetricBudget = {
  statistic: PerformanceStatistic;
  baseline: number | null;
  absoluteCap: number;
};

type PerformanceBudgetManifest = {
  schemaVersion: 1;
  regressionMultiplier: number;
  platforms: Record<string, Partial<Record<PerformanceMetric, MetricBudget>>>;
};

const budgets = budgetsJson as PerformanceBudgetManifest;

export async function attachAndAssertPerformanceMetric(
  testInfo: TestInfo,
  metric: PerformanceMetric,
  samples: number[],
) {
  const platformKey = `${process.platform}-${process.arch}`;
  const budget = budgets.platforms[platformKey]?.[metric];
  if (!budget) {
    throw new Error(`PERFORMANCE_BUDGET_MISSING:${platformKey}:${metric}`);
  }

  const evaluation = evaluatePerformanceBudget({
    samples,
    statistic: budget.statistic,
    baseline: budget.baseline,
    regressionMultiplier: budgets.regressionMultiplier,
    absoluteCap: budget.absoluteCap,
  });
  const report = {
    schemaVersion: budgets.schemaVersion,
    platform: process.platform,
    arch: process.arch,
    metric,
    samples,
    ...evaluation,
    measuredAt: new Date().toISOString(),
  };

  await testInfo.attach(`performance-${metric}.json`, {
    body: Buffer.from(`${JSON.stringify(report, null, 2)}\n`),
    contentType: 'application/json',
  });
  console.log(JSON.stringify(report));
  expect(evaluation.passed, JSON.stringify(report, null, 2)).toBe(true);
  return report;
}
