// @vitest-environment happy-dom
import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useDesktopSwitch } from '@/hooks/useDesktopSwitch';
import { CodexAccountPanel } from '@/components/CodexAccountPanel';

const mocks = vi.hoisted(() => ({
  status: vi.fn(),
  startLogin: vi.fn(),
  refreshAccount: vi.fn(),
  accounts: vi.fn(),
  deleteMutation: vi.fn(),
  resolveSwitchRecovery: vi.fn(),
  serviceHealth: vi.fn(),
  checkCredentialStorage: vi.fn(),
  toast: vi.fn(),
}));

function idleMutation() {
  return {
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    isPending: false,
    variables: undefined,
    activation: {
      pending: null,
      trackingUnavailable: false,
      canRetry: false,
      uncertain: false,
      result: null,
      errorCode: null,
    },
    retryPending: vi.fn(),
  };
}

vi.mock('@/components/theme-provider', () => ({ useTheme: () => ({ resolvedTheme: 'dark' }) }));
vi.mock('@/hooks/useCodex', () => ({
  useCodexStatus: (...args: unknown[]) => mocks.status(...args),
  useCodexAccounts: () => mocks.accounts(),
  useSetCodexAccountPriority: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteCodexAccount: () => mocks.deleteMutation(),
  useResolveCodexAccountSwitchRecovery: () => mocks.resolveSwitchRecovery(),
  useRefreshAllCodexAccounts: () => idleMutation(),
  useRefreshCodexAccount: () => mocks.refreshAccount(),
  useRefreshCodexStatus: () => idleMutation(),
  useActivateCodexAccount: () => idleMutation(),
  useStartCodexLogin: () => mocks.startLogin(),
  useStartCodexDeviceCodeLogin: () => idleMutation(),
  useCompleteCodexLogin: () => idleMutation(),
  useCancelCodexLogin: () => idleMutation(),
}));

vi.mock('@/components/ui/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));

vi.mock('@/hooks/useServiceHealth', () => ({
  useServiceHealth: () => mocks.serviceHealth(),
  useCheckCredentialStorage: () => mocks.checkCredentialStorage(),
  usePlatform: () => ({ data: 'linux' }),
  isCredentialStorageReady: (summary: { services?: Array<{ id: string; state: string }> }) =>
    summary?.services?.find((service) => service.id === 'security')?.state === 'ready',
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en', resolvedLanguage: 'en' },
    t: (key: string, options?: Record<string, unknown>) => {
      const values: Record<string, string> = {
        'codex.toolbar.title': `${options?.count ?? 0} saved accounts`,
        'codex.addAccount': 'Add Codex Account',
        'codex.actions.refreshAll': 'Refresh All',
        'codex.actions.activate': 'Activate',
        'codex.actions.reauth': 'Sign In Again',
        'codex.actions.more': `More actions for ${options?.identity ?? ''}`,
        'codex.cardActive': 'Active',
        'codex.activeStrip.label': 'Active Codex account',
        'codex.bridge.title': 'Global Codex account',
        'codex.bridge.phase.idle': 'Ready',
        'codex.bridge.phase.recovery_required': 'Recovery required',
        'codex.bridge.description.idle': 'Account changes are coordinated safely.',
        'codex.bridge.result.state_uncertain': 'The global account state could not be verified.',
        'codex.bridge.recovery.action': 'Verify State and Unlock',
        'codex.bridge.recovery.outcome.cleared.title': 'Account switching unlocked',
        'codex.bridge.recovery.outcome.cleared.description': 'The stale transaction was cleared.',
        'codex.search.label': 'Search Codex accounts',
        'codex.search.placeholder': 'Search name, email, or account ID',
        'codex.search.empty': 'No accounts match.',
        'codex.filter.label': 'Account health filter',
        'codex.filter.all': 'All',
        'codex.filter.ready': 'Ready',
        'codex.filter.limited': 'Limited',
        'codex.filter.requires_login': 'Sign-In Required',
        'codex.sort.label': 'Sort accounts',
        'codex.sort.recommended': 'Recommended',
        'codex.sort.fiveHour': '5-hour quota',
        'codex.sort.weekly': 'Weekly quota',
        'codex.sort.updated': 'Last updated',
        'codex.sort.name': 'Account name',
        'codex.batch.selectAll': 'Select All',
        'codex.batch.selected': `${options?.visible ?? 0} visible / ${options?.total ?? 0} selected`,
        'codex.batch.clear': 'Clear Selection',
        'codex.batch.delete': 'Delete Selected',
        'codex.batch.confirmTitle': 'Delete accounts',
        'codex.batch.confirmDescription': 'Permanent deletion',
        'codex.batch.confirmAction': 'Start Deletion',
        'codex.batch.warning': 'Cannot be undone',
        'codex.batch.resultTitle': 'Deletion complete',
        'codex.batch.resultDescription': 'Results',
        'codex.batch.succeeded': 'Succeeded',
        'codex.batch.failed': 'Failed',
        'codex.batch.skipped': 'Skipped',
        'codex.batch.retryFailed': 'Retry Failed',
        'codex.security.unavailableTitle': 'Credential storage unavailable',
        'codex.security.unavailableDescription': 'Secret-backed account actions are locked.',
        'codex.security.retry': 'Check Again',
        'codex.security.platform.linux': 'Unlock the system secret service.',
        'codex.health.ready': 'Ready',
        'codex.health.limited': 'Limited',
        'codex.health.attention': 'Needs attention',
        'codex.health.liveVerified': 'Live verified',
        'codex.labels.lastUpdated': 'Last updated',
        'codex.actions.refresh': 'Refresh',
        'a11y.selectAccount': `Select ${options?.target ?? ''}`,
        'action.close': 'Close',
      };
      return values[key] ?? key;
    },
  }),
}));

