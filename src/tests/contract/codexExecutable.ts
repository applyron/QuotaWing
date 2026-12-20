import fs from 'node:fs';
import { getCodexCliExecutablePath } from '../../utils/paths';

export function resolveCodexExecutable() {
  const cli = process.env.CODEX_CLI_PATH?.trim() || getCodexCliExecutablePath();
  if (!cli) throw new Error('Codex CLI bulunamadı. CODEX_CLI_PATH ayarlayın.');
  return fs.realpathSync(cli);
}
