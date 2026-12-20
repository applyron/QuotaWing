interface CodexLoginLoopbackRedirect {
  protocol: string;
  host: string;
  pathname: string;
}

export interface CodexLoginBrowserNavigationPolicy {
  loopbackRedirect: CodexLoginLoopbackRedirect | null;
}

const CODEX_APP_SERVER_SUCCESS_PATH = '/success';
const OPENAI_LOGIN_HOSTS = new Set([
  'chatgpt.com',
  'chat.openai.com',
  'auth.openai.com',
  'openai.com',
  'platform.openai.com',
]);

function isOpenAiLoginHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return (
    OPENAI_LOGIN_HOSTS.has(normalized) ||
    normalized.endsWith('.openai.com') ||
    normalized.endsWith('.chatgpt.com')
  );
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

function isLoopbackUrl(url: URL): boolean {
  return (url.protocol === 'http:' || url.protocol === 'https:') && isLoopbackHost(url.hostname);
}

function getLoopbackRedirectFromAuthUrl(authUrl: URL): CodexLoginLoopbackRedirect | null {
  const redirectUri = authUrl.searchParams.get('redirect_uri');
  if (!redirectUri) {
    return null;
  }

  try {
    const redirectUrl = new URL(redirectUri);
    if (!isLoopbackUrl(redirectUrl)) {
      return null;
    }

    return {
      protocol: redirectUrl.protocol,
      host: redirectUrl.host.toLowerCase(),
      pathname: redirectUrl.pathname,
    };
  } catch {
    return null;
  }
}

export function createCodexLoginBrowserNavigationPolicy(
  rawAuthUrl: string,
): CodexLoginBrowserNavigationPolicy {
  try {
    const authUrl = new URL(rawAuthUrl);
    return {
      loopbackRedirect:
        authUrl.protocol === 'https:' && isOpenAiLoginHost(authUrl.hostname)
          ? getLoopbackRedirectFromAuthUrl(authUrl)
          : null,
    };
  } catch {
    return {
      loopbackRedirect: null,
    };
  }
}

function isAllowedLoopbackNavigation(
  targetUrl: URL,
  policy?: CodexLoginBrowserNavigationPolicy,
): boolean {
  const redirect = policy?.loopbackRedirect;
  if (!redirect || !isLoopbackUrl(targetUrl)) {
    return false;
  }

  const matchesRedirectOrigin =
    targetUrl.protocol === redirect.protocol && targetUrl.host.toLowerCase() === redirect.host;
  if (!matchesRedirectOrigin) {
    return false;
  }

  return (
    targetUrl.pathname === redirect.pathname || targetUrl.pathname === CODEX_APP_SERVER_SUCCESS_PATH
  );
}

export function isAllowedCodexLoginBrowserNavigation(
  rawUrl: string,
  policy?: CodexLoginBrowserNavigationPolicy,
): boolean {
  if (rawUrl === 'about:blank') {
    return true;
  }

  try {
    const targetUrl = new URL(rawUrl);
    if (targetUrl.protocol === 'https:' && isOpenAiLoginHost(targetUrl.hostname)) {
      return true;
    }

    return isAllowedLoopbackNavigation(targetUrl, policy);
  } catch {
    return false;
  }
}
