import { describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';

import { activityActions, activityFailures } from '../../localization/activity';
import {
  CodexAccountSwitchResultCodeSchema,
  CodexSwitchRecoveryOutcomeSchema,
} from '../../codex/schemas';
import { ActivityEventOutcomeSchema } from '../../types/operations';
import i18n from '../../localization/i18n';
import { updateCommand, updateView } from '../../types/update';
import { AppConfigSchema } from '../../types/config';
import { backupResult } from '../../types/protection';
import { automationStatusSchema, DesktopSummarySchema, taskSummary } from '../../types/desktop';

const SOURCE_ROOT = path.resolve(__dirname, '../..');
const IGNORED_SOURCE_DIRECTORIES = new Set([
  path.join(SOURCE_ROOT, 'tests'),
  path.join(SOURCE_ROOT, 'localization', 'resources'),
]);

const DYNAMIC_TRANSLATION_PREFIXES = [
  'codex.loginDialog.steps.',
  'codex.health.',
  'codex.recommend.reasons.',
  'settings.operations.activity.categories.',
  'settings.operations.activity.outcomes.',
  'settings.removal.errors.',
  'codex.bridge.result.',
  'codex.filter.',
  'codex.sort.',
  'codex.availability.',
  'codex.bridge.phase.',
  'codex.bridge.description.',
  'codex.bridge.recovery.outcome.',
  'codex.security.platform.',
  'settings.theme.',
  'settings.telegram.event.',
  'settings.telegram.option.',
  'settings.telegram.state.',
  'dashboard.health.services.',
  'dashboard.health.states.',
  'dashboard.health.messages.',
] as const;

const DYNAMIC_TRANSLATION_KEYS = new Set([
  'error.generic',
  'error.credentialDecryptHint.relogin',
  'error.credentialDecryptHint.clearData',
  'codex.errors.currentSessionUnavailable',
  'codex.errors.authFileNotFound',
  'codex.errors.accountNotFound',
  'codex.errors.activationFailed',
  'codex.errors.activationInProgress',
  'codex.errors.accountStoreUnavailable',
  'codex.errors.accountSaveFailed',
  'codex.errors.accountPoolUnavailable',
  'codex.errors.loginTimeout',
  'codex.errors.loginFailed',
  'codex.errors.reloginIdentityMismatch',
  'codex.errors.deleteActiveBlocked',
  'statusBar.refreshFailedDescription',
  'settings.notifications.saveError.fallback',
  'settings.telegram.confirm',
  'settings.telegram.connect',
  'settings.telegram.delete',
  'settings.telegram.disconnect',
  'settings.shortcuts.items.dashboard',
  'settings.shortcuts.items.accounts',
  'settings.shortcuts.items.settings',
  'settings.shortcuts.items.commandPalette',
  'settings.shortcuts.items.refreshAccounts',
  'settings.shortcuts.items.reloadWindow',
]);

function flattenKeys(
  value: unknown,
  prefix: string[] = [],
  result: Set<string> = new Set(),
): Set<string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    if (prefix.length > 0) {
      result.add(prefix.join('.'));
    }
    return result;
  }

  for (const [key, child] of Object.entries(value)) {
    flattenKeys(child, [...prefix, key], result);
  }

  return result;
}

function listSourceFiles(directory: string, result: string[] = []): string[] {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') {
      continue;
    }

    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (IGNORED_SOURCE_DIRECTORIES.has(fullPath)) {
        continue;
      }
      listSourceFiles(fullPath, result);
      continue;
    }

    if (/\.(ts|tsx)$/.test(entry.name)) {
      result.push(fullPath);
    }
  }

  return result;
}

