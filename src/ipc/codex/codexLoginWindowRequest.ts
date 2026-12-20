import { IPC_CHANNELS } from '../../constants';

interface CodexLoginRequestWindow {
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
  webContents: {
    send(channel: string): void;
  };
}

export function sendOpenCodexLoginRequest(window: CodexLoginRequestWindow): void {
  if (window.isMinimized()) {
    window.restore();
  }
  window.show();
  window.focus();
  window.webContents.send(IPC_CHANNELS.OPEN_CODEX_LOGIN);
}
