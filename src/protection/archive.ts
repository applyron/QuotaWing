import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';
import fs from 'node:fs/promises';
import { z } from 'zod';
import {
  CodexAccountPrioritySchema,
  CodexAuthFileSchema,
  CodexWorkspaceSummarySchema,
} from '../codex/schemas';
import { getCodexIdentityKey } from '../codex/codexIdentity';
import { hasUsableCodexAuth } from '../codex/codexAuthFreshness';
import { backupPassword } from '../types/protection';

const field = z.string().max(2048);
const record = z
  .strictObject({
    email: field.nullable(),
    label: field.nullable(),
    accountId: field.min(1),
    authMode: field.nullable(),
    priority: CodexAccountPrioritySchema,
    workspace: CodexWorkspaceSummarySchema.nullable(),
    auth: CodexAuthFileSchema,
  })
  .refine(
    (row) =>
      hasUsableCodexAuth(row.auth) &&
      (!row.auth.tokens || row.auth.tokens.account_id === row.accountId) &&
      (!row.workspace || !!row.workspace.id.trim()),
  );
const archiveSchema = z
  .strictObject({
    created: z.int().positive().max(8640000000000000),
    records: z.array(record).min(1).max(512),
  })
  .refine((a) => new Set(a.records.map(getCodexIdentityKey)).size === a.records.length);
export type Archive = z.infer<typeof archiveSchema>;

// The version fixes all sizes and KDF costs. Never accept work factors from a file.
const magic = Buffer.from('CAX1');
const limit = 16 * 1024 * 1024;
function derive(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(
      backupPassword.parse(password),
      salt,
      32,
      { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 },
      (err, key) => (err ? reject(err) : resolve(key)),
    ),
  );
}
async function sealArchive(input: Archive, password: string) {
  const data = archiveSchema.parse(input);
  const salt = randomBytes(16),
    iv = randomBytes(12);
  const header = Buffer.concat([magic, salt, iv]);
  const key = await derive(password, salt);
  try {
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(header);
    const result = Buffer.concat([
      header,
      cipher.update(JSON.stringify(data), 'utf8'),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    if (result.length > limit) throw Error('size');
    return result;
  } finally {
    key.fill(0);
  }
}
async function openArchive(bytes: Buffer, password: string) {
  if (bytes.length <= 48 || bytes.length > limit || !bytes.subarray(0, 4).equals(magic))
    throw Error('format');
  const key = await derive(password, bytes.subarray(4, 20));
  try {
    const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(20, 32));
    cipher.setAAD(bytes.subarray(0, 32));
    cipher.setAuthTag(bytes.subarray(-16));
    const plain = Buffer.concat([cipher.update(bytes.subarray(32, -16)), cipher.final()]);
    try {
      return archiveSchema.parse(JSON.parse(plain.toString('utf8')));
    } finally {
      plain.fill(0);
    }
  } finally {
    key.fill(0);
  }
}
export async function readArchive(file: string, password: string) {
  const info = await fs.lstat(file);
  if (!info.isFile() || info.size > limit) throw Error('format');
  const handle = await fs.open(file, 'r');
  try {
    const bytes = Buffer.alloc(info.size);
    if (
      (await handle.read(bytes)).bytesRead !== info.size ||
      (await handle.stat()).size !== info.size
    )
      throw Error('size');
    return await openArchive(bytes, password);
  } finally {
    await handle.close();
  }
}

export async function writeArchive(file: string, archive: Archive, password: string) {
  if (!file.toLowerCase().endsWith('.cax')) throw Error('format');
  const bytes = await sealArchive(archive, password);
  const handle = await fs.open(file, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    const copy = await readArchive(file, password);
    if (JSON.stringify(copy) !== JSON.stringify(archiveSchema.parse(archive)))
      throw Error('verify');
  } catch (error) {
    await fs.unlink(file).catch(() => {});
    throw error;
  }
}
