/**
 * Keys to mask in logs to avoid exposing sensitive data.
 */
import { redactSecretsFromText } from './secretRedaction';
const SENSITIVE_KEYS = [
  'line',
  'raw',
  'stderr',
  'stdout',
  'loginid',
  'devicecode',
  'verificationurl',
  'url',
  'trace',
  'query',
  'reasontext',
  'description',
  'accountname',
  'workspacename',
  'projecttitle',
  'filename',
  'inputtext',
  'question',
  'answer',
  'summary',
  'headers',
  'passphrase',
  'bottoken',
  'idtoken',
  'usercode',
  'pairingcode',
  'identitykey',
  'encryptedauthjson',
  'email',
  'label',
  'project',
  'projectname',
  'title',
  'task',
  'tasktitle',
  'threadid',
  'turnid',
  'account',
  'accountid',
  'workspace',
  'workspaceid',
  'userid',
  'owner',
  'chatid',
  'username',
  'cwd',
  'command',
  'args',
  'text',
  'prompt',
  'params',
  'result',
  'envcodexhome',
  'request',
  'response',
  'diff',
  'content',
  'answers',
  'input',
  'output',
  'errormessage',
  'stack',
  'password',
  'token',
  'apikey',
  'api_key',
  'secret',
  'authorization',
  'credentials',
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'bearertoken',
  'bearer_token',
  'sessionid',
  'session_id',
  'cookie',
  'private_key',
  'privatekey',
  'client_secret',
  'clientsecret',
  'auth',
  'authcode',
  'auth_code',
  'code',
  'otp',
  'pin',
  'verificationcode',
  'verification_code',
];

const CIRCULAR_PLACEHOLDER = '[Circular]';

function sanitizeWithSeen(obj: unknown, seen: WeakSet<object>): unknown {
  if (obj === null || obj === undefined) {
    return obj;
  }

  if (typeof obj === 'string') {
    try {
      const parsed = JSON.parse(obj);
      if (typeof parsed === 'object' && parsed !== null) {
        return JSON.stringify(sanitizeWithSeen(parsed, seen));
      }
    } catch {
      // Plain text is redacted below.
    }
    return redactSecretsFromText(obj);
  }

  if (Array.isArray(obj)) {
    if (seen.has(obj)) {
      return CIRCULAR_PLACEHOLDER;
    }
    seen.add(obj);
    return obj.map((item) => sanitizeWithSeen(item, seen));
  }

  if (typeof obj === 'object') {
    if (seen.has(obj)) {
      return CIRCULAR_PLACEHOLDER;
    }
    seen.add(obj);
    const sanitized: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj)) {
      const lowerKey = key.toLowerCase();
      if (
        SENSITIVE_KEYS.includes(lowerKey) ||
        SENSITIVE_KEYS.includes(lowerKey.replace(/[_-]/g, '')) ||
        /(?:path|token|secret|password|email|directory)$/i.test(key)
      ) {
        sanitized[key] = '[REDACTED]';
      } else {
        sanitized[key] = sanitizeWithSeen(value, seen);
      }
    }
    return sanitized;
  }

  return obj;
}

/**
 * Recursively sanitizes an object by masking sensitive field values.
 * Handles circular references by replacing them with '[Circular]'.
 */
export function sanitizeObject(obj: unknown): unknown {
  return sanitizeWithSeen(obj, new WeakSet());
}

/**
 * Safely stringifies an object, handling circular references and masking sensitive data.
 */
export function safeStringifyPacket(obj: unknown): string {
  return JSON.stringify(sanitizeObject(obj));
}
