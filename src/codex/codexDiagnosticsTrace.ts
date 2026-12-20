import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { getManagerStorageDir } from '../config/managerBrand';
import { safeStringifyPacket, sanitizeObject } from '../utils/sensitiveDataMasking';
import { redactSecretsFromText } from '../utils/secretRedaction';

const TRACE_FILE_PREFIX = 'codex-app-server-trace';
const MAX_TEXT_LENGTH = 4000;

export interface CodexDiagnosticsTraceEvent {
  source: 'codex-app-server' | 'codex-auth-file' | 'codex-external-process';
  event: string;
  [key: string]: unknown;
}

function getTraceDateSegment(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function getCodexDiagnosticsTraceLogPath(date = new Date()): string {
  return path.join(getManagerStorageDir(), `${TRACE_FILE_PREFIX}-${getTraceDateSegment(date)}.log`);
}

export function hashCodexTraceValue(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }

  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

function redactTraceText(value: string): string {
  return redactSecretsFromText(value).slice(0, MAX_TEXT_LENGTH);
}

function redactTraceValue(value: unknown): unknown {
  if (typeof value === 'string') {
    return redactTraceText(value);
  }

  if (Array.isArray(value)) {
    return value.map(redactTraceValue);
  }

  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, redactTraceValue(entry)]),
    );
  }

  return value;
}

export function traceCodexDiagnosticEvent(event: CodexDiagnosticsTraceEvent): void {
  try {
    const filePath = getCodexDiagnosticsTraceLogPath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const payload = sanitizeObject(
      redactTraceValue({
        timestamp: new Date().toISOString(),
        ...event,
      }),
    );
    fs.appendFileSync(filePath, `${safeStringifyPacket(payload)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
  } catch {
    // Trace logging must never affect auth or app-server behavior.
  }
}
