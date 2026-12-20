function deleteSearchParamsByPrefix(searchParams: URLSearchParams, prefix: string): void {
  const keys = Array.from(new Set(searchParams.keys()));
  for (const key of keys) {
    if (key === prefix || key.startsWith(`${prefix}[`)) {
      searchParams.delete(key);
    }
  }
}

export function ensureFreshCodexLoginUrl(
  rawUrl: string,
  options?: { loginHintEmail?: string | null },
): string {
  try {
    const url = new URL(rawUrl);
    deleteSearchParamsByPrefix(url.searchParams, 'prompt');
    deleteSearchParamsByPrefix(url.searchParams, 'max_age');
    url.searchParams.delete('login_hint');

    const loginHintEmail = options?.loginHintEmail?.trim();
    if (loginHintEmail) {
      url.searchParams.set('login_hint', loginHintEmail);
    }

    url.searchParams.set('quotawing_login_nonce', `${Date.now()}`);

    return url.toString();
  } catch {
    return rawUrl;
  }
}
