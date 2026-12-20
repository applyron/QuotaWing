import { evaluatePerformanceBudget, evaluateMemoryBudget } from './lib/performance-budget.mts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchProductionSmokeApp, writeReport } from './lib/production-smoke-client.mjs';

const [, , platform, arch] = process.argv;
if (!platform || !arch) {
  console.error('Kullanım: node scripts/test-production-performance.mjs <platform> <arch>');
  process.exit(1);
}

const manifest = JSON.parse(
  fs.readFileSync(path.join(process.cwd(), 'config', 'performance', 'budgets.json'), 'utf8'),
);
const platformKey = `${platform}-${arch}`;

function evaluate(metric, samples) {
  const budget = manifest.platforms[platformKey]?.[metric];
  if (!budget) throw new Error(`PERFORMANCE_BUDGET_MISSING:${platformKey}:${metric}`);
  return {
    metric,
    samples,
    ...evaluatePerformanceBudget({
      ...budget,
      samples,
      regressionMultiplier: manifest.regressionMultiplier,
    }),
  };
}

async function runQuick() {
  const cold = [];
  const warm = [];
  for (let index = 0; index < 5; index += 1) {
    const runtime = await launchProductionSmokeApp({ platform, arch });
    cold.push(runtime.startupMs);
    await runtime.quit();
  }

  const warmHome = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-warm-home-'));
  try {
    const seed = await launchProductionSmokeApp({
      platform,
      arch,
      launchHome: warmHome,
      cleanupHome: false,
    });
    await seed.quit();
    for (let index = 0; index < 5; index += 1) {
      const runtime = await launchProductionSmokeApp({
        platform,
        arch,
        launchHome: warmHome,
        cleanupHome: false,
      });
      warm.push(runtime.startupMs);
      await runtime.quit();
    }

    const runtime = await launchProductionSmokeApp({
      platform,
      arch,
      launchHome: warmHome,
      cleanupHome: false,
    });
    const cpu = [];
    const memory = [];
    try {
      runtime.metrics(); // Establish the CPU baseline before the first timed sample.
      for (let second = 0; second < 60; second += 1) {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        const { cpuPercent, rssMiB, pssMiB } = runtime.metrics();
        cpu.push(cpuPercent);
        memory.push({ rssMiB, pssMiB });
      }
      await runtime.quit();
    } catch (error) {
      await runtime.forceClose();
      throw error;
    }

    const evaluations = [
      evaluate('coldStartupMs', cold),
      evaluate('warmStartupMs', warm),
      evaluate('idleCpuMedianPercent', cpu),
      evaluate('idleCpuP95Percent', cpu),
      evaluateMemoryBudget(memory, platform, manifest.memoryCapMiB),
    ];
    const report = {
      schemaVersion: manifest.schemaVersion,
      measuredAt: new Date().toISOString(),
      platform,
      arch,
      mode: 'quick',
      retryCount: 0,
      evaluations,
    };
    const failures = evaluations.filter((evaluation) => !evaluation.passed);
    const reportPath = writeReport(
      `performance-quick-${platform}-${arch}.json`,
      report,
      failures.length === 0,
    );
    if (failures.length > 0) throw new Error(`PERFORMANCE_BUDGET_FAILED:${reportPath}`);
    console.log('Hızlı performans bütçeleri geçti.');
  } finally {
    fs.rmSync(warmHome, { recursive: true, force: true });
  }
}

await runQuick();
