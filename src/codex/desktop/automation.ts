import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { automationOff, type Automation } from '../../types/config';
import type { AutomationStatus } from '../../types/desktop';
import { getQuitIntent } from '../../utils/quitIntent';
import { logger } from '../../utils/logger';
import { latestSwitchCompletedAfter } from '../codexStore/switchTransactionRepository';
import { threadSchema, type DesktopTask } from './tasks';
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
import { matchesDesktopAccount, matchesActiveProfile } from './publishQuota';
import { quotaDecision, readCodexQuota } from '../codexQuota';
import { criticalPeriod, nextAccount, samePeriod } from './decision';
import { managedInstance } from './managed';
import {
  checkpointSchema,
  captureTask,
  confirmInterruption,
  syncInterruptedCommands,
  fingerprint,
  recoverTask,
} from './recovery';
import { fullMeasurement } from './quota';
import { readScope } from './session';
import type { SharedDesktop } from './service';

const journal = z.object({
  phase: z.enum([
    'watch',
    'waitingQuota',
    'stopping',
    'switching',
    'opening',
    'resuming',
    'review',
  ]),
  source: z.string(),
  instance: z.string().regex(/^\d+\/\d+\/\d+(\/\d+)?$/),
  manual: z.string(),
  launcher: z.string().optional(),
  at: z.number(),
  target: z.string().optional(),
  transaction: z.string().optional(),
  tasks: z.array(checkpointSchema),
});
type Journal = z.infer<typeof journal>;
type Link = NonNullable<ReturnType<SharedDesktop['connection']>>;
type State = AutomationStatus['state'];
// These identifiers can show a reminder, never initiate a task or an account switch.
const reminder = checkpointSchema.pick({ thread: true, project: true, turn: true, decision: true });
// A healthy ordinary quota can coexist with a denied premium bucket. Keep
// that workspace out of the pool until a new period can be probed, including
// while parked and after restarting the manager. Never persist account IDs.
const deniedKey = 'desktop.deniedPeriods';
const deniedPeriods = () =>
  z.record(z.string(), z.number()).parse(getLocalCodexSetting(deniedKey, {}, strict) ?? {});
function availableRows(rows: CodexAccountRecord[]) {
  const denied = deniedPeriods();
  const now = Date.now();
  return rows.filter((a) => (denied[fingerprint(a.accountId)] ?? 0) <= now);
}
function rememberDenial(active: CodexAccountRecord, fresh: NonNullable<Link['sample']>) {
  const now = Date.now();
  const until = readCodexQuota(fresh, now).windows.find(
    (w) => w.resetsAt && w.resetsAt > now,
  )?.resetsAt;
  const denied = Object.fromEntries(Object.entries(deniedPeriods()).filter(([, t]) => t > now));
  denied[fingerprint(active.accountId)] = until ?? now + 300_000;
  setLocalCodexSetting(deniedKey, denied, strict);
}
const reminderKey = 'desktop.taskReview';
const key = 'desktop.recovery';
const strict = { strict: true };
const read = () => journal.nullable().parse(getLocalCodexSetting(key, null, strict));
const save = (record: Journal | null) =>
  setLocalCodexSetting(key, record ? journal.parse(record) : null, strict);
const lock = (action: () => Promise<void>) =>
  runWithCodexAuthOperationLock(() =>
    runWithCodexSwitchLock(async () => {
      // An update may have committed while this rotation was waiting for both locks.
      if (getQuitIntent() === 'none') await action();
    }),
  );
