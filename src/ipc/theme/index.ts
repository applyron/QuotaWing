import { setThemeMode } from './handlers';
import { os } from '@orpc/server';

export const theme = os.router({
  setThemeMode,
});
