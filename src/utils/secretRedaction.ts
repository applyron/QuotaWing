const BEARER_TOKEN_PATTERN = /(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi;
const INLINE_SECRET_PATTERN =
  /(\b(?:api[_-]?key|token|client[_-]?secret|refresh[_-]?token|access[_-]?token|id[_-]?token|authorization|password|passphrase|secret|cookie|session[_-]?id|account[_-]?id|workspace[_-]?id|thread[_-]?id|chat[_-]?id|email|project|title)\b["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi;

export function redactSecretsFromText(value: string): string {
  return value
    .replace(BEARER_TOKEN_PATTERN, '$1 [REDACTED]')
    .replace(INLINE_SECRET_PATTERN, '$1[REDACTED]')
    .replace(/(?:https?|file):\/\/[^\s"'<>]+/gi, '[REDACTED]')
    .replace(
      /(?:[A-Z]:[\\/]|\/(?:home|Users|tmp|run|var|mnt|media|root)\/)[^"'\r\n]*/gi,
      '[REDACTED]',
    )
    .replace(/[^\s<>"'@]{1,128}@[^\s<>"'@]+/gu, '[REDACTED]')
    .replace(
      /\b(?:\d{5,14}:[\w-]{20,}|sk-[\w-]{10,}|eyJ[\w-]+\.[\w-]+\.[\w-]+|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})\b/gi,
      '[REDACTED]',
    );
}
