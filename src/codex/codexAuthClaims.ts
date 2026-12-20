import type { CodexAuthFile, CodexWorkspaceSummary } from './types';

export function decodeJwtClaims(token: string | null | undefined): Record<string, unknown> | null {
  if (!token) {
    return null;
  }

  const segments = token.split('.');
  if (segments.length < 2) {
    return null;
  }

  try {
    const base64 = segments[1]
      .replace(/-/g, '+')
      .replace(/_/g, '/')
      .padEnd(Math.ceil(segments[1].length / 4) * 4, '=');
    const payload = Buffer.from(base64, 'base64').toString('utf8');
    const parsed = JSON.parse(payload) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function getCodexAuthClaims(authFile: CodexAuthFile | null): Record<string, unknown> | null {
  if (!authFile?.tokens) {
    return null;
  }

  const idTokenClaims = decodeJwtClaims(authFile.tokens.id_token);
  const authClaims = idTokenClaims?.['https://api.openai.com/auth'];
  return authClaims && typeof authClaims === 'object'
    ? (authClaims as Record<string, unknown>)
    : null;
}

export function getNormalizedString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeWorkspaceCandidate(candidate: unknown): CodexWorkspaceSummary | null {
  if (!candidate || typeof candidate !== 'object') {
    return null;
  }

  const value = candidate as Record<string, unknown>;
  const id =
    getNormalizedString(value.id) ??
    getNormalizedString(value.organization_id) ??
    getNormalizedString(value.organizationId) ??
    getNormalizedString(value.org_id) ??
    getNormalizedString(value.orgId) ??
    getNormalizedString(value.workspace_id) ??
    getNormalizedString(value.workspaceId) ??
    '';
  if (!id) {
    return null;
  }

  return {
    id,
    title:
      getNormalizedString(value.title) ??
      getNormalizedString(value.name) ??
      getNormalizedString(value.display_name) ??
      getNormalizedString(value.displayName) ??
      getNormalizedString(value.workspace_name) ??
      getNormalizedString(value.workspaceName) ??
      getNormalizedString(value.slug),
    role:
      getNormalizedString(value.role) ??
      getNormalizedString(value.membership_role) ??
      getNormalizedString(value.membershipRole),
    isDefault: value.is_default === true || value.isDefault === true || value.default === true,
  };
}

export function getWorkspaceIdHints(authClaims: Record<string, unknown> | null): string[] {
  if (!authClaims) {
    return [];
  }

  return [
    authClaims.active_organization_id,
    authClaims.activeOrganizationId,
    authClaims.organization_id,
    authClaims.organizationId,
    authClaims.current_organization_id,
    authClaims.currentOrganizationId,
    authClaims.workspace_id,
    authClaims.workspaceId,
    authClaims.default_organization_id,
    authClaims.defaultOrganizationId,
  ]
    .map(getNormalizedString)
    .filter((value): value is string => value !== null);
}

export function getWorkspaceCandidates(
  authClaims: Record<string, unknown> | null,
): CodexWorkspaceSummary[] {
  if (!authClaims) {
    return [];
  }

  const candidates = [
    authClaims.active_organization,
    authClaims.activeOrganization,
    authClaims.organization,
    authClaims.current_organization,
    authClaims.currentOrganization,
    authClaims.workspace,
    ...(Array.isArray(authClaims.organizations) ? authClaims.organizations : []),
  ]
    .map(normalizeWorkspaceCandidate)
    .filter((workspace): workspace is CodexWorkspaceSummary => workspace !== null);

  const deduped = new Map<string, CodexWorkspaceSummary>();
  for (const workspace of candidates) {
    const existing = deduped.get(workspace.id);
    if (
      !existing ||
      (!existing.title && workspace.title) ||
      (!existing.isDefault && workspace.isDefault)
    ) {
      deduped.set(workspace.id, workspace);
    }
  }

  return Array.from(deduped.values());
}

// Token lifetimes are comparable only within the same member and workspace.
// A list of memberships alone does not identify the active workspace.
export function getCodexSessionIdentity(auth: CodexAuthFile) {
  const claims = getCodexAuthClaims(auth);
  const workspaces = getWorkspaceCandidates(claims);
  return {
    member: getNormalizedString(claims?.chatgpt_user_id),
    user: getNormalizedString(claims?.user_id),
    workspace:
      getWorkspaceIdHints(claims)[0] ?? (workspaces.length === 1 ? workspaces[0].id : null),
  };
}