function collectLiteralTranslationKeys(): string[] {
  const literalKeyPattern = /\bt\(\s*['"]([^'"${}]+)['"]/g;
  const keys = new Set([
    ...Array.from(activityActions, (key) => 'settings.operations.activity.actions.' + key),
    ...Array.from(activityFailures, (key) => 'settings.operations.activity.failures.' + key),
    ...CodexAccountSwitchResultCodeSchema.options.map(
      (key) => 'settings.operations.activity.switch.' + key,
    ),
    ...CodexSwitchRecoveryOutcomeSchema.options.map(
      (key) => 'settings.operations.activity.recovery.' + key,
    ),
    ...ActivityEventOutcomeSchema.options.map(
      (key) => 'settings.operations.activity.fallback.' + key,
    ),
    'settings.update.notification',
    ...AppConfigSchema.shape.updates.unwrap().options.map((mode) => `settings.update.${mode}`),
    ...updateView.shape.state.options.map((state) => `settings.update.${state}`),
    ...updateCommand.options
      .filter((action) => action !== 'status')
      .map((action) => `settings.update.${action}`),
    ...backupResult.shape.state.options
      .filter((state) => state !== 'ok' && state !== 'cancelled')
      .map((state) => 'settings.data.' + state),
    ...taskSummary.shape.phase.options.map((phase) => 'dashboard.tasks.' + phase),
    ...DesktopSummarySchema.shape.state.options.map((state) => `settings.desktop.${state}`),
    ...automationStatusSchema.shape.state.options.map(
      (state) => `settings.recovery.status.${state}`,
    ),
  ]);

  for (const filePath of listSourceFiles(SOURCE_ROOT)) {
    const source = fs.readFileSync(filePath, 'utf8');
    for (const match of source.matchAll(literalKeyPattern)) {
      const key = match[1]?.trim();
      if (key) {
        keys.add(key);
      }
    }
  }

  return [...keys].sort();
}

function getPluralBaseKey(key: string): string {
  const separatorIndex = key.lastIndexOf('_');
  if (separatorIndex < 1) return key;
  return I18NEXT_PLURAL_SUFFIXES.includes(key.slice(separatorIndex + 1))
    ? key.slice(0, separatorIndex)
    : key;
}

function isTranslationKeyUsed(key: string, literalKeys: Set<string>): boolean {
  const lookupKey = getPluralBaseKey(key);
  return (
    literalKeys.has(lookupKey) ||
    DYNAMIC_TRANSLATION_KEYS.has(lookupKey) ||
    DYNAMIC_TRANSLATION_PREFIXES.some((prefix) => lookupKey.startsWith(prefix))
  );
}

// i18next çoğul anahtarları `key_one` / `key_other` gibi son eklerle tanımlanır;
// kullanım tarafında ise son eksiz temel anahtar çağrılır.
const I18NEXT_PLURAL_SUFFIXES = ['zero', 'one', 'two', 'few', 'many', 'other'];

function withPluralBaseKeys(keys: Set<string>): Set<string> {
  const resolved = new Set(keys);
  for (const key of keys) {
    const separatorIndex = key.lastIndexOf('_');
    if (separatorIndex < 1) continue;
    if (!I18NEXT_PLURAL_SUFFIXES.includes(key.slice(separatorIndex + 1))) continue;
    resolved.add(key.slice(0, separatorIndex));
  }
  return resolved;
}

describe('i18n coverage', () => {
  it('keeps English and Turkish translation key sets aligned', () => {
    const resources = i18n.options.resources ?? {};
    const englishKeys = flattenKeys(resources.en?.translation ?? {});
    const turkishKeys = flattenKeys(resources.tr?.translation ?? {});

    expect([...englishKeys].sort()).toEqual([...turkishKeys].sort());
  });

  it('defines every literal translation key used by the UI code', () => {
    const resources = i18n.options.resources ?? {};
    const englishKeys = withPluralBaseKeys(flattenKeys(resources.en?.translation ?? {}));
    const turkishKeys = withPluralBaseKeys(flattenKeys(resources.tr?.translation ?? {}));
    const missingKeys = collectLiteralTranslationKeys().filter(
      (key) => !englishKeys.has(key) || !turkishKeys.has(key),
    );

    expect(missingKeys).toEqual([]);
  });

  it('does not keep translation keys without a production consumer', () => {
    const resources = i18n.options.resources ?? {};
    const englishKeys = flattenKeys(resources.en?.translation ?? {});
    const literalKeys = new Set(collectLiteralTranslationKeys());
    const unusedKeys = [...englishKeys]
      .filter((key) => !isTranslationKeyUsed(key, literalKeys))
      .sort();

    expect(unusedKeys).toEqual([]);
  });
});
