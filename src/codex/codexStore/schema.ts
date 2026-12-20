import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const codexAccounts = sqliteTable('codex_accounts', {
  id: text('id').primaryKey(),
  email: text('email'),
  label: text('label'),
  accountId: text('account_id').notNull(),
  authMode: text('auth_mode'),
  workspaceId: text('workspace_id'),
  workspaceTitle: text('workspace_title'),
  workspaceRole: text('workspace_role'),
  workspaceIsDefault: integer('workspace_is_default').notNull().default(0),
  identityKey: text('identity_key').notNull(),
  encryptedAuthJson: text('encrypted_auth_json').notNull(),
  snapshotJson: text('snapshot_json'),
  priority: integer('priority').notNull().default(0),
  lastQuotaDropAt: integer('last_quota_drop_at'),
  isActive: integer('is_active').notNull().default(0),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  lastRefreshedAt: integer('last_refreshed_at'),
});

export const codexSettings = sqliteTable('codex_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

export const schemaMigrations = sqliteTable('schema_migrations', {
  version: integer('version').primaryKey(),
  name: text('name').notNull(),
  appliedAt: text('applied_at').notNull(),
});

/**
 * Tamamlanmış hesap geçişi işlemlerinin sonucu. Aynı transaction kimliği tekrar
 * gelirse gerçek bir geçiş daha yapmak yerine bu sonuç döndürülür; kayıt bellekte
 * tutulduğunda uygulama yeniden başladıktan sonra idempotency kayboluyordu.
 */
export const codexSwitchTransactions = sqliteTable('codex_switch_transactions', {
  transactionId: text('transaction_id').primaryKey(),
  targetAccountRef: text('target_account_ref').notNull(),
  resultJson: text('result_json').notNull(),
  createdAt: integer('created_at').notNull(),
});
