import fs from 'fs';
import path from 'path';
import { createHash, randomUUID } from 'crypto';
import { getManagerStorageDir } from '../config/managerBrand';
import { logger } from '../utils/logger';
import { writePrivateFileAtomically } from '../utils/privateAtomicFile';

type CodexLoginPartitionSource = 'login' | 'repair' | 'recovered';
export type CodexLoginPartitionHealth =
  'healthy' | 'stale' | 'mismatched' | 'transient' | 'corrupted';

interface CodexLoginPartitionRecord {
  partition: string;
  identityKey: string;
  source: CodexLoginPartitionSource;
  createdAt: number;
  updatedAt: number;
  lastUsedAt: number | null;
  lastFlushAt: number | null;
  lastRecoveryAt: number | null;
  health: CodexLoginPartitionHealth;
}

interface CodexLoginPartitionStorePayload {
  version: 1;
  identities: Record<string, CodexLoginPartitionRecord>;
}

const STORE_VERSION = 1;
const PARTITION_PREFIX = 'persist:quotawing-';
const PARTITION_SEED_PREFIX_MAX_LENGTH = 48;
const PARTITION_HASH_LENGTH = 16;
const PARTITION_NAME_PATTERN = /^persist:quotawing-[a-zA-Z0-9_-]+$/;
const VALID_PARTITION_SOURCES = new Set<CodexLoginPartitionSource>([
  'login',
  'repair',
  'recovered',
]);
const VALID_PARTITION_HEALTH = new Set<CodexLoginPartitionHealth>([
  'healthy',
  'stale',
  'mismatched',
  'transient',
  'corrupted',
]);
const UNRECOVERABLE_PARTITION_HEALTH = new Set<CodexLoginPartitionHealth>([
  'mismatched',
  'transient',
  'corrupted',
]);

export function getCodexLoginPartitionStorePath(): string {
  return path.join(getManagerStorageDir(), 'codex_login_partitions.json');
}

function createEmptyStore(): CodexLoginPartitionStorePayload {
  return {
    version: STORE_VERSION,
    identities: {},
  };
}

function isValidCodexLoginPartitionName(partition: string): boolean {
  return PARTITION_NAME_PATTERN.test(partition);
}

function isValidTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isValidNullableTimestamp(value: unknown): value is number | null {
  return value === null || isValidTimestamp(value);
}

function normalizeTimestamp(value: unknown, fallback: number): number {
  return isValidTimestamp(value) ? value : fallback;
}

function normalizeNullableTimestamp(value: unknown): number | null {
  return isValidNullableTimestamp(value) ? value : null;
}

function normalizePartitionSource(value: unknown): CodexLoginPartitionSource {
  return typeof value === 'string' &&
    VALID_PARTITION_SOURCES.has(value as CodexLoginPartitionSource)
    ? (value as CodexLoginPartitionSource)
    : 'login';
}

function normalizePartitionHealth(value: unknown): CodexLoginPartitionHealth {
  return typeof value === 'string' && VALID_PARTITION_HEALTH.has(value as CodexLoginPartitionHealth)
    ? (value as CodexLoginPartitionHealth)
    : 'healthy';
}

function normalizePartitionRecord(
  identityKey: string,
  value: unknown,
): CodexLoginPartitionRecord | null {
  const normalizedIdentityKey = identityKey.trim();
  if (!normalizedIdentityKey || !value || typeof value !== 'object') {
    return null;
  }

  const record = value as Partial<CodexLoginPartitionRecord>;
  if (typeof record.partition !== 'string' || !isValidCodexLoginPartitionName(record.partition)) {
    return null;
  }

  const updatedAt = normalizeTimestamp(record.updatedAt, Date.now());
  const createdAt = normalizeTimestamp(record.createdAt, updatedAt);
  return {
    partition: record.partition,
    identityKey: normalizedIdentityKey,
    source: normalizePartitionSource(record.source),
    createdAt,
    updatedAt,
    lastUsedAt: normalizeNullableTimestamp(record.lastUsedAt),
    lastFlushAt: normalizeNullableTimestamp(record.lastFlushAt),
    lastRecoveryAt: normalizeNullableTimestamp(record.lastRecoveryAt),
    health: normalizePartitionHealth(record.health),
  };
}

function isRecoverablePartitionRecord(record: CodexLoginPartitionRecord | null): boolean {
  return Boolean(record && !UNRECOVERABLE_PARTITION_HEALTH.has(record.health));
}

function readStore(): CodexLoginPartitionStorePayload {
  const filePath = getCodexLoginPartitionStorePath();
  if (!fs.existsSync(filePath)) {
    return createEmptyStore();
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<{
      version: unknown;
      identities: unknown;
    }>;
    if (
      parsed.version !== STORE_VERSION ||
      !parsed.identities ||
      typeof parsed.identities !== 'object'
    ) {
      return createEmptyStore();
    }

    const identities: Record<string, CodexLoginPartitionRecord> = {};
    for (const [identityKey, value] of Object.entries(parsed.identities)) {
      const record = normalizePartitionRecord(identityKey, value);
      if (record) {
        identities[record.identityKey] = record;
      }
    }

    return {
      version: STORE_VERSION,
      identities,
    };
  } catch (error) {
    logger.warn(
      'Failed to read Codex login partition mapping; starting with an empty mapping',
      error,
    );
    return createEmptyStore();
  }
}

