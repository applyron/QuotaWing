import fs from 'fs';
import { createHash } from 'crypto';
import { stableStringify } from '../utils/deterministicJson';
import { writePrivateFileAtomically } from '../utils/privateAtomicFile';
import { readCodexAuthFile } from './codexAuth';
import type { CodexAuthFile } from './types';

const NEXT_SUFFIX = '.quotawing-next';
type CodexGlobalAuthRollbackStatus =
  'restored_previous' | 'removed_target' | 'skipped_external_change' | 'failed';

interface CodexGlobalAuthCommitPaths {
  nextPath: string;
}

export interface CodexGlobalAuthCommitResult {
  authFilePath: string;
  previousAuthFile: CodexAuthFile | null;
  committedAuthFile: CodexAuthFile;
  committedAuthMtimeMs: number | null;
  previousAuthHash: string | null;
  targetAuthHash: string | null;
  rollbackAvailable: boolean;
  paths: CodexGlobalAuthCommitPaths;
}

interface CodexGlobalAuthRollbackResult {
  status: CodexGlobalAuthRollbackStatus;
  errorMessage?: string;
}

interface CommitCodexGlobalAuthFileInput {
  authFilePath: string;
  targetAuthFile: CodexAuthFile;
  expectedBeforeAuthFile?: CodexAuthFile | null;
  validateStagedAuthFile?: (authFile: CodexAuthFile) => void;
}

export function getCodexAuthFileHash(authFile: CodexAuthFile | null | undefined): string | null {
  return authFile ? createHash('sha256').update(stableStringify(authFile)).digest('hex') : null;
}

export function getCodexGlobalAuthCommitPaths(authFilePath: string): CodexGlobalAuthCommitPaths {
  return {
    nextPath: `${authFilePath}${NEXT_SUFFIX}`,
  };
}

function readFileMtimeMs(filePath: string): number | null {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return null;
  }
}

function writeAuthFileAtomically(filePath: string, authFile: CodexAuthFile): void {
  writePrivateFileAtomically(filePath, JSON.stringify(authFile, null, 2));
}

function readForCommit(file: string): CodexAuthFile | null {
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!info) return null;
  if (!info.isFile()) throw new Error('CODEX_GLOBAL_AUTH_NOT_REGULAR');
  const auth = readCodexAuthFile(file);
  if (!auth) throw new Error('CODEX_GLOBAL_AUTH_UNREADABLE');
  return auth;
}

export function commitCodexGlobalAuthFile(
  input: CommitCodexGlobalAuthFileInput,
): CodexGlobalAuthCommitResult {
  const paths = getCodexGlobalAuthCommitPaths(input.authFilePath);
  const previousAuthFile = readForCommit(input.authFilePath);
  const expectedBeforeAuthFile =
    'expectedBeforeAuthFile' in input ? input.expectedBeforeAuthFile : previousAuthFile;
  const previousAuthHash = getCodexAuthFileHash(previousAuthFile);
  const expectedBeforeAuthHash = getCodexAuthFileHash(expectedBeforeAuthFile);
  if (previousAuthHash !== expectedBeforeAuthHash)
    throw new Error('CODEX_GLOBAL_AUTH_COMMIT_PRECONDITION_FAILED');
  let committed = false;

  try {
    writeAuthFileAtomically(paths.nextPath, input.targetAuthFile);
    const stagedAuthFile = readCodexAuthFile(paths.nextPath);
    if (!stagedAuthFile) {
      throw new Error('CODEX_GLOBAL_AUTH_NEXT_PARSE_FAILED');
    }

    input.validateStagedAuthFile?.(stagedAuthFile);
    const targetAuthHash = getCodexAuthFileHash(stagedAuthFile);

    const currentBeforeRenameHash = getCodexAuthFileHash(readForCommit(input.authFilePath));
    if (currentBeforeRenameHash !== expectedBeforeAuthHash) {
      throw new Error('CODEX_GLOBAL_AUTH_COMMIT_PRECONDITION_FAILED');
    }

    fs.renameSync(paths.nextPath, input.authFilePath);
    committed = true;

    const committedAuthFile = readCodexAuthFile(input.authFilePath);
    if (!committedAuthFile || getCodexAuthFileHash(committedAuthFile) !== targetAuthHash) {
      throw new Error('CODEX_GLOBAL_AUTH_WRITE_VERIFY_FAILED');
    }

    return {
      authFilePath: input.authFilePath,
      previousAuthFile,
      committedAuthFile,
      committedAuthMtimeMs: readFileMtimeMs(input.authFilePath),
      previousAuthHash,
      targetAuthHash,
      rollbackAvailable: true,
      paths,
    };
  } catch (error) {
    fs.rmSync(paths.nextPath, { force: true });
    if (committed) {
      const rollback = rollbackCodexGlobalAuthCommit({
        authFilePath: input.authFilePath,
        previousAuthFile,
        committedAuthFile: input.targetAuthFile,
        committedAuthMtimeMs: readFileMtimeMs(input.authFilePath),
        previousAuthHash,
        targetAuthHash: getCodexAuthFileHash(input.targetAuthFile),
        rollbackAvailable: true,
        paths,
      });
      (error as Error & { rollbackResult?: string }).rollbackResult = rollback.status;
    }
    throw error;
  }
}

export function rollbackCodexGlobalAuthCommit(
  commit: CodexGlobalAuthCommitResult,
): CodexGlobalAuthRollbackResult {
  try {
    const currentAuthHash = getCodexAuthFileHash(readCodexAuthFile(commit.authFilePath));
    if (currentAuthHash !== commit.targetAuthHash) {
      return { status: 'skipped_external_change' };
    }

    if (commit.previousAuthFile) {
      writeAuthFileAtomically(commit.authFilePath, commit.previousAuthFile);
      if (getCodexAuthFileHash(readForCommit(commit.authFilePath)) !== commit.previousAuthHash)
        return { status: 'failed' };
      return { status: 'restored_previous' };
    }

    fs.rmSync(commit.authFilePath, { force: true });
    if (readForCommit(commit.authFilePath)) return { status: 'failed' };
    return { status: 'removed_target' };
  } catch (error) {
    return {
      status: 'failed',
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }
}
