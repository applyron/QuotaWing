import { ipc } from '@/ipc/manager';
import { LOCAL_STORAGE_KEYS } from '@/constants';

// ThemeProvider owns the resolved palette, including system color-scheme changes.
export async function syncWithLocalTheme() {
  const stored = localStorage.getItem(LOCAL_STORAGE_KEYS.THEME);
  await ipc.client.theme.setThemeMode(stored === 'dark' || stored === 'light' ? stored : 'system');
}
