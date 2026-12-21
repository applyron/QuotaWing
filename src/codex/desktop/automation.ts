import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { automationOff, type Automation } from '../../types/config';
import type { AutomationStatus } from '../../types/desktop';
import { preferenceKey } from '../accountPreferences';
import { CodexAccountStore as store } from '../codexAccountStore';
import { getCodexRecordIdentityKey } from '../codexIdentity';
import { getPreferredCodexEmail } from '../codexAdapter/accountIdentity';
import { probeRuntimeStatusFromAuthFile } from '../codexAdapter/status';
import { createGlobalCodexRuntimeEnvironment } from '../codexAdapter/runtimeEnvironment';
import { readPendingCodexActivation } from '../codexAdapter/pendingActivation';
import { getExternalGlobalCodexRuntimeState } from '../codexAdapter/processState';
import { getLocalCodexSetting, setLocalCodexSetting } from '../codexAdapter/localSettings';
import { runWithCodexAuthOperationLock } from '../codexAuthOperationLock';
import { runWithCodexSwitchLock } from '../codexSwitchLock';
import { CodexService } from '../service';
import type { CodexAccountRecord } from '../types';
import { matchesDesktopAccount } from './publishQuota';
import { quotaDecision, readCodexQuota } from '../codexQuota';
import { criticalPeriod, nextAccount, samePeriod } from './decision';
import { managedInstance } from './managed';
import {
  checkpointSchema,
  captureTask,
  confirmInterruption,
  fingerprint,
  recoverTask,
} from './recovery';
import { fullMeasurement } from './quota';
import { readScope } from './session';
import type { SharedDesktop } from './service';

const journal = z.object({
  phase: z.enum(['watch', 'stopping', 'switching', 'opening', 'resuming', 'review']),
  source: z.string(),
  instance: z.string().regex(/^\d+\/\d+\/\d+(\/\d+)?$/),
  manual: z.string(),
  at: z.number(),
  target: z.string().optional(),
  transaction: z.string().optional(),
  tasks: z.array(checkpointSchema),
});
type Journal = z.infer<typeof journal>;
type Link = NonNullable<ReturnType<SharedDesktop['connection']>>;
type State = AutomationStatus['state'];
const key = 'desktop.recovery';
const strict = { strict: true };
const read = () => journal.nullable().parse(getLocalCodexSetting(key, null, strict));
const save = (record: Journal | null) =>
  setLocalCodexSetting(key, record ? journal.parse(record) : null, strict);
const lock = (action: () => Promise<void>) =>
  runWithCodexAuthOperationLock(() => runWithCodexSwitchLock(action));
const owner = (link: Link) => managedInstance(link.index.scope, link.install);
const activity = (link: Link) =>
  [...link.index.tasks.values()].filter(
    (t) => t.operation === 'inProgress' || t.status.type === 'active' || t.waiting,
  );
const identity = (link: Link, active: CodexAccountRecord) =>
  matchesDesktopAccount(link.index.scope, active) && owner(link).identity();
function check(ok: unknown): asserts ok {
  if (!ok) throw Error('Desktop state changed');
}

// A relay or exec-server can outlive both the desktop and its app-server.
// Wait before submitting the transaction: even a blocked result is replayed.
async function waitForShutdown(authorized: () => boolean = () => true) {
  const deadline = Date.now() + 8000;
  for (let attempt = 0; attempt <= 32 && Date.now() <= deadline; attempt++) {
    if (attempt) await delay(250);
    check(authorized());
    const state = await getExternalGlobalCodexRuntimeState();
    check(!state.inspectionFailed && authorized());
    if (!state.isBusy && !state.blockers.length) return;
  }
  throw Error('Codex processes still running');
}

