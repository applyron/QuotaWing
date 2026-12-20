const WCAG_A_AA_TAGS = new Set(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa']);

export function isBlockingAxeViolation(violation: {
  impact?: string | null;
  tags?: readonly string[];
}): boolean {
  return (
    violation.impact === 'serious' ||
    violation.impact === 'critical' ||
    (violation.tags ?? []).some((tag) => WCAG_A_AA_TAGS.has(tag))
  );
}
