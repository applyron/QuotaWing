import { eq, lt, notInArray, sql } from 'drizzle-orm';
import { logger } from '../../utils/logger';
import { codexSwitchTransactions } from './schema';
import { getCodexDbConnection } from './storage';

interface StoredCodexSwitchTransaction {
  targetAccountRef: string;
  result: unknown;
}

// Aynı transaction kimliğinin tekrar gelmesi ancak istemci yanıtı kaçırdığında
// olur; bu pencere dakikalarla ölçülür. Bir gün fazlasıyla yeterli, ama kayıtların
// sonsuza kadar birikmesini de engeller.
const RETENTION_MS = 24 * 60 * 60 * 1000;
const MAX_RETAINED_TRANSACTIONS = 128;

export function readCodexSwitchTransaction(
  transactionId: string,
): StoredCodexSwitchTransaction | null {
  try {
    const row = getCodexDbConnection()
      .orm.select({
        targetAccountRef: codexSwitchTransactions.targetAccountRef,
        resultJson: codexSwitchTransactions.resultJson,
      })
      .from(codexSwitchTransactions)
      .where(eq(codexSwitchTransactions.transactionId, transactionId))
      .get();
    if (!row) return null;
    try {
      return { targetAccountRef: row.targetAccountRef, result: JSON.parse(row.resultJson) };
    } catch {
      // Keep the row's authority: corrupt completion is uncertainty, not absence.
      logger.error('Codex geçiş işlemi sonucunun biçimi geçersiz');
      return { targetAccountRef: row.targetAccountRef, result: null };
    }
  } catch (error) {
    logger.error('Codex geçiş işlemi kaydı okunamadı');
    throw new Error('CODEX_SWITCH_TRANSACTION_STORE_UNAVAILABLE', { cause: error });
  }
}

// A user may have selected another account while a previous recovery was under review.
export function latestSwitchCompletedAfter(accountId: string, after: number) {
  const row = getCodexDbConnection()
    .orm.select()
    .from(codexSwitchTransactions)
    .orderBy(sql`${codexSwitchTransactions.createdAt} DESC`)
    .limit(1)
    .get();
  if (!row || row.createdAt <= after || row.targetAccountRef !== accountId) return false;
  return JSON.parse(row.resultJson)?.code === 'completed';
}

export function writeCodexSwitchTransaction(input: {
  transactionId: string;
  targetAccountRef: string;
  result: unknown;
  now: number;
}): void {
  try {
    const resultJson = JSON.stringify(input.result);
    const connection = getCodexDbConnection();
    connection.orm.transaction((transaction) => {
      const existing = transaction
        .select()
        .from(codexSwitchTransactions)
        .where(eq(codexSwitchTransactions.transactionId, input.transactionId))
        .get();
      if (existing) {
        if (
          existing.targetAccountRef !== input.targetAccountRef ||
          existing.resultJson !== resultJson
        ) {
          throw new Error('CODEX_SWITCH_TRANSACTION_CONFLICT');
        }
        return;
      }
      transaction
        .insert(codexSwitchTransactions)
        .values({
          transactionId: input.transactionId,
          targetAccountRef: input.targetAccountRef,
          resultJson,
          createdAt: input.now,
        })
        .run();
      transaction
        .delete(codexSwitchTransactions)
        .where(lt(codexSwitchTransactions.createdAt, input.now - RETENTION_MS))
        .run();
      const retained = transaction
        .select({ transactionId: codexSwitchTransactions.transactionId })
        .from(codexSwitchTransactions)
        .orderBy(sql`${codexSwitchTransactions.createdAt} DESC`)
        .limit(MAX_RETAINED_TRANSACTIONS)
        .all()
        .map((row) => row.transactionId);
      if (retained.length === MAX_RETAINED_TRANSACTIONS) {
        transaction
          .delete(codexSwitchTransactions)
          .where(notInArray(codexSwitchTransactions.transactionId, retained))
          .run();
      }
    });
  } catch (error) {
    if (error instanceof Error && error.message === 'CODEX_SWITCH_TRANSACTION_CONFLICT')
      throw error;
    logger.error('Codex geçiş işlemi kaydı yazılamadı');
    throw new Error('CODEX_SWITCH_TRANSACTION_STORE_UNAVAILABLE', { cause: error });
  }
}
