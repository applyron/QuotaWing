// @vitest-environment happy-dom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DashboardPage } from '@/components/DashboardPage';
import type { CodexAccountRecord } from '@/codex/types';

const mocks = vi.hoisted(() => ({
  desktop: null as null | Record<string, unknown>,
  connectivity: 'online' as 'online' | 'offline' | 'network_hint_unavailable',
  language: 'en' as 'en' | 'tr',
  status: null as null | {
    session: { state: string };
    fromCache: boolean;
    liveAccountIdentityKey: string;
    installation?: { available: boolean };
    pendingRuntimeApply?: object;
    accountBridge?: { state: string };
  },
  accounts: [] as CodexAccountRecord[],
  serviceSummary: {
    services: [] as Array<{
      id: 'config' | 'security' | 'codex_monitor' | 'orpc_transport';
      label: string;
      state: 'idle' | 'starting' | 'ready' | 'error' | 'degraded' | 'unsupported';
      message: string | null;
      updatedAt: number;
    }>,
    hasErrors: false,
    updatedAt: 1,
  },
  toast: vi.fn(),
}));

vi.mock('@/hooks/useAppConfig', () => ({
  useAppConfig: () => ({ config: { shared_desktop: !!mocks.desktop } }),
}));
vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ queryKey }: { queryKey: string[] }) => ({
    data: queryKey.includes('shared-desktop') ? mocks.desktop : mocks.serviceSummary,
  }),
}));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, ...props }: React.ComponentProps<'a'> & { to: string }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));

vi.mock('@/hooks/useConnectivityStatus', () => ({
  useConnectivityStatus: () => mocks.connectivity,
}));
vi.mock('@/hooks/useCodex', () => ({
  useActivateCodexAccount: () => ({
    isPending: false,
    activation: { trackingUnavailable: false },
    mutate: vi.fn(),
  }),
  useResolveCodexAccountSwitchRecovery: () => ({ isPending: false, mutate: vi.fn() }),
  useCodexAccounts: () => ({
    data: mocks.accounts,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useCodexStatus: () => ({ data: mocks.status, isLoading: false }),
}));
vi.mock('@/components/ui/use-toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: mocks.language },
    t: (key: string, values?: Record<string, string>) => {
      const dictionaries = {
        en: {
          'dashboard.operationalAlerts.emptyTitle': 'No active operational alerts',
          'dashboard.operationalAlerts.emptyDescription': 'All services are healthy',
          'dashboard.operationalAlerts.startingTitle': 'Services are starting',
          'dashboard.operationalAlerts.startingDescription': 'Wait for required services.',
          'dashboard.operationalAlerts.items.offline.title': 'The app is offline',
          'dashboard.operationalAlerts.items.offline.description': 'Connectivity is unavailable.',
          'dashboard.operationalAlerts.items.service.title': '{{service}} needs attention',
          'dashboard.operationalAlerts.items.service.description': '{{message}}',
          'dashboard.health.services.config': 'Config',
          'dashboard.health.services.security': 'Credential Storage',
          'dashboard.health.services.codex_monitor': 'Codex Monitor',
          'dashboard.health.services.orpc_transport': 'ORPC Transport',
          'dashboard.health.states.idle': 'Idle',
          'dashboard.health.states.starting': 'Starting',
          'dashboard.health.states.ready': 'Ready',
          'dashboard.health.states.error': 'Error',
          'dashboard.health.states.degraded': 'Degraded',
          'dashboard.health.states.unsupported': 'Unsupported',
          'dashboard.health.messages.codex_monitor.unsupported': 'Codex is unavailable',
          'dashboard.health.messages.codex_monitor.idle': 'Codex has not run',
          'dashboard.health.messages.codex_monitor.starting': 'Codex is starting',
          'dashboard.health.messages.codex_monitor.ready': 'Codex is ready',
          'dashboard.health.messages.codex_monitor.degraded': 'Codex is limited',
          'dashboard.health.messages.codex_monitor.error': 'Codex refresh failed',
          'dashboard.activeAccounts.lastRefreshed': 'Last account update: {{date}}',
          'dashboard.activeAccounts.stale': 'Account data is out of date. Last update: {{date}}',
        },
        tr: {
          'dashboard.operationalAlerts.emptyTitle': 'Etkin operasyon uyarısı yok',
          'dashboard.operationalAlerts.emptyDescription': 'Tüm servisler sağlıklı',
          'dashboard.operationalAlerts.startingTitle': 'Servisler hazırlanıyor',
          'dashboard.operationalAlerts.startingDescription': 'Zorunlu servisler bekleniyor.',
          'dashboard.operationalAlerts.items.offline.title': 'Uygulama çevrimdışı',
          'dashboard.operationalAlerts.items.offline.description': 'Bağlantı kullanılamıyor.',
          'dashboard.operationalAlerts.items.service.title': '{{service}} dikkat gerektiriyor',
          'dashboard.operationalAlerts.items.service.description': '{{message}}',
          'dashboard.health.services.config': 'Yapılandırma',
          'dashboard.health.services.security': 'Kimlik Bilgisi Deposu',
          'dashboard.health.services.codex_monitor': 'Codex İzleyici',
          'dashboard.health.services.orpc_transport': 'ORPC Aktarımı',
          'dashboard.health.states.idle': 'Boşta',
          'dashboard.health.states.starting': 'Başlatılıyor',
          'dashboard.health.states.ready': 'Hazır',
          'dashboard.health.states.error': 'Hata',
          'dashboard.health.states.degraded': 'Kısıtlı',
          'dashboard.health.states.unsupported': 'Desteklenmiyor',
          'dashboard.health.messages.codex_monitor.unsupported':
            'Codex CLI bu cihazda kullanılamıyor.',
        },
      } as const;
      let translated: string =
        dictionaries[mocks.language][key as keyof (typeof dictionaries)[typeof mocks.language]] ??
        key;
      Object.entries(values ?? {}).forEach(([name, value]) => {
        translated = translated.replace(`{{${name}}}`, String(value));
      });
      return translated;
    },
  }),
}));

