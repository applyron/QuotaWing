import { launchProductionSmokeApp, writeReport } from './lib/production-smoke-client.mjs';

const [, , platform, arch] = process.argv;
if (!platform || !arch) {
  console.error('Kullanım: npm run test:e2e:production -- <platform> <arch>');
  process.exit(1);
}

let runtime;
try {
  runtime = await launchProductionSmokeApp({ platform, arch });
  const snapshot = runtime.initialSnapshot;
  const serviceIds = new Set(snapshot.services?.map((service) => service.id));
  for (const serviceId of ['config', 'security', 'codex_monitor', 'orpc_transport']) {
    if (!serviceIds.has(serviceId))
      throw new Error(`PRODUCTION_SMOKE_SERVICE_MISSING:${serviceId}`);
  }
  if (!snapshot.asar) throw new Error('PRODUCTION_SMOKE_ASAR_DISABLED');
  if (!snapshot.trayInitialized) throw new Error('PRODUCTION_SMOKE_TRAY_MISSING');
  if (!snapshot.backgroundServicesStarted) {
    throw new Error('PRODUCTION_SMOKE_BACKGROUND_SERVICES_SKIPPED');
  }
  if (snapshot.cleanupRuns !== 0) throw new Error('PRODUCTION_SMOKE_CLEANUP_ALREADY_RAN');
  const shutdown = await runtime.quit();
  const report = {
    schemaVersion: 1,
    measuredAt: new Date().toISOString(),
    platform,
    arch,
    startupMs: runtime.startupMs,
    snapshot,
    shutdown,
  };
  writeReport(`production-smoke-${platform}-${arch}.json`, report);
  console.log('Production smoke geçti.');
} catch (error) {
  if (runtime) await runtime.forceClose().catch(() => undefined);
  console.error(error);
  process.exit(1);
}
