// @vitest-environment happy-dom
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CodexDeleteAccountsDialog } from '@/components/codex/CodexDeleteAccountsDialog';

const mocks = vi.hoisted(() => ({ language: 'en' as 'en' | 'tr' }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      const dictionaries = {
        en: {
          'codex.batch.confirmTitle': 'Delete accounts',
          'codex.batch.confirmDescription': `${options?.count ?? 0} accounts will be deleted`,
          'codex.batch.confirmAction': 'Start Deletion',
          'codex.batch.warning': 'Cannot be undone',
          'codex.batch.targets': 'Accounts to delete',
          'codex.batch.resultTitle': 'Deletion complete',
          'codex.batch.resultDescription': 'Results by account',
          'codex.batch.succeeded': 'Succeeded',
          'codex.batch.failed': 'Failed',
          'codex.batch.skipped': 'Skipped',
          'codex.batch.retryFailed': 'Retry Failed',
          'action.close': 'Close',
        },
        tr: {
          'codex.batch.confirmTitle': 'Hesapları sil',
          'codex.batch.confirmDescription': `${options?.count ?? 0} hesap silinecek`,
          'codex.batch.confirmAction': 'Silme İşlemini Başlat',
          'codex.batch.warning': 'Geri alınamaz',
          'codex.batch.targets': 'Silinecek hesaplar',
          'codex.batch.resultTitle': 'Silme işlemi tamamlandı',
          'codex.batch.resultDescription': 'Hesap bazında sonuçlar',
          'codex.batch.succeeded': 'Başarılı',
          'codex.batch.failed': 'Başarısız',
          'codex.batch.skipped': 'Atlandı',
          'codex.batch.retryFailed': 'Başarısızları Yeniden Dene',
          'action.close': 'Kapat',
        },
      } as const;
      return (
        dictionaries[mocks.language][key as keyof (typeof dictionaries)[typeof mocks.language]] ??
        key
      );
    },
  }),
}));

const targets = [
  { id: 'one', identity: 'Primary Workspace' },
  { id: 'two', identity: 'owner@example.com' },
  { id: 'three', identity: 'Fallback Account' },
];

describe('CodexDeleteAccountsDialog', () => {
  beforeEach(() => {
    mocks.language = 'en';
  });

  it.each([
    ['en', 'Accounts to delete', 'Deletion complete'],
    ['tr', 'Silinecek hesaplar', 'Silme işlemi tamamlandı'],
  ] as const)('shows target and result identities in %s', (language, targetLabel, resultTitle) => {
    mocks.language = language;
    const props = {
      open: true,
      targets,
      onOpenChange: vi.fn(),
      onConfirm: vi.fn(),
      onRetry: vi.fn(),
    };
    const { rerender } = render(<CodexDeleteAccountsDialog {...props} result={null} />);

    expect(screen.getByRole('dialog')).toHaveTextContent(targetLabel);
    expect(screen.getByRole('dialog')).toHaveTextContent('Primary Workspace');
    expect(screen.getByRole('dialog')).toHaveTextContent('owner@example.com');

    rerender(
      <CodexDeleteAccountsDialog
        {...props}
        result={{
          total: 3,
          completed: 3,
          succeeded: [targets[0]],
          failed: [targets[1]],
          skipped: [targets[2]],
          running: false,
        }}
      />,
    );

    expect(screen.getByRole('dialog')).toHaveTextContent(resultTitle);
    expect(screen.getByRole('dialog')).toHaveTextContent('Primary Workspace');
    expect(screen.getByRole('dialog')).toHaveTextContent('owner@example.com');
    expect(screen.getByRole('dialog')).toHaveTextContent('Fallback Account');
  });
});
