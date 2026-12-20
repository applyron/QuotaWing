import { describe, expect, it } from 'vitest';
import { isBlockingAxeViolation } from '../e2e/helpers/axePolicy';

describe('Axe WCAG acceptance policy', () => {
  it.each([
    [{ impact: 'moderate', tags: ['wcag2aa'] }, true],
    [{ impact: 'minor', tags: ['wcag22aa'] }, true],
    [{ impact: 'serious', tags: ['best-practice'] }, true],
    [{ impact: 'critical', tags: [] }, true],
    [{ impact: 'minor', tags: ['best-practice'] }, false],
    [{ impact: 'moderate', tags: ['wcag2aaa'] }, false],
  ] as const)('classifies %j as blocking=%s', (violation, expected) => {
    expect(isBlockingAxeViolation(violation)).toBe(expected);
  });
});
