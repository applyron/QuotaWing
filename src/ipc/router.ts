import { app } from './app';
import { theme } from './theme';
import { window } from './window';
import { configRouter } from './config/router';
import { codexRouter } from './codex/router';
import { operationsRouter } from './operations';
import { removalRouter } from './removal/router';

import { os } from '@orpc/server';
import { z } from 'zod';
import { systemHandler } from './system/handler';
import { logger } from '../utils/logger';
import { ipcRequestLifecycle } from './requestLifecycle';

// Log middleware setup
const logMiddleware = os.middleware(async ({ next, path }) => {
  try {
    return await ipcRequestLifecycle.run(path, () => next({}));
  } catch (err) {
    logger.error(`[ORPC] Error in handler for ${JSON.stringify(path)}:`, err);
    throw err;
  }
});

// Explicit Router Definition
export const router = os.use(logMiddleware).router({
  ping: os.output(z.string()).handler(async () => 'pong'),

  theme,
  window,
  app,
  config: configRouter,
  operations: operationsRouter,
  codex: codexRouter,
  removal: removalRouter,
  system: systemHandler,
});
