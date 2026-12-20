import { describe, expect, it, vi } from 'vitest';
import { registerRendererRecoveryHandlers } from '@/main/createMainWindow';

function createHarness() {
  const listeners = new Map<string, (...args: any[]) => void>();
  const reload = vi.fn();
  const closeApplication = vi.fn();
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const mainWindow = {
    isDestroyed: vi.fn(() => false),
    webContents: {
      on: vi.fn((event: string, listener: (...args: any[]) => void) => {
        listeners.set(event, listener);
      }),
      reload,
    },
  };
  return { listeners, reload, closeApplication, logger, mainWindow, getLanguage: () => 'tr' };
}

describe('renderer recovery', () => {
  it.each([
    [
      'tr',
      'Arayüz yanıt vermiyor',
      'Arayüz kapandı',
      'Arayüz yeniden çöktü',
      'Bekle',
      'Arayüzü Yenile',
      'Uygulamayı Kapat',
    ],
    [
      'en',
      'Interface is not responding',
      'Interface closed',
      'Interface crashed again',
      'Wait',
      'Reload Interface',
      'Close Application',
    ],
  ])(
    'uses %s for wait, crash and repeated-crash recovery without changing actions',
    async (language, waitTitle, crashTitle, repeatedTitle, wait, reload, close) => {
      const harness = createHarness();
      let response = 0;
      const showMessageBox = vi.fn(async () => ({ response }));
      registerRendererRecoveryHandlers({
        ...harness,
        showMessageBox,
        getLanguage: () => language,
        now: () => 1_000,
      });
      harness.listeners.get('unresponsive')?.();
      await vi.waitFor(() => expect(showMessageBox).toHaveBeenCalledOnce());
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(showMessageBox).toHaveBeenLastCalledWith(
        expect.objectContaining({
          title: waitTitle,
          buttons: [wait, reload],
          defaultId: 0,
          cancelId: 0,
        }),
      );
      expect(harness.reload).not.toHaveBeenCalled();
      response = 1;
      harness.listeners.get('unresponsive')?.();
      await vi.waitFor(() => expect(harness.reload).toHaveBeenCalledOnce());
      response = 0;
      harness.listeners.get('render-process-gone')?.({}, { reason: 'crashed' });
      await vi.waitFor(() => expect(harness.reload).toHaveBeenCalledTimes(2));
      expect(showMessageBox).toHaveBeenLastCalledWith(
        expect.objectContaining({
          title: crashTitle,
          buttons: [reload, close],
          defaultId: 0,
          cancelId: 1,
        }),
      );
      harness.listeners.get('render-process-gone')?.({}, { reason: 'crashed' });
      await vi.waitFor(() => expect(harness.closeApplication).toHaveBeenCalledOnce());
      expect(showMessageBox).toHaveBeenLastCalledWith(
        expect.objectContaining({
          title: repeatedTitle,
          buttons: [close],
          defaultId: 0,
          cancelId: 0,
        }),
      );
    },
  );

  it('reads the current language when each dialog opens, including region tags', async () => {
    const harness = createHarness();
    let language = 'tr-TR';
    const showMessageBox = vi.fn(async () => ({ response: 0 }));
    registerRendererRecoveryHandlers({ ...harness, showMessageBox, getLanguage: () => language });
    harness.listeners.get('unresponsive')?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(showMessageBox).toHaveBeenLastCalledWith(
      expect.objectContaining({ buttons: ['Bekle', 'Arayüzü Yenile'] }),
    );
    language = 'en-US';
    harness.listeners.get('render-process-gone')?.({}, { reason: 'crashed' });
    await vi.waitFor(() => expect(harness.reload).toHaveBeenCalledOnce());
    expect(showMessageBox).toHaveBeenLastCalledWith(
      expect.objectContaining({ buttons: ['Reload Interface', 'Close Application'] }),
    );
  });

  it('opens one unresponsive dialog and defaults to waiting', async () => {
    const harness = createHarness();
    let resolveDialog!: (value: { response: number }) => void;
    const showMessageBox = vi.fn(
      () => new Promise<{ response: number }>((resolve) => (resolveDialog = resolve)),
    );
    registerRendererRecoveryHandlers({ ...harness, showMessageBox, now: () => 0 });

    harness.listeners.get('unresponsive')?.();
    harness.listeners.get('unresponsive')?.();

    expect(showMessageBox).toHaveBeenCalledOnce();
    expect(showMessageBox).toHaveBeenCalledWith(
      expect.objectContaining({
        buttons: ['Bekle', 'Arayüzü Yenile'],
        defaultId: 0,
        cancelId: 0,
      }),
    );

    resolveDialog({ response: 0 });
    await Promise.resolve();
    expect(harness.reload).not.toHaveBeenCalled();
  });

  it('reloads an unresponsive renderer only when the user chooses reload', async () => {
    const harness = createHarness();
    const showMessageBox = vi.fn().mockResolvedValue({ response: 1 });
    registerRendererRecoveryHandlers({ ...harness, showMessageBox, now: () => 0 });

    harness.listeners.get('unresponsive')?.();
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.reload).toHaveBeenCalledOnce();
  });

  it('defaults to reload after a renderer crash and closes on user request', async () => {
    const reloadHarness = createHarness();
    registerRendererRecoveryHandlers({
      ...reloadHarness,
      showMessageBox: vi.fn().mockResolvedValue({ response: 0 }),
      now: () => 1_000,
    });

    reloadHarness.listeners.get('render-process-gone')?.({}, { reason: 'crashed' });
    await Promise.resolve();
    await Promise.resolve();
    expect(reloadHarness.reload).toHaveBeenCalledOnce();

    const closeHarness = createHarness();
    registerRendererRecoveryHandlers({
      ...closeHarness,
      showMessageBox: vi.fn().mockResolvedValue({ response: 1 }),
      now: () => 1_000,
    });
    closeHarness.listeners.get('render-process-gone')?.({}, { reason: 'crashed' });
    await Promise.resolve();
    await Promise.resolve();
    expect(closeHarness.closeApplication).toHaveBeenCalledOnce();
  });

  it('blocks a reload loop after a second crash within sixty seconds', async () => {
    const harness = createHarness();
    let currentTime = 1_000;
    const showMessageBox = vi.fn().mockResolvedValue({ response: 0 });
    registerRendererRecoveryHandlers({
      ...harness,
      showMessageBox,
      now: () => currentTime,
    });

    harness.listeners.get('render-process-gone')?.({}, { reason: 'crashed' });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    currentTime += 59_999;
    harness.listeners.get('render-process-gone')?.({}, { reason: 'crashed' });
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.reload).toHaveBeenCalledOnce();
    expect(showMessageBox).toHaveBeenLastCalledWith(
      expect.objectContaining({
        buttons: ['Uygulamayı Kapat'],
        defaultId: 0,
        cancelId: 0,
      }),
    );
    expect(harness.closeApplication).toHaveBeenCalledOnce();
  });
});
