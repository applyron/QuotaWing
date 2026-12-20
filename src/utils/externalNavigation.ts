import { shell } from 'electron';

export const EXTERNAL_NAVIGATION_INTENTS = ['codex_login'] as const;

export type ExternalNavigationIntent = (typeof EXTERNAL_NAVIGATION_INTENTS)[number];

const CODEX_LOGIN_ALLOWED_HOSTS = new Set([
  'chatgpt.com',
  'chat.openai.com',
  'auth.openai.com',
  'openai.com',
  'platform.openai.com',
]);

function parseUrl(rawUrl: string): URL {
  try {
    return new URL(rawUrl);
  } catch {
    throw new Error('Invalid external URL.');
  }
}

export function normalizeExternalNavigationUrl(
  intent: ExternalNavigationIntent,
  rawUrl: string,
): string {
  const targetUrl = parseUrl(rawUrl);
  const hostname = targetUrl.hostname.toLowerCase();

  switch (intent) {
    case 'codex_login':
      if (targetUrl.protocol !== 'https:') {
        throw new Error('Codex login links must use HTTPS.');
      }
      if (!CODEX_LOGIN_ALLOWED_HOSTS.has(hostname)) {
        throw new Error('Codex login host is not allowed.');
      }
      return targetUrl.toString();
    default:
      throw new Error('Unsupported external navigation intent.');
  }
}

export async function openExternalWithPolicy(input: {
  intent: ExternalNavigationIntent;
  url: string;
}): Promise<void> {
  const normalizedUrl = normalizeExternalNavigationUrl(input.intent, input.url);
  await shell.openExternal(normalizedUrl);
}