function writeStore(payload: CodexLoginPartitionStorePayload): void {
  const filePath = getCodexLoginPartitionStorePath();
  writePrivateFileAtomically(filePath, `${JSON.stringify(payload, null, 2)}\n`);
}

function sanitizePartitionSeed(seed: string): string {
  const sanitized = seed
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, PARTITION_SEED_PREFIX_MAX_LENGTH);
  return sanitized.length > 0 ? sanitized : 'partition';
}

export function createCodexLoginPartitionName(seed: string = randomUUID()): string {
  const hash = createHash('sha256').update(seed).digest('hex').slice(0, PARTITION_HASH_LENGTH);
  return `${PARTITION_PREFIX}${sanitizePartitionSeed(seed)}-${hash}`;
}

export function getCodexLoginPartition(identityKey: string): string | null {
  const record = getCodexLoginPartitionRecord(identityKey);
  if (!isRecoverablePartitionRecord(record)) {
    return null;
  }

  return record?.partition ?? null;
}

export function getCodexLoginPartitionRecord(
  identityKey: string,
): CodexLoginPartitionRecord | null {
  const normalizedIdentityKey = identityKey.trim();
  if (!normalizedIdentityKey) {
    return null;
  }

  return readStore().identities[normalizedIdentityKey] ?? null;
}

export function hasRecoverableCodexLoginPartition(identityKey: string): boolean {
  return isRecoverablePartitionRecord(getCodexLoginPartitionRecord(identityKey));
}

export function setCodexLoginPartition(input: {
  identityKey: string;
  partition: string;
  source?: CodexLoginPartitionSource;
  health?: CodexLoginPartitionHealth;
  lastUsedAt?: number | null;
  lastFlushAt?: number | null;
  lastRecoveryAt?: number | null;
  now?: number;
}): string | null {
  const identityKey = input.identityKey.trim();
  if (!identityKey || !isValidCodexLoginPartitionName(input.partition)) {
    throw new Error('CODEX_LOGIN_PARTITION_INVALID');
  }

  const store = readStore();
  const previousRecord = store.identities[identityKey] ?? null;
  const previousPartition = previousRecord?.partition ?? null;
  const now = input.now ?? Date.now();
  store.identities[identityKey] = {
    partition: input.partition,
    identityKey,
    source: input.source ?? previousRecord?.source ?? 'login',
    createdAt: previousRecord?.createdAt ?? now,
    updatedAt: now,
    lastUsedAt: input.lastUsedAt ?? now,
    lastFlushAt: input.lastFlushAt ?? previousRecord?.lastFlushAt ?? null,
    lastRecoveryAt: input.lastRecoveryAt ?? previousRecord?.lastRecoveryAt ?? null,
    health: input.health ?? previousRecord?.health ?? 'healthy',
  };
  writeStore(store);
  return previousPartition && previousPartition !== input.partition ? previousPartition : null;
}

export function markCodexLoginPartitionHealth(input: {
  identityKey: string;
  health: CodexLoginPartitionHealth;
  source?: CodexLoginPartitionSource;
  partition?: string | null;
  lastUsedAt?: number | null;
  lastFlushAt?: number | null;
  lastRecoveryAt?: number | null;
  now?: number;
}): CodexLoginPartitionRecord | null {
  const identityKey = input.identityKey.trim();
  if (!identityKey || !VALID_PARTITION_HEALTH.has(input.health)) {
    return null;
  }

  const store = readStore();
  const previousRecord = store.identities[identityKey] ?? null;
  const partition = input.partition ?? previousRecord?.partition ?? null;
  if (!partition || !isValidCodexLoginPartitionName(partition)) {
    return null;
  }

  const now = input.now ?? Date.now();
  const nextRecord: CodexLoginPartitionRecord = {
    partition,
    identityKey,
    source: input.source ?? previousRecord?.source ?? 'login',
    createdAt: previousRecord?.createdAt ?? now,
    updatedAt: now,
    lastUsedAt: input.lastUsedAt ?? previousRecord?.lastUsedAt ?? null,
    lastFlushAt: input.lastFlushAt ?? previousRecord?.lastFlushAt ?? null,
    lastRecoveryAt: input.lastRecoveryAt ?? previousRecord?.lastRecoveryAt ?? null,
    health: input.health,
  };
  store.identities[identityKey] = nextRecord;
  writeStore(store);
  return nextRecord;
}

export function markCodexLoginPartitionRecovered(input: {
  identityKey: string;
  partition?: string | null;
  now?: number;
}): CodexLoginPartitionRecord | null {
  const now = input.now ?? Date.now();
  return markCodexLoginPartitionHealth({
    identityKey: input.identityKey,
    partition: input.partition,
    source: 'recovered',
    health: 'healthy',
    lastUsedAt: now,
    lastRecoveryAt: now,
    now,
  });
}

export function removeCodexLoginPartition(identityKey: string): string | null {
  const store = readStore();
  const previousPartition = store.identities[identityKey]?.partition ?? null;
  if (!previousPartition) {
    return null;
  }

  delete store.identities[identityKey];
  writeStore(store);
  return previousPartition;
}