function service(
  id: (typeof mocks.serviceSummary.services)[number]['id'],
  state: (typeof mocks.serviceSummary.services)[number]['state'],
) {
  return { id, label: id, state, message: 'internal diagnostic', updatedAt: 1 };
}

describe('DashboardPage service health', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.desktop = null;
    mocks.connectivity = 'online';
    mocks.language = 'en';
    mocks.accounts = [];
    mocks.status = null;
    mocks.serviceSummary.services = [
      service('config', 'ready'),
      service('security', 'ready'),
      service('codex_monitor', 'ready'),
      service('orpc_transport', 'ready'),
    ];
    mocks.serviceSummary.hasErrors = false;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('puts pending decisions first and drops stale projects after disconnect', () => {
    mocks.desktop = {
      state: 'connected',
      waiting: 1,
      active: 2,
      loaded: 2,
      tasks: [
        { project: 'editor', phase: 'running' },
        { project: 'library', phase: 'both' },
      ],
      automation: { state: 'review' },
    };
    const { rerender } = render(<DashboardPage />);
    const list = within(screen.getByTestId('dashboard-tasks'));
    expect(list.getAllByRole('listitem')[0]).toHaveTextContent('library');
    expect(list.getByText('dashboard.tasks.both')).toBeInTheDocument();
    expect(list.getByText('settings.recovery.status.review')).toBeInTheDocument();
    mocks.desktop.state = 'failed';
    rerender(<DashboardPage />);
    expect(list.queryByText('library')).not.toBeInTheDocument();
    expect(list.getByText('settings.desktop.failed')).toBeInTheDocument();
  });
  it('reconciles the active account before selecting an alternative and hides it during recovery', () => {
    const now = Date.now();
    const saved = { ...account(now, now), label: 'Saved' };
    const live = {
      ...account(now, now),
      id: 'b',
      accountId: 'b',
      label: 'Live',
      isActive: false,
      priority: 1,
    };
    for (const item of [saved, live])
      item.snapshot!.quota = {
        limitId: 'codex',
        limitName: null,
        planType: 'plus',
        credits: null,
        availableResets: 0,
        primary: { usedPercent: 30, windowDurationMins: 300, resetsAt: now + 60000 },
        secondary: { usedPercent: 50, windowDurationMins: 10080, resetsAt: now + 120000 },
      };
    mocks.accounts = [saved, live];
    mocks.status = {
      session: { state: 'ready' },
      fromCache: false,
      liveAccountIdentityKey: 'b',
      installation: { available: true },
    };
    const { rerender } = render(<DashboardPage />);
    const active = screen.getByTestId('dashboard-active-account');
    expect(active).toHaveTextContent('Live');
    expect(within(active).getByTestId('reset-count')).toHaveTextContent('0');
    expect(screen.getByTestId('account-recommendation')).toHaveTextContent('Saved');
    mocks.status.fromCache = true;
    rerender(<DashboardPage />);
    expect(active).toHaveTextContent('Saved');
    expect(screen.getByTestId('account-recommendation')).toHaveTextContent('Live');
    mocks.status.accountBridge = { state: 'recovery_required' };
    rerender(<DashboardPage />);
    expect(screen.queryByTestId('account-recommendation')).not.toBeInTheDocument();
    expect(screen.getByTestId('codex-bridge-resolve-recovery')).toBeInTheDocument();
    mocks.status.accountBridge = { state: 'idle' };
    mocks.status.pendingRuntimeApply = {};
    rerender(<DashboardPage />);
    expect(screen.queryByTestId('account-recommendation')).not.toBeInTheDocument();
    expect(
      screen.getByText('dashboard.operationalAlerts.items.pendingActivation.title'),
    ).toBeInTheDocument();
  });

  it('removes an expired recommendation at reset and distinguishes exhaustion from a low quota', () => {
    vi.useFakeTimers();
    const now = 1700000000000;
    vi.setSystemTime(now);
    const limited = account(now, now);
    const candidate = { ...account(now, now), id: 'b', accountId: 'b', isActive: false };
    const exhausted = { ...account(now, now), id: 'c', accountId: 'c', isActive: false };
    for (const item of [limited, candidate, exhausted]) {
      item.snapshot!.quota = {
        limitId: 'codex',
        limitName: null,
        planType: 'plus',
        credits: null,
        primary: {
          usedPercent: item === limited ? 92 : item === exhausted ? 100 : 25,
          windowDurationMins: 300,
          resetsAt: now + 1000,
        },
        secondary: { usedPercent: 50, windowDurationMins: 10080, resetsAt: now + 60000 },
      };
    }
    mocks.accounts = [limited, candidate, exhausted];
    mocks.status = {
      session: { state: 'ready' },
      fromCache: false,
      liveAccountIdentityKey: limited.accountId,
      installation: { available: true },
    };
    render(<DashboardPage />);
    expect(screen.getByTestId('account-recommendation')).toBeInTheDocument();
    expect(
      screen.getByText('dashboard.operationalAlerts.items.quotaLimited.title'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('dashboard.operationalAlerts.items.quotaExhausted.title'),
    ).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.queryByTestId('account-recommendation')).not.toBeInTheDocument();
    expect(
      screen.queryByText('dashboard.operationalAlerts.items.quotaExhausted.title'),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText('dashboard.operationalAlerts.items.quotaUnknown.title'),
    ).toBeInTheDocument();
  });

  it('shows live verification only for a matching fresh ready identity', () => {
    const active = { ...account(1, 2), isActive: true, workspace: null };
    mocks.accounts = [active];
    mocks.status = {
      session: { state: 'ready' },
      fromCache: false,
      liveAccountIdentityKey: 'unknown',
    };
    const { rerender } = render(<DashboardPage />);
    expect(screen.getByText('codex.health.lastKnown')).toBeInTheDocument();
    mocks.status.liveAccountIdentityKey = active.accountId;
    mocks.status.fromCache = true;
    rerender(<DashboardPage />);
    expect(screen.getByText('codex.health.lastKnown')).toBeInTheDocument();
    mocks.status.fromCache = false;
    rerender(<DashboardPage />);
    expect(screen.getByText('codex.health.liveVerified')).toBeInTheDocument();
    mocks.status.session.state = 'unavailable';
    rerender(<DashboardPage />);
    expect(screen.getByText('codex.health.lastKnown')).toBeInTheDocument();
  });

  it('does not report the system healthy while a required service is idle', () => {
    mocks.serviceSummary.services[2] = service('codex_monitor', 'idle');

    render(<DashboardPage />);

    expect(screen.queryByTestId('all-systems-healthy')).not.toBeInTheDocument();
  });

  it('raises unsupported services with a localized explanation instead of the technical id', () => {
    mocks.serviceSummary.services[2] = service('codex_monitor', 'unsupported');

    render(<DashboardPage />);

    const details = screen.getByTestId('dashboard-service-health');
    expect(details).not.toHaveAttribute('open');
    expect(screen.getAllByText('Codex is unavailable')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /needs attention/ }));
    expect(details).toHaveAttribute('open');
    expect(screen.queryByText('codex_monitor')).not.toBeInTheDocument();
  });

  it.each([
    ['idle', 'Idle'],
    ['starting', 'Starting'],
    ['ready', 'Ready'],
    ['degraded', 'Degraded'],
    ['unsupported', 'Unsupported'],
    ['error', 'Error'],
  ] as const)('renders the %s service state', (state, label) => {
    mocks.serviceSummary.services[2] = service('codex_monitor', state);

    render(<DashboardPage />);

    expect(screen.getByTestId('service-health-codex_monitor')).toHaveTextContent(label);
  });

  it('renders the unsupported explanation in Turkish', () => {
    mocks.language = 'tr';
    mocks.serviceSummary.services[2] = service('codex_monitor', 'unsupported');

    render(<DashboardPage />);

    expect(screen.getAllByText('Codex CLI bu cihazda kullanılamıyor.')).toHaveLength(1);
  });

  it('does not promote the browser network hint to a critical Dashboard alert', () => {
    mocks.connectivity = 'network_hint_unavailable';
    render(<DashboardPage />);

    expect(mocks.toast).not.toHaveBeenCalled();
    expect(screen.queryByText('The app is offline')).not.toBeInTheDocument();
  });

  it('notifies a critical service alert again after it is resolved and reappears', () => {
    mocks.serviceSummary.services[2] = service('codex_monitor', 'error');
    const { rerender } = render(<DashboardPage />);
    expect(mocks.toast).toHaveBeenCalledTimes(1);

    mocks.serviceSummary.services[2] = service('codex_monitor', 'ready');
    rerender(<DashboardPage />);
    mocks.serviceSummary.services[2] = service('codex_monitor', 'error');
    rerender(<DashboardPage />);

    expect(mocks.toast).toHaveBeenCalledTimes(2);
  });

  it('uses the newest account or snapshot timestamp and warns after ten minutes', () => {
    vi.useFakeTimers();
    const now = Date.parse('2026-08-04T12:00:00.000Z');
    vi.setSystemTime(now);
    mocks.accounts = [account(now - 11 * 60_000, now - 5 * 60_000)];

    const { rerender } = render(<DashboardPage />);

    expect(screen.getByTestId('dashboard-account-freshness')).toHaveTextContent(
      'Last account update:',
    );
    expect(screen.getByTestId('dashboard-account-freshness')).not.toHaveTextContent('out of date');

    mocks.accounts = [account(now - 11 * 60_000, now - 10 * 60_000 - 1)];
    rerender(<DashboardPage />);

    expect(screen.getByTestId('dashboard-account-freshness')).toHaveTextContent(
      'Account data is out of date',
    );
  });
});

function account(
  lastRefreshedAt: number | null,
  snapshotLastUpdatedAt: number,
): CodexAccountRecord {
  return {
    id: 'account-1',
    email: 'owner@example.com',
    label: null,
    accountId: 'account-1',
    authMode: 'chatgpt',
    workspace: null,
    isActive: true,
    sortOrder: 0,
    createdAt: 1,
    updatedAt: 1,
    lastRefreshedAt,
    snapshot: {
      session: {
        state: 'ready',
        accountType: 'chatgpt',
        authMode: 'chatgpt',
        email: 'owner@example.com',
        planType: 'plus',
        requiresOpenaiAuth: false,
        serviceTier: null,
        agentMode: null,
        lastUpdatedAt: snapshotLastUpdatedAt,
      },
      quota: null,
      quotaByLimitId: null,
      lastUpdatedAt: snapshotLastUpdatedAt,
    },
  };
}
