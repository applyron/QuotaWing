import { expect, type Page } from '@playwright/test';
import axe from 'axe-core';
import { isBlockingAxeViolation } from './axePolicy';

export async function assertNoBlockingAxeViolations(page: Page, selector?: string) {
  // Electron exposes the application window, without a separate browser context for reporting.
  await page.evaluate(axe.source);
  const violations = await page.evaluate(async (scope) => {
    const engine = (window as Window & { axe?: typeof import('axe-core') }).axe;
    if (!engine) throw new Error('axe-core failed to load in the renderer');
    await document.fonts.ready;
    // Measure the settled palette, including opacity transitions when controls become enabled.
    const transitions = document
      .getAnimations()
      .filter(
        (animation) =>
          animation.playState === 'running' &&
          animation.effect?.getComputedTiming().endTime !== Infinity,
      );
    await Promise.allSettled(transitions.map((animation) => animation.finished));
    const results = await engine.run(scope ?? document);
    return results.violations;
  }, selector);
  const blocking = violations.filter(isBlockingAxeViolation);
  expect(blocking, JSON.stringify(blocking, null, 2)).toEqual([]);
}
