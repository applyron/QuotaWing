import fs from 'fs';
import path from 'path';
import winston from 'winston';
import { getManagerStorageDir } from '../config/managerBrand';
import { safeStringifyPacket, sanitizeObject } from './sensitiveDataMasking';
import { redactSecretsFromText } from './secretRedaction';

type LogLevel = 'info' | 'warn' | 'error' | 'debug';

const LOG_WINDOW_MS = 30_000;
const MAX_LOG_ENTRIES = 200;
const LOG_MAX_FILES = 7;
const LOG_MAX_SIZE_BYTES = 10 * 1024 * 1024;

interface LogEntry {
  timestamp: number;
  level: LogLevel;
  message: string;
  formatted: string;
}

function sanitizeLogText(value: string): string {
  const sanitized = sanitizeObject(value);
  const baseText =
    typeof sanitized === 'string' ? sanitized : safeStringifyPacket(sanitized ?? '[REDACTED]');

  return redactSecretsFromText(baseText);
}

function stringifyLogArg(value: unknown): string {
  if (value instanceof Error) {
    return safeStringifyPacket({
      name: value.name,
      message: /^[A-Z][A-Z0-9_]{1,100}$/.test(value.message) ? value.message : '[REDACTED]',
    });
  }

  if (typeof value === 'string') {
    return sanitizeLogText(value);
  }

  if (typeof value === 'object') {
    return safeStringifyPacket(value);
  }

  return String(value);
}

function writeFallbackDiagnostic(prefix: string, error: unknown): void {
  const detail = error instanceof Error ? error.message : String(error);
  try {
    fs.writeSync(2, `${prefix}: ${sanitizeLogText(detail)}\n`);
  } catch {
    // Kapanmış stdout/stderr hattı uygulama yaşam döngüsünü düşürmemelidir.
  }
}

class Logger {
  private winstonLogger: winston.Logger;
  private recentLogs: LogEntry[] = [];
  private closed = false;

  constructor() {
    const agentDir = getManagerStorageDir();

    if (!fs.existsSync(agentDir)) {
      try {
        fs.mkdirSync(agentDir, { recursive: true });
      } catch (e) {
        console.error('Failed to create agent directory for logs', e);
      }
    }

    const fileFormat = winston.format.combine(
      winston.format.timestamp(),
      winston.format.printf(({ timestamp, level, message }) => {
        return `[${timestamp}] [${level.toUpperCase()}] ${message}`;
      }),
    );

    const consoleFormat = winston.format.combine(
      winston.format.colorize({ all: true }),
      winston.format.printf(({ level, message }) => {
        return `[${level.toUpperCase()}] ${message}`;
      }),
    );

    const fileTransport = new winston.transports.File({
      filename: path.join(agentDir, `app-${new Date().toISOString().slice(0, 10)}.log`),
      maxsize: LOG_MAX_SIZE_BYTES,
      maxFiles: LOG_MAX_FILES,
      tailable: true,
      level: 'debug',
      format: fileFormat,
    });

    const consoleTransport = new winston.transports.Console({
      level: 'debug',
      format: consoleFormat,
    });

    this.winstonLogger = winston.createLogger({
      level: 'debug',
      transports: [consoleTransport, fileTransport],
      exitOnError: false,
    });
    consoleTransport.on('error', (error) => {
      if ((error as NodeJS.ErrnoException).code === 'EPIPE') consoleTransport.silent = true;
    });
    this.winstonLogger.on('error', (error) => {
      if ((error as NodeJS.ErrnoException).code === 'EPIPE') {
        consoleTransport.silent = true;
        return;
      }
      writeFallbackDiagnostic('Logger transport error', error);
    });
  }

  private pruneLogs(now: number) {
    const cutoffIndex = this.recentLogs.findIndex(
      (entry) => now - entry.timestamp <= LOG_WINDOW_MS,
    );

    if (cutoffIndex === -1) {
      this.recentLogs.length = 0;
    } else if (cutoffIndex > 0) {
      this.recentLogs.splice(0, cutoffIndex);
    }

    if (this.recentLogs.length > MAX_LOG_ENTRIES) {
      this.recentLogs.splice(0, this.recentLogs.length - MAX_LOG_ENTRIES);
    }
  }

  private formatArgs(args: unknown[]): string {
    return args.map((arg) => stringifyLogArg(arg)).join(' ');
  }

  log(level: LogLevel, message: string, ...args: unknown[]) {
    if (this.closed) {
      return;
    }
    const formattedArgs = this.formatArgs(args);
    const mergedMessage = formattedArgs
      ? `${sanitizeLogText(message)} ${formattedArgs}`
      : sanitizeLogText(message);
    const now = Date.now();
    const formattedMessage = `[${new Date(now).toISOString()}] [${level.toUpperCase()}] ${mergedMessage}`;

    this.recentLogs.push({
      timestamp: now,
      level,
      message: mergedMessage,
      formatted: formattedMessage,
    });
    this.pruneLogs(now);

    this.winstonLogger.log({
      level,
      message: mergedMessage,
    });
  }

  info(message: string, ...args: unknown[]) {
    this.log('info', message, ...args);
  }

  warn(message: string, ...args: unknown[]) {
    this.log('warn', message, ...args);
  }

  error(message: string, ...args: unknown[]) {
    this.log('error', message, ...args);
  }

  debug(message: string, ...args: unknown[]) {
    this.log('debug', message, ...args);
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    await new Promise<void>((resolve) => {
      this.winstonLogger.once('finish', resolve);
      this.winstonLogger.end();
    });
  }
}

export const logger = new Logger();
