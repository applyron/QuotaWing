import fs from 'fs';
import os from 'os';
import path from 'path';
import { logger } from '../utils/logger';
import { writePrivateFileAtomically } from '../utils/privateAtomicFile';
import { isCodexPersonalWorkspace, isCodexTeamPlan } from './codexIdentity';
import type { CodexAuthFile, CodexWorkspaceSummary } from './types';
import { CodexAuthFileSchema } from './schemas';

import {
  decodeJwtClaims,
  getCodexAuthClaims,
  getNormalizedString,
  getWorkspaceCandidates,
  getWorkspaceIdHints,
} from './codexAuthClaims';

export { decodeJwtClaims };

export function getCodexHomePath(): string {
  const override = process.env.CODEX_HOME?.trim();
  return override && override.length > 0 ? override : path.join(os.homedir(), '.codex');
}

export function getCodexAuthFilePath(codexHome = getCodexHomePath()): string {
  return path.join(codexHome, 'auth.json');
}

export function readCodexAuthFile(filePath = getCodexAuthFilePath()): CodexAuthFile | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    const result = CodexAuthFileSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export function writeCodexAuthFile(
  authFile: CodexAuthFile,
  filePath = getCodexAuthFilePath(),
): void {
  writePrivateFileAtomically(filePath, JSON.stringify(authFile, null, 2));
}

export function removeCodexAuthFile(filePath = getCodexAuthFilePath()): void {
  try {
    fs.rmSync(filePath, { force: true });
  } catch (error) {
    logger.warn('Failed to remove Codex auth file', error);
  }
}

export function getCodexWorkspaceFromAuthFile(
  authFile: CodexAuthFile | null,
  options?: {
    planType?: string | null;
  },
): CodexWorkspaceSummary | null {
  const authClaims = getCodexAuthClaims(authFile);
  const organizations = getWorkspaceCandidates(authClaims);

  if (organizations.length === 0) {
    return null;
  }

  const hintedWorkspace = getWorkspaceIdHints(authClaims)
    .map((workspaceId) => organizations.find((workspace) => workspace.id === workspaceId) ?? null)
    .find((workspace): workspace is CodexWorkspaceSummary => workspace !== null);
  if (hintedWorkspace) {
    return hintedWorkspace;
  }

  if (isCodexTeamPlan(options?.planType)) {
    const teamWorkspace =
      organizations.find(
        (workspace) => workspace.isDefault && !isCodexPersonalWorkspace(workspace),
      ) ?? organizations.find((workspace) => !isCodexPersonalWorkspace(workspace));
    if (teamWorkspace) {
      return teamWorkspace;
    }
  }

  const defaultWorkspace = organizations.find((workspace) => workspace.isDefault);
  if (defaultWorkspace) {
    return defaultWorkspace;
  }

  if (organizations.length === 1) {
    return organizations[0];
  }

  logger.warn('Codex workspace could not be resolved from auth token organizations', {
    organizationsCount: organizations.length,
    planType: options?.planType ?? null,
  });
  return organizations[0] ?? null;
}

export function getCodexEmailHint(authFile: CodexAuthFile | null): string | null {
  if (!authFile?.tokens) {
    return null;
  }

  const idTokenClaims = decodeJwtClaims(authFile.tokens.id_token);
  if (typeof idTokenClaims?.email === 'string' && idTokenClaims.email.trim().length > 0) {
    return idTokenClaims.email.trim();
  }

  const accessTokenClaims = decodeJwtClaims(authFile.tokens.access_token);
  if (typeof accessTokenClaims?.email === 'string' && accessTokenClaims.email.trim().length > 0) {
    return accessTokenClaims.email.trim();
  }

  return null;
}

export function getCodexPlanTypeHint(authFile: CodexAuthFile | null): string | null {
  if (!authFile?.tokens) {
    return null;
  }

  const authClaims = getCodexAuthClaims(authFile);
  const authPlanType =
    getNormalizedString(authClaims?.chatgpt_plan_type) ??
    getNormalizedString(authClaims?.chatgptPlanType);
  if (authPlanType) {
    return authPlanType;
  }

  const idTokenClaims = decodeJwtClaims(authFile.tokens.id_token);
  const idTokenPlanType =
    getNormalizedString(idTokenClaims?.plan_type) ?? getNormalizedString(idTokenClaims?.planType);
  if (idTokenPlanType) {
    return idTokenPlanType;
  }

  const accessTokenClaims = decodeJwtClaims(authFile.tokens.access_token);
  return (
    getNormalizedString(accessTokenClaims?.plan_type) ??
    getNormalizedString(accessTokenClaims?.planType)
  );
}
