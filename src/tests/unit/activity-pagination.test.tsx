// @vitest-environment happy-dom
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OperationsSettingsTab } from '@/components/settings/OperationsSettingsTab';
import { ActivityLogService } from '@/services/ActivityLogService';
import type { ActivityEventCategory } from '@/types/operations';

const mocks = vi.hoisted(() => ({ directory: '', list: vi.fn() }));
vi.mock('@/config/managerBrand', () => ({ getManagerStorageDir: () => mocks.directory }));
vi.mock('@/utils/logger', () => ({ logger: { warn: vi.fn() } }));
vi.mock('@/actions/operations', () => ({ listActivityEvents: mocks.list }));
vi.mock('@/actions/system', () => ({ openDiagnostics: vi.fn() }));
vi.mock('@/components/ui/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

type Input = { limit?: number; offset?: number; categories?: ActivityEventCategory[] };
let client: QueryClient;
const loadMore = 'settings.operations.activity.loadMore';

function mount() {
  render(
    <QueryClientProvider client={client}>
      <OperationsSettingsTab />
    </QueryClientProvider>,
  );
}

function expectCount(count: number) {
  return waitFor(() => expect(screen.queryAllByTestId(/^activity-event-/)).toHaveLength(count));
}

beforeEach(() => {
  mocks.directory = fs.mkdtempSync(path.join(os.tmpdir(), 'quotawing-activity-'));
  mocks.list.mockReset().mockImplementation(async (input: Input) => ActivityLogService.list(input));
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
});

afterEach(() => {
  cleanup();
  client.clear();
  fs.rmSync(mocks.directory, { recursive: true, force: true });
});

describe('activity pagination through the real retained event log', () => {
  it('reaches all 275 events with fixed pages and starts the new filter at offset zero', async () => {
    for (let index = 0; index < 275; index++) {
      ActivityLogService.record({
        category: index % 3 === 0 ? 'operations' : 'codex',
        action: 'pagination-probe',
        message: `Event ${index}`,
        occurredAt: 1_000 + index,
      });
    }
    mount();
    await expectCount(50);
    for (const count of [100, 150, 200, 250, 275]) {
      fireEvent.click(screen.getByRole('button', { name: loadMore }));
      await expectCount(count);
    }
    expect(screen.queryByRole('button', { name: loadMore })).toBeNull();
    expect(mocks.list.mock.calls.map(([input]) => input)).toEqual(
      [0, 50, 100, 150, 200, 250].map((offset) => ({ limit: 50, offset, categories: undefined })),
    );
    expect(
      new Set(screen.getAllByTestId(/^activity-event-/).map((row) => row.dataset.testid)).size,
    ).toBe(275);
    fireEvent.click(
      screen.getByRole('button', { name: 'settings.operations.activity.categories.operations' }),
    );
    await expectCount(50);
    expect(mocks.list).toHaveBeenLastCalledWith({
      limit: 50,
      offset: 0,
      categories: ['operations'],
    });
    fireEvent.click(screen.getByRole('button', { name: loadMore }));
    await expectCount(92);
    expect(screen.queryByRole('button', { name: loadMore })).toBeNull();
  });

  it('preserves earlier events on a failed next page and retries that offset', async () => {
    for (let index = 0; index < 55; index++) {
      ActivityLogService.record({ category: 'codex', action: 'probe', message: `Event ${index}` });
    }
    mount();
    await expectCount(50);
    mocks.list.mockRejectedValueOnce(new Error('Page failed'));
    fireEvent.click(screen.getByRole('button', { name: loadMore }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    await expectCount(50);
    fireEvent.click(screen.getByRole('button', { name: 'action.retry' }));
    await expectCount(55);
    expect(mocks.list).toHaveBeenLastCalledWith({ limit: 50, offset: 50, categories: undefined });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows loading, error and empty states without an invalid load-more action', async () => {
    let rejectPage!: (error: Error) => void;
    mocks.list.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectPage = reject;
        }),
    );
    mount();
    expect(screen.getByLabelText('settings.operations.activity.loading')).toBeTruthy();
    expect(screen.queryByRole('button', { name: loadMore })).toBeNull();
    rejectPage(new Error('Initial page failed'));
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(screen.queryByText('settings.operations.activity.empty')).toBeNull();
    expect(screen.queryByRole('button', { name: loadMore })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'action.retry' }));
    await waitFor(() =>
      expect(screen.getByText('settings.operations.activity.empty')).toBeTruthy(),
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: loadMore })).toBeNull();
  });
});
