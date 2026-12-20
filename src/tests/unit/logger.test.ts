import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';

const { testLogDir } = vi.hoisted(() => ({
  testLogDir: `${process.env.QUOTAWING_TEST_HOME}/logs`,
}));

vi.mock('../../config/managerBrand', () => ({
  getManagerStorageDir: () => testLogDir,
}));

describe('Logger Utilities', () => {
  let logger: {
    info: (message: string, ...args: unknown[]) => void;
    error: (message: string, ...args: unknown[]) => void;
  };

  const getLatestLogFile = () => {
    const files = fs
      .readdirSync(testLogDir)
      .filter((file) => /^app-\d{4}-\d{2}-\d{2}(\.\d+)?\.log$/.test(file))
      .sort();

    if (files.length === 0) {
      return null;
    }

    return path.join(testLogDir, files[files.length - 1]);
  };

  const waitForLogContains = async (text: string) => {
    for (let i = 0; i < 100; i++) {
      const filePath = getLatestLogFile();
      if (filePath && fs.existsSync(filePath)) {
        const content = fs.readFileSync(filePath, 'utf-8');
        if (content.includes(text)) {
          return filePath;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    return null;
  };

  beforeAll(async () => {
    if (fs.existsSync(testLogDir)) {
      fs.rmSync(testLogDir, { recursive: true, force: true });
    }
    fs.mkdirSync(testLogDir, { recursive: true });
    const loggerModule = await import('../../utils/logger');
    logger = loggerModule.logger;
  });

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    (logger as unknown as { recentLogs: Array<{ timestamp: number }> }).recentLogs = [];
  });

  afterAll(() => {
    try {
      if (fs.existsSync(testLogDir)) {
        fs.rmSync(testLogDir, { recursive: true, force: true });
      }
    } catch (err) {
      console.error('afterAll: cleanup testLogDir failed', err);
    }
  });

  it('should create rotated log file', async () => {
    const message = 'Test message';
    logger.info(message);
    const filePath = await waitForLogContains(message);
    expect(filePath).not.toBeNull();
    expect(fs.existsSync(filePath as string)).toBe(true);
  });

  it('should write formatted message to file', async () => {
    const message = 'Test info message';
    logger.info(message);
    const filePath = await waitForLogContains(message);
    expect(filePath).not.toBeNull();
    const content = fs.readFileSync(filePath as string, 'utf-8');
    expect(content).toContain('[INFO]');
    expect(content).toContain(message);
  });

  it('should log error messages', async () => {
    const message = 'Test error message';
    logger.error(message);
    const filePath = await waitForLogContains(message);
    expect(filePath).not.toBeNull();
    const content = fs.readFileSync(filePath as string, 'utf-8');
    expect(content).toContain('[ERROR]');
    expect(content).toContain(message);
  });

  it('redacts sensitive values from string and object log payloads', async () => {
    logger.info('token=super-secret', {
      api_key: 'sk-raw-secret',
      nested: { client_secret: 'client-secret-value' },
    });

    const filePath = await waitForLogContains('[REDACTED]');
    expect(filePath).not.toBeNull();

    const content = fs.readFileSync(filePath as string, 'utf-8');
    expect(content).toContain('token=[REDACTED]');
    expect(content).toContain('"api_key":"[REDACTED]"');
    expect(content).toContain('"client_secret":"[REDACTED]"');
    expect(content).not.toContain('super-secret');
    expect(content).not.toContain('sk-raw-secret');
    expect(content).not.toContain('client-secret-value');
  });

  it('prunes expired log entries in a single batch', () => {
    const loggerWithInternals = logger as unknown as {
      recentLogs: Array<{ timestamp: number; level: string; message: string; formatted: string }>;
      pruneLogs: (now: number) => void;
    };

    loggerWithInternals.recentLogs = [
      {
        timestamp: 0,
        level: 'info',
        message: 'old-1',
        formatted: 'old-1',
      },
      {
        timestamp: 1000,
        level: 'info',
        message: 'old-2',
        formatted: 'old-2',
      },
      {
        timestamp: 29_500,
        level: 'info',
        message: 'fresh',
        formatted: 'fresh',
      },
    ];

    loggerWithInternals.pruneLogs(31_500);

    expect(loggerWithInternals.recentLogs).toHaveLength(1);
    expect(loggerWithInternals.recentLogs[0]?.message).toBe('fresh');
  });

  it('keeps only the newest 200 in-memory log entries', () => {
    const loggerWithInternals = logger as unknown as {
      recentLogs: Array<{ timestamp: number; level: string; message: string; formatted: string }>;
      pruneLogs: (now: number) => void;
    };

    loggerWithInternals.recentLogs = Array.from({ length: 205 }, (_, index) => ({
      timestamp: index,
      level: 'info',
      message: `entry-${index}`,
      formatted: `entry-${index}`,
    }));

    loggerWithInternals.pruneLogs(205);

    expect(loggerWithInternals.recentLogs).toHaveLength(200);
    expect(loggerWithInternals.recentLogs[0]?.message).toBe('entry-5');
    expect(loggerWithInternals.recentLogs.at(-1)?.message).toBe('entry-204');
  });

  it('silences a broken console pipe without recursively writing to console', () => {
    const loggerWithInternals = logger as unknown as {
      winstonLogger: {
        transports: Array<{
          silent?: boolean;
          constructor: { name: string };
          emit(event: string, error: Error & { code?: string }): boolean;
        }>;
      };
    };
    const consoleTransport = loggerWithInternals.winstonLogger.transports.find(
      (transport) => transport.constructor.name === 'Console',
    );
    expect(consoleTransport).toBeDefined();
    try {
      consoleTransport!.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
      expect(consoleTransport!.silent).toBe(true);
      expect(console.error).not.toHaveBeenCalled();
    } finally {
      consoleTransport!.silent = false;
    }
  });
});
