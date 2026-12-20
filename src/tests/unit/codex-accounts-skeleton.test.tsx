// @vitest-environment happy-dom
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CodexAccountsSkeleton } from '@/components/codex/CodexAccountsSkeleton';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => (key === 'accounts.loading' ? 'Codex hesapları yükleniyor' : key),
  }),
}));

describe('CodexAccountsSkeleton', () => {
  it('uses the localized accessible loading name', () => {
    render(<CodexAccountsSkeleton />);

    expect(screen.getByLabelText('Codex hesapları yükleniyor')).toHaveAttribute(
      'aria-busy',
      'true',
    );
  });
});
