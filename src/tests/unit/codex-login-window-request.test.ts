import { describe, expect, it, vi } from 'vitest';

import { sendOpenCodexLoginRequest } from '../../ipc/codex/codexLoginWindowRequest';

function createWindow(isMinimized: boolean) {
  return {
    isMinimized: vi.fn(() => isMinimized),
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    webContents: {
      send: vi.fn(),
    },
  };
}

describe('Codex login window request', () => {
  it('restores, focuses, and sends the renderer login event for a minimized window', () => {
    const window = createWindow(true);

    sendOpenCodexLoginRequest(window);

    expect(window.restore).toHaveBeenCalledTimes(1);
    expect(window.show).toHaveBeenCalledTimes(1);
    expect(window.focus).toHaveBeenCalledTimes(1);
    expect(window.webContents.send).toHaveBeenCalledWith('open-codex-login');
  });

  it('does not restore a visible window before sending the renderer login event', () => {
    const window = createWindow(false);

    sendOpenCodexLoginRequest(window);

    expect(window.restore).not.toHaveBeenCalled();
    expect(window.show).toHaveBeenCalledTimes(1);
    expect(window.focus).toHaveBeenCalledTimes(1);
    expect(window.webContents.send).toHaveBeenCalledWith('open-codex-login');
  });
});