const owner = (link: Link) => managedInstance(link.index.scope, link.install);
const activity = (link: Link) =>
  [...link.index.tasks.values()].filter(
    (t) => t.operation === 'inProgress' || t.status.type === 'active',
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
      status.quota?.ordinaryUsageAllowed === true &&
      !status.quota.workspaceLimitReached,
  );
  return { ...target, snapshot: status };
}
export class DesktopAutomation {
  private options: Automation = automationOff;
  private excluded?: Set<string>;
  private generation = 0;
  private running = false;
  private again = false;
  private timer?: NodeJS.Timeout;
  private status: AutomationStatus = {
    state: 'off',
    needsReview: false,
  };
  private notified = '';
  private nextReviewRead = 0;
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
    this.retryAfter = 0;
    this.observed = '';
    this.notified = '';
    this.status = {
      state: options.autoSwitch || options.recoverOnRestart ? 'checking' : 'off',
      needsReview: false,
    };
    this.schedule();
  }
  setRotationExclusions(keys: string[] | null) {
    this.retryAfter = 0;
    this.excluded = keys ? new Set(keys) : undefined;
    this.schedule();
  }
  async dismiss() {
    if (this.running || (await readPendingCodexActivation())) return;
    if (this.running) return;
    if (read()?.phase === 'review') save(null);
    setLocalCodexSetting(reminderKey, [], strict);
    this.labels.clear();
    this.configure(this.options);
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
    if (this.status.state !== state) logger.info(`Codex desktop automation: ${state}`);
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
  private reminders() {
    return reminder.array().parse(getLocalCodexSetting(reminderKey, [], strict) ?? []);
  }
  // Retain the project label in memory only. A restart leaves a generic
  // reminder, even while the managed desktop is closed for quota renewal.
  private labels = new Map<string, string>();
  allowsDesktopLaunch() {
    const log = read();
    return (
      (!log || log.phase === 'watch') &&
      !['waitingQuota', 'switching', 'recovering', 'review', 'blocked'].includes(this.status.state)
    );
  }
  parkedSessions() {
    const log = read();
    if (log?.phase !== 'waitingQuota') return [];
    return log.tasks.map((t) => this.labels.get(t.project));
  }
  heldSessions() {
    return this.reminders().filter((mark) => mark.decision);
  }
  decisionNotices() {
    return this.reminders().flatMap((mark) =>
      mark.decision
        ? [
            {
              key: fingerprint('decision', mark.thread, mark.project, mark.turn),
              decision: mark.decision,
              label: this.labels.get(mark.project),
            },
          ]
        : [],
    );
  }
  private remind(marks: z.infer<typeof reminder>[]) {
    if (!marks.length) return;
    const notices = this.reminders();
    for (const mark of marks) {
      const task = this.desktop.connection()?.index.tasks.get(mark.thread);
      if (task && mark.decision && fingerprint(task.cwd) === mark.project)
        this.labels.set(mark.project, task.summary().project);
      const old = notices.find((t) => t.thread === mark.thread && t.turn === mark.turn);
      if (!old) notices.push(reminder.parse(mark));
      else old.decision ??= mark.decision;
    }
    setLocalCodexSetting(reminderKey, notices, strict);
    this.status.needsReview = true;
  }
  private rememberIdleQuestions(link: Link) {
    this.remind(
      [...link.index.tasks.values()].flatMap((t) =>
        t.status.type === 'idle' && t.operation === 'completed' && t.decision && t.turnId
          ? [
              {
                thread: t.threadId,
                project: fingerprint(t.cwd),
                turn: t.turnId,
                decision: t.decision,
              },
            ]
          : [],
      ),
    );
  }
  private async reconcileReminders(link: Link, notices: z.infer<typeof reminder>[], gen: number) {
    const pending = [];
    const checkUnloaded = Date.now() >= this.nextReviewRead;
    if (checkUnloaded) this.nextReviewRead = Date.now() + 60000;
    for (const mark of notices) {
      const live = link.index.tasks.get(mark.thread);
      if (live) {
        if (
          live.turnId &&
          live.turnId !== mark.turn &&
          fingerprint(live.cwd) === mark.project &&
          !live.waiting &&
          (live.operation === 'inProgress' || live.operation === 'completed')
        )
          continue;
      } else if (checkUnloaded && !criticalPeriod(link.sample, Date.now())) {
        // A finished conversation may be unloaded after the user reopens Codex.
        // Read its history without attaching it or sending a turn.
        try {
          const threadId = mark.thread;
          const { thread } = z
            .object({ thread: threadSchema })
            .parse(await link.rpc.request('thread/read', { threadId, includeTurns: false }));
          if (
            thread.id === threadId &&
            fingerprint(thread.cwd) === mark.project &&
            thread.status.type === 'notLoaded'
          ) {
            const {
              data: [last],
            } = z.object({ data: threadSchema.shape.turns.unwrap().length(1) }).parse(
              await link.rpc.request('thread/turns/list', {
                threadId,
                limit: 1,
                itemsView: 'full',
                sortDirection: 'desc',
              }),
            );
            if (last.status === 'completed' && last.id !== mark.turn) continue;
          }
        } catch {
          // Missing history keeps the reminder, not a block on other accounts.
        }
      }
      pending.push(mark);
    }
    if (
      pending.length !== notices.length &&
      gen === this.generation &&
      this.desktop.connection()?.index === link.index
    ) {
      setLocalCodexSetting(reminderKey, pending, strict);
      for (const project of this.labels.keys())
        if (!pending.some((t) => t.project === project)) this.labels.delete(project);
      this.status.needsReview = pending.length > 0;
    }
  }
  private async tick() {
    const opts = this.options;
    const gen = this.generation;
    const link = this.desktop.connection();
    if (!opts.autoSwitch && !opts.recoverOnRestart) return;
    const log = read();
    if (log?.phase === 'review') {
      // Only a verified switch that reached task restoration can be separated
      // from a task warning. An uncertain activation or interruption still blocks.
      if (link?.index.complete && log.target && log.tasks.some((t) => t.stage !== 'saved')) {
        const active = await store.getActiveAccount();
        if (
          active &&
          identity(link, active) &&
          !(await readPendingCodexActivation()) &&
          this.generation === gen &&
          this.desktop.connection()?.index === link.index &&
          (fingerprint(preferenceKey(active)) === log.target ||
            latestSwitchCompletedAfter(active.id, log.at))
        ) {
          // Save first so a restart cannot lose the notice. Never replay old requests.
          this.remind(log.tasks.filter((t) => t.stage !== 'natural'));
          save(null);
          this.nextReviewRead = 0;
          this.configure(opts);
          return;
        }
      }
      this.status.needsReview = true;
      return this.report('review', true);
    }
    const reminders = this.reminders();
    this.status.needsReview = reminders.length > 0;
    if (reminders.length && link?.index.complete) {
      await this.reconcileReminders(link, reminders, gen);
      if (this.generation !== gen || this.desktop.connection()?.index !== link.index) return;
    }
    if (log?.phase === 'waitingQuota') {
      if (opts.autoSwitch) await this.resumeWhenAvailable(log, gen);
      return;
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
      opts.autoSwitch && this.excluded
        ? nextAccount(this.excluded, availableRows(rows), Date.now())
        : null;
    this.status.target = candidate?.account.id;
    this.status.reason = candidate?.reason;
    if (opts.recoverOnRestart && log && log.instance !== instance) {
      if (
        log.source !== user ||
        log.tasks.some((t) => t.stage !== 'saved') ||
        Date.now() - log.at > 900000 ||
        managedInstance({ ...link.index.scope, instance: log.instance }, link.install).manual() !==
          log.manual
      )
        return this.review(log);
      return lock(async () => {
        check(current() && identity(link, active) && !(await readPendingCodexActivation()));
        // Earlier versions could include pending decisions in watch records.
        this.remind(log.tasks.filter((t) => t.waiting || !t.safe));
        log.tasks = log.tasks.filter((t) => !t.waiting && t.safe);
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

    if (
      opts.recoverOnRestart &&
      (this.observed !== signature || !log || Date.now() - log.at > 60000)
    ) {
      const watched = tasks.filter((t) => !t.waiting && t.operation === 'inProgress');
      if (!watched.length) {
        if (log) save(null);
      } else {
        const marks = (await Promise.all(watched.map((t) => captureTask(link.rpc, t)))).filter(
          (t) => !t.waiting,
        );
        if (!current()) return;
        save({ source: user, instance, at: Date.now(), phase: 'watch', tasks: marks, manual });
      }
      this.observed = signature;
    }
    const interruptionBlock = () => {
      if (
        tasks.some(
          (t) =>
            !t.canPause ||
            t.operation !== 'inProgress' ||
            (!t.waiting && t.goal && t.goal !== 'active'),
        )
      )
        return 'unsafe';
      return null;
    };
    if (!opts.autoSwitch) return this.report(interruptionBlock() ?? 'watching');
    if (!this.excluded) return this.report('checking');
    const now = Date.now();
    const hardLimit = () =>
      !!this.desktop.connection()?.sample?.quota.workspaceLimitReached ||
      [...link.index.tasks.values()].some((t) => t.quotaFailure);
    const window = quotaDecision(link.sample, now).window;
    if (
      !hardLimit() &&
      (!window ||
        !link.sample?.quota.limitId ||
        !readCodexQuota(link.sample, now).windows.some(
          (w) => w.kind === window && w.remaining !== null && w.resetsAt,
        ))
    )
      return this.report('noQuota');
    const period = criticalPeriod(link.sample, Date.now());
    if (!candidate && !period && !hardLimit()) return this.report('noTarget');
    if (!period && !hardLimit()) {
      this.notified = '';
      return this.report('ready');
    }
    // A temporary tool operation only affects rotation once a switch is due.
    const block = interruptionBlock();
    if (block) return this.report(block);
    // The journal prevents replay of an uncertain mutation. A prior attempt in
    // the same quota window must not permanently disable a manually selected account.
    if (Date.now() < this.retryAfter) return this.report('blocked');
    if (!current()) return;
    let stage = 'account identity';
    return lock(async () => {
      check(current() && identity(link, active) && !(await readPendingCodexActivation()));
      stage = 'target quota';
      const { target, uncertain } = await this.findTarget(await store.listAccounts(), current);
      if (!current()) return;
      stage = 'source quota';
      const fresh = await verifyQuota(link, active);
      check(
        current() &&
          fresh &&
          (hardLimit() || samePeriod(period, criticalPeriod(fresh, Date.now()))),
      );
      if (!target && uncertain && !hardLimit() && readCodexQuota(fresh).state !== 'exhausted') {
        this.retryAfter = Date.now() + 15000;
        return this.report('blocked');
      }
      const latest = await store.listAccounts();
      check(latest.some((a) => a.isActive && preferenceKey(a) === preferenceKey(active)));
      if (target) check(latest.some((a) => preferenceKey(a) === preferenceKey(target)));
      check(this.excluded && (!target || !this.excluded.has(preferenceKey(target))));
      stage = 'process inventory';
      const blockers = await getExternalGlobalCodexRuntimeState();
      const [desktopPid, server] = instance.split('/').map(Number);
      const managed = owner(link);
      const relay = blockers.blockers.find((p) => p.pid === server)?.ppid;
      check(!blockers.inspectionFailed);
      const other = blockers.blockers.find(
        (p) =>
          p.pid !== server &&
          p.pid !== relay &&
          !managed.client(p.pid) &&
          !(
            p.ppid === (managed.peer?.parent ?? desktopPid) &&
            /(?:^|\s)exec-server(?:\s|$)/.test(p.command)
          ),
      );
      // Keep process arguments, paths and account data out of the log.
      if (other) {
        stage += ' (' + other.kind + ', pid=' + other.pid + ', parent=' + other.ppid + ')';
        throw Error('External process');
      }
      stage = 'desktop ownership';
      check(current() && (await owner(link).exact()) && identity(link, active));
      stage = 'task capture';
      await this.rotate(link, active, target, gen, fresh);
    }).catch(() => {
      logger.warn('Codex rotation deferred during ' + stage);
      this.retryAfter = Date.now() + 10000;
      this.report('blocked', true);
    });
  }
  // Re-rank after a live check. A stale first choice must not prevent a
  // different eligible account from taking over.
  private async findTarget(rows: CodexAccountRecord[], current: () => boolean, parked = false) {
    const verified = new Set<string>();
    let uncertain = false;
    const source = rows.find((a) => a.isActive);
    // Once closed, the original account can itself renew. Do not count a
    // duplicate record for the same workspace as a different account.
    let pool = availableRows(rows)
      .filter((a) => a.isActive || a.accountId !== source?.accountId)
      .map((a) => (parked && a.isActive ? { ...a, isActive: false } : a));
    while (current() && this.excluded) {
      const pick = nextAccount(this.excluded, pool, Date.now());
      if (pick && verified.has(pick.account.id)) {
        this.status.target = pick.account.id;
        this.status.reason = pick.reason;
        return { target: pick.account, uncertain };
      }
      // An expired reset timestamp is a reason to measure, not a fresh quota.
      const account =
        pick?.account ??
        pool.find(
          (a) =>
            !a.isActive &&
            !verified.has(a.id) &&
            !this.excluded?.has(preferenceKey(a)) &&
            a.snapshot?.session.state !== 'requires_login' &&
            ['missing', 'stale'].includes(readCodexQuota(a.snapshot).state),
        );
      if (!account) break;
      const checked = await probe(account).catch(() => null);
      pool = pool.filter((row) => row.id !== account.id);
      if (checked) {
        verified.add(account.id);
        pool.push(checked);
      } else uncertain = true;
    }
    this.status.target = undefined;
    this.status.reason = undefined;
    return { target: null, uncertain };
  }

  // SharedDesktop continues discovery while closed. Its activity callback also
  // wakes this wait after sleep, without keeping an auth lock or a server alive.
  private park(log: Journal, retryMs: number) {
    log.phase = 'waitingQuota';
    delete log.transaction;
    delete log.target;
    save(log);
    this.status.target = undefined;
    this.status.reason = undefined;
    this.retryAfter = Date.now() + retryMs;
    this.report('waitingQuota', true);
  }

  private async resumeWhenAvailable(log: Journal, gen: number) {
    this.report('waitingQuota');
    if (!this.excluded || Date.now() < this.retryAfter) return;
    const install = this.desktop.idleInstallation();
    if (!install) {
      if (this.desktop.connection()) return this.review(log);
      return;
    }
    if (
      log.launcher !== fingerprint(install.launcher) ||
      log.tasks.some((t) => !t.safe || t.waiting || t.stage !== 'saved')
    )
      return this.review(log);
    const current = () =>
      this.generation === gen &&
      this.options.autoSwitch &&
      !!this.excluded &&
      getQuitIntent() === 'none' &&
      this.desktop.idleInstallation()?.launcher === install.launcher;
    this.retryAfter = Date.now() + 10000;
    await lock(async () => {
      if (!current() || (await readPendingCodexActivation())) return;
      const rows = await store.listAccounts();
      const active = rows.find((a) => a.isActive);
      if (
        !active ||
        fingerprint(preferenceKey(active)) !== log.source ||
        !matchesActiveProfile(active)
      )
        return this.review(log);
      const { target } = await this.findTarget(rows, current, true);
      if (!target || !current()) return;
      const authorized = () => this.authorized(gen, target);
      const runtime = await getExternalGlobalCodexRuntimeState();
      if (
        runtime.inspectionFailed ||
        runtime.isBusy ||
        runtime.blockers.length ||
        !current() ||
        !authorized()
      )
        return;
      check(matchesActiveProfile(active));
      await this.finishSwitch(log, install, active, target, gen);
    });
  }

  private authorized(gen: number, target: CodexAccountRecord | null) {
    return (
      gen === this.generation &&
      this.options.autoSwitch &&
      getQuitIntent() === 'none' &&
      !!this.excluded &&
      (!target || !this.excluded.has(preferenceKey(target)))
    );
  }
  recoveringTurn(thread: string, turn: string) {
    if (!this.options.autoSwitch && !this.options.recoverOnRestart) return false;
    const log = read();
    if (
      log &&
      log.phase !== 'review' &&
      log.phase !== 'watch' &&
      log.tasks.some((t) => t.thread === thread && t.turn === turn)
    )
      return true;
    const live = this.desktop.connection()?.index.tasks.get(thread);
    return !!(
      this.options.autoSwitch &&
      live?.turnId === turn &&
      live.quotaFailure &&
      !this.reminders().some((mark) => mark.thread === thread && mark.turn === turn) &&
      !['blocked', 'review', 'unavailable'].includes(this.status.state)
    );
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
      let needsReview = false;
      for (const task of log.tasks) {
        check(valid() && !(await readPendingCodexActivation()));
        const state = await recoverTask(
          link.rpc,
          task,
          valid,
          () => save(log),
          undefined,
          (next) => {
            if (!valid()) return;
            try {
              this.desktop.onRecovered?.({
                thread: task.thread,
                project: task.project,
                turn: task.turn,
                next,
                source: log.source,
                target: fingerprint(preferenceKey(active)),
              });
            } catch {
              logger.warn('Could not transfer a task notification');
            }
          },
        );
        if (state === 'review') {
          if (task.waiting && valid()) this.remind([task]);
          else needsReview = true;
        }
      }
      if (needsReview) return this.review(log);
      save(null);
      this.observed = '';
      this.retryAfter = 0;
      this.report('done', true);
    } catch {
      logger.warn('Codex rotation could not verify task recovery');
      this.review(log);
    }
  }
  private async open(
    target: CodexAccountRecord,
    previous: Link['install'],
    previousInstance: string,
  ) {
    const pid = await this.desktop.reopen(previous.launcher);
    check(pid);
    for (let i = 0; i < 60; i++) {
      await delay(500);
      const link = this.desktop.connection();
      if (!link || link.index.scope.instance === previousInstance || !owner(link).identity())
        continue;
      const active = await store.getActiveAccount();
      check(
        this.desktop.recoveryConnection(pid)?.rpc === link.rpc &&
          active &&
          preferenceKey(active) === preferenceKey(target) &&
          identity(link, active) &&
          link.install.launcher === previous.launcher,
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
    target: CodexAccountRecord | null,
    gen: number,
    fresh: NonNullable<Link['sample']>,
  ) {
    const managed = owner(link);
    const release = managed.freeze();
    const log: Journal = {
      source: fingerprint(preferenceKey(active)),
      launcher: fingerprint(link.install.launcher),
      instance: link.index.scope.instance,
      manual: managed.manual(),
      at: Date.now(),
      phase: 'stopping',
      tasks: [],
    };
    const authorized = () => this.authorized(gen, target);
    const valid = () =>
      Date.now() - log.at < 55000 &&
      authorized() &&
      this.desktop.connection()?.index === link.index &&
      managed.manual() === log.manual &&
      identity(link, active);
    let stage = 'task capture';
    try {
      this.report('switching');
      await link.index.sync();
      check(link.index.complete && valid());
      const tasks = activity(link);
      if (tasks.some((t) => !t.canPause || t.operation !== 'inProgress'))
        return this.report('unsafe');
      const failures = [...link.index.tasks.values()].filter(
        (t) => t.quotaFailure && t.operation === 'failed',
      );
      check(
        failures.length ||
          this.desktop.connection()?.sample?.quota.workspaceLimitReached ||
          criticalPeriod(fresh, Date.now()),
      );
      log.tasks = await Promise.all([...tasks, ...failures].map((t) => captureTask(link.rpc, t)));
      check(valid());
      if (log.tasks.some((t) => !t.safe && !t.quotaFailure)) return this.report('unsafe');
      // Interrupt a live decision only to pause its turn. It must never receive
      // a decision, a goal activation or an automatic continuation.
      const noteDecision = (task: Journal['tasks'][number], live: DesktopTask) => {
        if (!live.decision) return;
        task.waiting = true;
        task.decision = live.decision;
      };
      save(log);
      stage = 'task interruption';
      for (const task of log.tasks) {
        const t = link.index.tasks.get(task.thread);
        if (task.quotaFailure) continue;
        // Quota can run out before the interrupt or while its reply is in flight.
        const captureFailure = async () => {
          check(t && valid() && t.turnId === task.turn);
          const failed = await captureTask(link.rpc, t);
          check(
            valid() &&
              failed.quotaFailure &&
              failed.turn === task.turn &&
              failed.project === task.project &&
              failed.goal === task.goal,
          );
          const decision = task.decision ?? failed.decision;
          Object.assign(task, failed, { decision, waiting: !!decision });
        };
        if (t?.quotaFailure) {
          await captureFailure();
          save(log);
          continue;
        }
        check(
          valid() &&
            t &&
            t.canPause &&
            fingerprint(t.cwd) === task.project &&
            t.turnId === task.turn &&
            t.operation === 'inProgress',
        );
        noteDecision(task, t);
        check(task.waiting || syncInterruptedCommands(task, t));
        save(log);
        // A lost reply does not tell us whether the turn stopped. Never send a
        // second interrupt. Retry only the authoritative, read-only confirmation.
        await link.rpc
          .request('turn/interrupt', { threadId: task.thread, turnId: task.turn })
          .catch(() => logger.warn('Codex interrupt reply unavailable; verifying turn history'));
        let confirmed = false;
        const deadline = Date.now() + 15000;
        for (let attempt = 0; attempt < 30 && Date.now() < deadline && valid(); attempt++) {
          await delay(500);
          noteDecision(task, t);
          if (t.quotaFailure) {
            await captureFailure();
            confirmed = true;
            break;
          }
          if (await confirmInterruption(link.rpc, task).catch(() => false)) {
            confirmed = true;
            break;
          }
        }
        check(
          confirmed &&
            valid() &&
            t.turnId === task.turn &&
            (task.waiting || task.quotaFailure || syncInterruptedCommands(task, t)),
        );
        save(log);
      }
      await link.index.sync();
      stage = 'idle verification';
      const idle = () => valid() && link.index.complete && !activity(link).length;
      // Status events can trail the confirmed turn history.
      for (let i = 0; i < 10 && valid() && !idle(); i++) await delay(200);
      check(idle());
      const denied = log.tasks.some((t) => t.quotaFailure);
      if (!target) {
        for (const task of log.tasks) {
          const live = link.index.tasks.get(task.thread);
          if (live && fingerprint(live.cwd) === task.project)
            this.labels.set(task.project, live.summary().project);
        }
      }
      this.rememberIdleQuestions(link);
      this.remind(log.tasks.filter((t) => t.waiting || !t.safe));
      log.tasks = log.tasks.filter((t) => !t.waiting && t.safe);
      for (const task of log.tasks) {
        const live = link.index.tasks.get(task.thread);
        if (live) check(syncInterruptedCommands(task, live));
      }
      save(log);
      if (this.desktop.connection()?.sample?.quota.workspaceLimitReached || denied)
        rememberDenial(active, fresh);
      stage = 'desktop shutdown';
      await managed.stop(idle);
      // The interrupted turns are confirmed and only our own desktop was stopped.
      // A lingering helper or an empty pool can now be retried without interrupting again.
      if (!target) return this.park(log, 10000);
      try {
        await waitForShutdown(authorized);
      } catch {
        logger.warn('Codex rotation waiting for process shutdown');
        return this.park(log, 10000);
      }
    } catch {
      logger.warn('Codex rotation stopped during ' + stage);
      if (read()?.phase === 'stopping') this.review(log);
      else throw Error('Desktop changed before interruption');
      return;
    } finally {
      release();
    }
    await this.finishSwitch(log, link.install, active, target, gen);
  }

  private async finishSwitch(
    log: Journal,
    install: Link['install'],
    active: CodexAccountRecord,
    target: CodexAccountRecord,
    gen: number,
  ) {
    const authorized = () => this.authorized(gen, target);
    let switched = false;
    try {
      if (!authorized()) return this.park(log, 10000);
      this.report('switching');
      log.target = fingerprint(preferenceKey(target));
      if (active.id !== target.id) {
        log.phase = 'switching';
        log.transaction = randomUUID();
        save(log);
        const result = await CodexService.switchManagedAccount(
          active.id,
          target.id,
          log.transaction,
        );
        if (result.code === 'external_process' && !(await readPendingCodexActivation())) {
          logger.warn('Codex rotation deferred by another process');
          return this.park(log, 10000);
        }
        check(result.code === 'completed');
        switched = true;
      }
      const committed = await store.getActiveAccount();
      check(committed && preferenceKey(committed) === preferenceKey(target));
      log.phase = 'opening';
      save(log);
      check(authorized());
      const opened = await this.open(target, install, log.instance);
      check(authorized());
      await this.restore(opened.link, opened.active, log, gen);
    } catch {
      logger.warn('Codex rotation verification failed during ' + log.phase);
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
            wrong.install.launcher !== install.launcher ||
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
        } else if (!(await this.desktop.safeToRollback(install))) return;
        await waitForShutdown();
        // An excluded account is never an automatic destination, even on rollback.
        if (!this.authorized(gen, active)) return;
        const reversed = await CodexService.switchManagedAccount(
          target.id,
          active.id,
          randomUUID(),
        );
        if (reversed.code !== 'completed') return;
        this.report('rollback', true);
      }
    }
  }
}