function account(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    email: `${id}@example.invalid`,
    label: id,
    accountId: `${id}-account-identity`,
    authMode: 'chatgpt',
    workspace: null,
    isActive: false,
    sortOrder: 0,
    createdAt: 1,
    updatedAt: 2,
    lastRefreshedAt: 3,
    snapshot: {
      session: { state: 'ready', planType: 'pro' },
      quota: {
        primary: { usedPercent: 25, resetsAt: Date.now() + 100000, windowDurationMins: 300 },
        secondary: { usedPercent: 45, resetsAt: Date.now() + 200000, windowDurationMins: 10080 },
      },
      quotaByLimitId: null,
      lastUpdatedAt: Date.now(),
    },
    ...overrides,
  };
}

describe('CodexAccountPanel operational table', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    );
    mocks.status.mockReturnValue({
      isLoading: false,
      isError: false,
      data: {
        installation: { available: true, codexCliPath: '/fixture/codex', reason: 'ready' },
        liveAccountIdentityKey: 'active-account-identity',
        session: { state: 'ready' },
        pendingRuntimeApply: null,
      },
    });
    mocks.accounts.mockReturnValue({
      isLoading: false,
      isError: false,
      data: [
        account('active', { isActive: true }),
        account('ready'),
        account('limited', {
          snapshot: {
            ...account('limited').snapshot,
            quota: { primary: { usedPercent: 95 }, secondary: { usedPercent: 20 } },
            session: { state: 'ready', planType: 'plus' },
          },
        }),
      ],
      refetch: vi.fn(),
    });
    mocks.startLogin.mockReturnValue(idleMutation());
    mocks.refreshAccount.mockReturnValue(idleMutation());
    mocks.deleteMutation.mockReturnValue(idleMutation());
    mocks.resolveSwitchRecovery.mockReturnValue(idleMutation());
    mocks.serviceHealth.mockReturnValue({
      data: {
        services: [{ id: 'security', state: 'ready' }],
        hasErrors: false,
        updatedAt: 1,
      },
    });
    mocks.checkCredentialStorage.mockReturnValue(idleMutation());
  });

  it('masaüstü durumu tek zamanlayıcıyla yeniler ve panel etkin hesabı ayrı gösterir', () => {
    renderHook(() => useDesktopSwitch(vi.fn(), () => false));
    render(<CodexAccountPanel />);
    const idle = { state: { data: { accountBridge: { state: 'idle' } } } };
    expect(mocks.status.mock.calls.at(-1)?.[0].refetchInterval(idle)).toBe(false);
    expect(window.electron.publishDesktop).toHaveBeenCalledWith(
      expect.objectContaining({ recommended: 'ready' }),
    );
    const options = mocks.status.mock.calls[0]?.[0];
    expect(options).toMatchObject({ enabled: true, refresh: false });
    expect(options.refetchInterval(idle)).toBe(300000);
    expect(
      options.refetchInterval({ state: { data: { accountBridge: { state: 'switching' } } } }),
    ).toBe(1000);
    expect(screen.getByTestId('active-account-strip')).toHaveTextContent('active');
    expect(screen.getByTestId('codex-account-table')).not.toHaveTextContent(
      'active@example.invalid',
    );
  });

  it('yarım kalmış yerel işlemi kimlik sızdırmadan kurtarma eylemiyle gösterir', async () => {
    const resolve = idleMutation();
    resolve.mutate = vi.fn((_input: unknown, callbacks: { onSuccess: (result: unknown) => void }) =>
      callbacks.onSuccess({ outcome: 'cleared' }),
    ) as typeof resolve.mutate;
    mocks.resolveSwitchRecovery.mockReturnValue(resolve);
    mocks.status.mockReturnValue({
      isLoading: false,
      isError: false,
      data: {
        installation: { available: true, codexCliPath: '/fixture/codex', reason: 'ready' },
        liveAccountIdentityKey: 'active-account-identity',
        session: { state: 'ready' },
        pendingRuntimeApply: null,
        accountBridge: {
          state: 'recovery_required',
          transactionId: 'secret-transaction-id',
          source: 'manager',
          targetAccountRef: 'secret-account-ref',
          reasonCode: 'state_uncertain',
          updatedAt: 1,
        },
      },
    });

    render(<CodexAccountPanel />);
    const strip = screen.getByTestId('codex-account-bridge-strip');
    expect(strip).not.toHaveTextContent('secret-transaction-id');
    expect(strip).not.toHaveTextContent('secret-account-ref');
    fireEvent.click(screen.getByTestId('codex-bridge-resolve-recovery'));
    await waitFor(() => expect(resolve.mutate).toHaveBeenCalledTimes(1));
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Account switching unlocked' }),
    );
  });

  it('keeps sign-in retry tied to the selected account when launching the browser fails', async () => {
    const login = idleMutation();
    login.mutate.mockImplementation((_input, callbacks) =>
      callbacks.onError(new Error('CODEX_LOGIN_FAILED')),
    );
    mocks.startLogin.mockReturnValue(login);
    const target = account('expired');
    mocks.accounts.mockReturnValue({
      data: [{ ...target, snapshot: { ...target.snapshot, session: { state: 'requires_login' } } }],
    });
    render(<CodexAccountPanel />);
    fireEvent.click(screen.getByRole('button', { name: /Sign In Again · expired/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'codex.loginDialog.startFailedTitle',
    );
    fireEvent.click(screen.getByRole('button', { name: 'action.retry' }));
    await waitFor(() => expect(login.mutate).toHaveBeenCalledTimes(2));
    expect(login.mutate).toHaveBeenLastCalledWith({ accountId: 'expired' }, expect.any(Object));
  });

  it('offers an inline retry for exactly the failed account', () => {
    const refresh = {
      ...idleMutation(),
      variables: 'ready',
      error: new Error('CODEX_ACCOUNT_NOT_FOUND'),
    };
    mocks.refreshAccount.mockReturnValue(refresh);
    render(<CodexAccountPanel />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('codex.refreshHelp');
    fireEvent.click(screen.getByRole('button', { name: 'action.retry' }));
    expect(refresh.mutate).toHaveBeenCalledWith('ready');
  });

  it('yerel arama ve sağlık filtresini uygular', async () => {
    render(<CodexAccountPanel />);
    fireEvent.change(screen.getByLabelText('Search Codex accounts'), {
      target: { value: 'ready' },
    });
    expect(screen.getByTestId('codex-account-table')).toHaveTextContent('ready@example.invalid');
    await waitFor(() =>
      expect(screen.getByTestId('codex-account-table')).not.toHaveTextContent(
        'limited@example.invalid',
      ),
    );
    fireEvent.change(screen.getByLabelText('Search Codex accounts'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Limited' }));
    expect(screen.getByTestId('codex-account-table')).toHaveTextContent('limited@example.invalid');
  });

  it('toplu silmede ürün dialogunu kullanır ve başarısız hesabı seçili bırakır', async () => {
    const mutateAsync = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('fail'));
    mocks.deleteMutation.mockReturnValue({ ...idleMutation(), mutateAsync });
    render(<CodexAccountPanel />);
    fireEvent.click(screen.getByLabelText('Select ready'));
    fireEvent.click(screen.getByLabelText('Select limited'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete Selected' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Cannot be undone');
    expect(screen.getByRole('dialog')).toHaveTextContent('ready');
    expect(screen.getByRole('dialog')).toHaveTextContent('limited');
    fireEvent.click(screen.getByRole('button', { name: 'Start Deletion' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveTextContent('Deletion complete'));
    expect(screen.getByRole('dialog')).toHaveTextContent('limited');
    expect(screen.getByText('1 visible / 1 selected')).toBeInTheDocument();
  });

  it('arama görünmez yaptığı seçimleri temizler ve toplu çubuk görünür/toplamı açıklar', async () => {
    render(<CodexAccountPanel />);
    fireEvent.click(screen.getByLabelText('Select ready'));
    fireEvent.click(screen.getByLabelText('Select limited'));

    expect(screen.getByText('2 visible / 2 selected')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search Codex accounts'), {
      target: { value: 'ready' },
    });

    await waitFor(() => expect(screen.getByText('1 visible / 1 selected')).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText('Search Codex accounts'), { target: { value: '' } });
    expect(screen.getByLabelText('Select limited')).not.toBeChecked();
  });

  it('hesap listesi yenilenince artık seçilebilir olmayan kimlikleri temizler', async () => {
    const accountQuery = mocks.accounts();
    mocks.accounts.mockReturnValue(accountQuery);
    const { rerender } = render(<CodexAccountPanel />);
    fireEvent.click(screen.getByLabelText('Select ready'));
    expect(screen.getByText('1 visible / 1 selected')).toBeInTheDocument();

    mocks.accounts.mockReturnValue({
      ...accountQuery,
      data: accountQuery.data.filter((item: { id: string }) => item.id !== 'ready'),
    });
    rerender(<CodexAccountPanel />);

    await waitFor(() =>
      expect(screen.queryByText('1 visible / 1 selected')).not.toBeInTheDocument(),
    );
  });

  it('credential storage hazır değilken gizli eylemleri kilitler ve yeniden denetleme sunar', () => {
    const check = idleMutation();
    mocks.serviceHealth.mockReturnValue({
      data: {
        services: [{ id: 'security', state: 'error' }],
        hasErrors: true,
        updatedAt: 1,
      },
    });
    mocks.checkCredentialStorage.mockReturnValue(check);

    render(<CodexAccountPanel />);

    expect(screen.getByRole('alert')).toHaveTextContent('Credential storage unavailable');
    expect(screen.getByRole('button', { name: 'Refresh All' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add Codex Account' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Check Again' }));
    expect(check.mutate).toHaveBeenCalledTimes(1);
  });
});