async function verifyQuota(link: Link, active: CodexAccountRecord) {
  let result: unknown;
  const at = Date.now();
  const scope = await readScope(link.rpc, link.index.scope.instance, (data) => {
    result = data;
  });
  check(
    scope &&
      scope.account === link.index.scope.account &&
      scope.workspace === link.index.scope.workspace &&
      identity(link, active),
  );
  return fullMeasurement(result, scope, at);
}
async function probe(target: CodexAccountRecord) {
  const authFile = await store.readAuthFile(target.id);
  check(authFile?.tokens?.account_id === target.accountId);
  const { status, authError } = await probeRuntimeStatusFromAuthFile({
    runtime: createGlobalCodexRuntimeEnvironment(),
    authFile,
    getPreferredCodexEmail,
    refreshToken: false,
  });
  check(
    !authError &&
      status.session.state === 'ready' &&
      status.liveAccountIdentityKey === getCodexRecordIdentityKey(target) &&
      status.quota?.ordinaryUsageAllowed === true,
  );
  return { ...target, snapshot: status };
}
export class DesktopAutomation {
  private options: Automation = automationOff;
  private archived?: Set<string>;
  private generation = 0;
  private running = false;
  private again = false;
  private timer?: NodeJS.Timeout;
  private status: AutomationStatus = {
    state: 'off',
    needsReview: false,
  };
  private notified = '';
  private retryAfter = 0;
  private observed = '';
  constructor(
    private desktop: SharedDesktop,
    private signal: (state: State) => void,
  ) {
    desktop.automationStatus = () => this.status;
    desktop.onActivity = () => this.schedule();
  }
  configure(options: Automation = automationOff) {
    this.options = options;
    this.generation++;
    this.observed = '';
    this.notified = '';
    this.status = {
      state: options.autoSwitch || options.recoverOnRestart ? 'checking' : 'off',
      needsReview: false,
    };
    this.schedule();
  }
  setArchived(keys: string[] | null) {
    this.archived = keys ? new Set(keys) : undefined;
    this.schedule();
  }
  async dismiss() {
    if (this.running || (await readPendingCodexActivation())) return;
    if (read()?.phase === 'review') {
      save(null);
      this.configure(this.options);
    }
  }
  private schedule() {
    if (this.timer) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.running = true;
      void this.tick()
        .catch(() => this.report('blocked'))
        .finally(() => {
          this.running = false;
          if (this.again) {
            this.again = false;
            this.schedule();
          }
        });
    }, 180);
  }
  private report(state: State, alert = false) {
    this.status.state = state;
    if (alert && this.notified !== state) {
      this.notified = state;
      this.signal(state);
    }
  }
  private review(log: Journal) {
    log.phase = 'review';
    save(log);
    this.status.needsReview = true;
    this.report('review', true);
  }
  private async tick() {
    const opts = this.options;
    const gen = this.generation;
    const link = this.desktop.connection();
    if (!opts.autoSwitch && !opts.recoverOnRestart) return;
    const log = read();
    if (log?.phase === 'review') {
      this.status.needsReview = true;
      return this.report('review', true);
    }
    if (log && log.phase !== 'watch') return this.review(log);
    this.status.target = undefined;
    this.status.reason = undefined;
    if (!link || !link.index.complete) return this.report('checking');
    const rows = await store.listAccounts();
    const active = rows.find((r) => r.isActive);
    const current = () =>
      this.generation === gen && this.desktop.connection()?.index === link.index;
    if (!current()) return;
    if (!active || !identity(link, active) || (await readPendingCodexActivation()))
      return this.report('unavailable');
    const tasks = activity(link);
    const user = fingerprint(preferenceKey(active));
    const instance = link.index.scope.instance;
    const manual = owner(link).manual();
    const candidate =
      opts.autoSwitch && this.archived ? nextAccount(this.archived, rows, Date.now()) : null;
    this.status.target = candidate?.account.id;
    this.status.reason = candidate?.reason;
    const safe = (record: Journal) =>
      record.tasks.every((t) => t.safe && !t.waiting && t.stage === 'saved');
    if (opts.recoverOnRestart && log && log.instance !== instance) {
      if (
        log.source !== user ||
        !safe(log) ||
        Date.now() - log.at > 900000 ||
        managedInstance({ ...link.index.scope, instance: log.instance }, link.install).manual() !==
          log.manual
      )
        return this.review(log);
      return lock(async () => {
        check(current() && identity(link, active) && !(await readPendingCodexActivation()));
        await this.restore(link, active, log, gen);
      });
    }
    if (!opts.recoverOnRestart && log) save(null);
    const signature = fingerprint(
      user,
      instance,
      manual,
      tasks.map((t) => [
        t.threadId,
        t.turnId,
        t.operation,
        t.goal,
        t.waiting,
        t.unsafe,
        t.lastStep,
      ]),
    );
    let snapshot = opts.recoverOnRestart ? log : null;
    if (
      opts.recoverOnRestart &&
      (this.observed !== signature || !log || Date.now() - log.at > 60000)
    ) {
      if (!tasks.length || tasks.some((t) => t.operation !== 'inProgress')) {
        if (log) save(null);
        snapshot = null;
      } else {
        const marks = await Promise.all(tasks.map((t) => captureTask(link.rpc, t)));
        if (!current()) return;
        snapshot = { source: user, instance, at: Date.now(), phase: 'watch', tasks: marks, manual };
        save(snapshot);
      }
      this.observed = signature;
    }
    const interruptionBlock = () => {
      if (tasks.some((t) => t.waiting) || snapshot?.tasks.some((t) => t.waiting)) return 'waiting';
      if (
        tasks.some(
          (t) => t.unsafe || t.operation !== 'inProgress' || (t.goal && t.goal !== 'active'),
        ) ||
        (snapshot && !safe(snapshot))
      )
        return 'unsafe';
      return null;
    };
    if (!opts.autoSwitch) return this.report(interruptionBlock() ?? 'watching');
    if (!this.archived) return this.report('checking');
    const now = Date.now();
    const window = quotaDecision(link.sample, now).window;
    if (
      !window ||
      !link.sample?.quota.limitId ||
      !readCodexQuota(link.sample, now).windows.some(
        (w) => w.kind === window && w.remaining !== null && w.resetsAt,
      )
    )
      return this.report('noQuota');
    const period = criticalPeriod(link.sample, Date.now());
    if (!candidate) return this.report('noTarget', !!period);
    if (!period) {
      this.notified = '';
      return this.report('ready');
    }
    // A temporary tool operation only affects rotation once a switch is due.
    const block = interruptionBlock();
    if (block) return this.report(block);
    const last = z
      .object({
        user: z.string(),
        period: z.tuple([z.string(), z.union([z.literal(300), z.literal(10080)]), z.number()]),
      })
      .nullable()
      .parse(getLocalCodexSetting('desktop.lastAttempt', null, strict));
    if ((last?.user === user && samePeriod(last.period, period)) || Date.now() < this.retryAfter)
      return this.report('blocked');
    if (!current()) return;
    return lock(async () => {
      check(current() && identity(link, active) && !(await readPendingCodexActivation()));
      const target = await this.findTarget(rows, current);
      if (!current()) return;
      if (!target) {
        this.status.target = undefined;
        this.status.reason = undefined;
        this.retryAfter = Date.now() + 60000;
        return this.report('noTarget', true);
      }
      const fresh = await verifyQuota(link, active);
      const latest = await store.listAccounts();
      const match = latest.find((a) => a.id === target.id);
      check(
        match &&
          preferenceKey(match) === preferenceKey(target) &&
          latest.some((a) => a.id === active.id && a.isActive),
      );
      check(
        current() &&
          fresh &&
          samePeriod(period, criticalPeriod(fresh, Date.now())) &&
          this.archived &&
          !this.archived.has(preferenceKey(target)),
      );
      const blockers = await getExternalGlobalCodexRuntimeState();
      const [desktopPid, server] = instance.split('/').map(Number);
      const managed = owner(link);
      const relay = blockers.blockers.find((p) => p.pid === server)?.ppid;
      check(
        !blockers.inspectionFailed &&
          blockers.blockers.every(
            (p) =>
              p.pid === server ||
              p.pid === relay ||
              managed.client(p.pid) ||
              (p.ppid === (managed.peer?.parent ?? desktopPid) &&
                /(?:^|\s)exec-server(?:\s|$)/.test(p.command)),
          ),
      );
      check(current() && (await owner(link).exact()) && identity(link, active));
      await this.rotate(link, active, target, gen, period);
    }).catch(() => {
      this.retryAfter = Date.now() + 60000;
      this.report('blocked', true);
    });
  }
  // Re-rank after a live check. A stale first choice must not prevent a
  // different eligible account from taking over.
  private async findTarget(rows: CodexAccountRecord[], current: () => boolean) {
    const verified = new Set<string>();
    let pool = rows;
    while (current() && this.archived) {
      const pick = nextAccount(this.archived, pool, Date.now());
      if (!pick) return null;
      const { account, reason } = pick;
      this.status.target = account.id;
      this.status.reason = reason;
      if (verified.has(account.id)) return account;
      const checked = await probe(account).catch(() => null);
      pool = pool.filter((row) => row.id !== account.id);
      if (checked) {
        verified.add(account.id);
        pool.push(checked);
      }
    }
    return null;
  }
  private async restore(link: Link, active: CodexAccountRecord, log: Journal, gen: number) {
    this.report('recovering');
    log.phase = 'resuming';
    save(log);
    const manual = owner(link).manual();
    const valid = () =>
      this.generation === gen &&
      this.desktop.connection()?.index === link.index &&
      identity(link, active) &&
      owner(link).manual() === manual;
    try {
      for (const task of log.tasks) {
        check(valid() && !(await readPendingCodexActivation()));
        const state = await recoverTask(link.rpc, task, valid, () => save(log));
        check(state !== 'review');
      }
      save(null);
      this.observed = '';
      this.report('done', true);
    } catch {
      this.review(log);
    }
  }
  private async open(target: CodexAccountRecord, previous: Link) {
    const pid = await this.desktop.reopen(previous.install.launcher);
    check(pid);
    for (let i = 0; i < 60; i++) {
      await delay(500);
      const link = this.desktop.connection();
      if (
        !link ||
        link.index.scope.instance === previous.index.scope.instance ||
        !owner(link).identity()
      )
        continue;
      const active = await store.getActiveAccount();
      check(
        this.desktop.recoveryConnection(pid)?.rpc === link.rpc &&
          active &&
          preferenceKey(active) === preferenceKey(target) &&
          identity(link, active) &&
          link.install.launcher === previous.install.launcher,
      );
      const fresh = await verifyQuota(link, active);
      check(fresh && quotaDecision(fresh, Date.now()).eligible);
      return { active, link };
    }
    throw Error('Desktop unavailable');
  }
  private async rotate(
    link: Link,
    active: CodexAccountRecord,
    target: CodexAccountRecord,
    gen: number,
    period: NonNullable<ReturnType<typeof criticalPeriod>>,
  ) {
    const managed = owner(link);
    const release = managed.freeze();
    const log: Journal = {
      source: fingerprint(preferenceKey(active)),
      target: fingerprint(preferenceKey(target)),
      instance: link.index.scope.instance,
      manual: managed.manual(),
      at: Date.now(),
      transaction: randomUUID(),
      phase: 'stopping',
      tasks: [],
    };
    const authorized = () =>
      gen === this.generation &&
      this.options.autoSwitch &&
      !!this.archived &&
      !this.archived.has(preferenceKey(target));
    const valid = () =>
      authorized() &&
      this.desktop.connection()?.index === link.index &&
      managed.manual() === log.manual &&
      identity(link, active);
    let switched = false;
    try {
      this.report('switching');
      await link.index.sync();
      check(link.index.complete && valid());
      const tasks = activity(link);
      if (tasks.some((t) => t.waiting)) return this.report('waiting');
      if (tasks.some((t) => t.unsafe || t.operation !== 'inProgress')) return this.report('unsafe');
      log.tasks = await Promise.all(tasks.map((t) => captureTask(link.rpc, t)));
      check(valid());
      if (log.tasks.some((t) => t.waiting)) return this.report('waiting');
      if (log.tasks.some((t) => !t.safe)) return this.report('unsafe');
      setLocalCodexSetting('desktop.lastAttempt', { user: log.source, period }, strict);
      save(log);
      for (const task of log.tasks) {
        const t = link.index.tasks.get(task.thread);
        check(
          valid() &&
            t &&
            !t.waiting &&
            !t.unsafe &&
            t.turnId === task.turn &&
            t.operation === 'inProgress',
        );
        await link.rpc.request('turn/interrupt', { threadId: task.thread, turnId: task.turn });
        // The interrupt acknowledgement may arrive before an active command
        // stops and its final state has been committed to thread history.
        let confirmed = false;
        for (let attempt = 0; attempt < 12 && valid() && !t.waiting; attempt++) {
          await delay(500);
          if (await confirmInterruption(link.rpc, task)) {
            confirmed = true;
            break;
          }
        }
        check(confirmed && valid());
        save(log);
      }
      await link.index.sync();
      const idle = () => valid() && link.index.complete && !activity(link).length;
      check(idle());
      await managed.stop(idle);
      await waitForShutdown(authorized);
      log.phase = 'switching';
      save(log);
      check(authorized());
      const result = await CodexService.switchManagedAccount(
        active.id,
        target.id,
        log.transaction!,
      );
      check(result.code === 'completed');
      switched = true;
      const committed = await store.getActiveAccount();
      check(committed && preferenceKey(committed) === preferenceKey(target));
      log.phase = 'opening';
      save(log);
      check(authorized());
      const opened = await this.open(target, link);
      check(authorized());
      await this.restore(opened.link, opened.active, log, gen);
    } catch {
      this.review(log);
      // Keep the checkpoints for review. Never relaunch a depleted account.
      if (!switched || (await readPendingCodexActivation())) return;
      const current = await store.getActiveAccount();
      if (current && preferenceKey(current) === preferenceKey(target)) {
        const wrong = this.desktop.connection();
        if (wrong) {
          const idle = () =>
            this.desktop.connection()?.index === wrong.index &&
            wrong.index.complete &&
            !activity(wrong).length;
          const pid = Number(wrong.index.scope.instance.split('/')[0]);
          if (
            !idle() ||
            wrong.install.launcher !== link.install.launcher ||
            this.desktop.recoveryConnection(pid)?.rpc !== wrong.rpc
          )
            return;
          const child = owner(wrong);
          const unfreeze = child.freeze();
          try {
            await wrong.index.sync();
            await child.stop(idle);
          } finally {
            unfreeze();
          }
        } else if (!(await this.desktop.safeToRollback(link.install))) return;
        await waitForShutdown();
        const reversed = await CodexService.switchManagedAccount(
          target.id,
          active.id,
          randomUUID(),
        );
        if (reversed.code !== 'completed') return;
        this.report('rollback', true);
      }
    } finally {
      release();
    }
  }
}
