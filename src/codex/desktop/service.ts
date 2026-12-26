import { windowsShortcuts } from './windowsShortcuts';
import fs from 'node:fs';
import { DesktopQuota, type QuotaSink } from './quota';
import type { Scope } from './tasks';
import { detectWindows, windowsDesktops, windowsDirectory, windowsEndpoint } from './windows';
import { getCodexCliExecutablePath } from '../../utils/paths';
import { getCodexHomePath } from '../codexAuth';
import { managedInstance } from './managed';
import {
  processInfo,
  detectDesktop,
  runningDesktops,
  runtimeDirectory,
  type Installation,
} from './linux';
import { installLaunchers, linuxLocations, uninstallLaunchers } from './integration';
import { findEndpoint, launchDesktop, prepareRelay } from './launch';
import { DesktopConnection, SessionIndex, readScope } from './session';
import type { AutomationStatus, DesktopState } from '../../types/desktop';

export type RecoveredTurn = {
  thread: string;
  project: string;
  turn: string;
  next: string;
  source: string;
  target: string;
};
export class SharedDesktop {
  private readonly quota = new DesktopQuota((...args) => this.onQuota(...args));
  onQuota: QuotaSink = async () => {};
  async hasRecentQuota(matches: (scope: Scope) => boolean) {
    if (this.connecting) await this.connecting;
    const index = this.index;
    if (!index || !matches(index.scope)) return false;
    if (this.quota.nextRead <= Date.now()) await this.refresh();
    await this.quota.settled();
    return (
      this.index === index &&
      matches(index.scope) &&
      !!this.quota.current &&
      Date.now() - this.quota.current.lastUpdatedAt < 90000
    );
  }
  private state: DesktopState = 'disabled';
  private installation: Installation | null = null;
  private prepared = '';
  private setupIssue = false;
  private integrate = false;
  configureLaunchers(enabled: boolean) {
    this.integrate = enabled;
    this.prepared = '';
    this.setupIssue = false;
    if (!enabled && process.platform === 'win32')
      windowsShortcuts(windowsDirectory(getCodexHomePath()));
    if (!enabled && process.platform === 'linux') uninstallLaunchers(linuxLocations());
  }
  private socket?: DesktopConnection;
  private index?: SessionIndex;
  private connecting?: Promise<void>;
  private timer?: NodeJS.Timeout;
  private instance = '';
  private identityRevision = 0;
  private quotaSignals = 0;
  private generation = 0;
  private launchUntil = 0;
  private launchedPid?: number;
  private requiredLauncher?: string;
  idleInstallation() {
    return this.state === 'ready' && !this.socket && !this.connecting ? this.installation : null;
  }
  async reopen(launcher: string) {
    this.launchedPid = undefined;
    this.requiredLauncher = launcher;
    try {
      await this.launch();
    } finally {
      this.requiredLauncher = undefined;
    }
    return this.launchedPid;
  }
  // Only a launcher child from this transaction may be closed on failed verification.
  recoveryConnection(pid: number) {
    if (
      !this.socket ||
      !this.installation ||
      pid !== this.launchedPid ||
      !this.instance.startsWith(pid + '/')
    )
      return null;
    return { instance: this.instance, rpc: this.socket, install: this.installation };
  }
  async safeToRollback(install: Installation) {
    const pid = this.launchedPid;
    const desktops =
      process.platform === 'win32'
        ? await windowsDesktops(install.desktop)
        : runningDesktops(install.desktop);
    if (!desktops.length)
      return !this.socket && (!pid || process.platform !== 'linux' || !processInfo(pid));
    if (!pid || desktops.length !== 1 || desktops[0] !== pid || this.state !== 'unverified')
      return false;
    const session = this.recoveryConnection(pid);
    if (!session || session.install.launcher !== install.launcher) return false;
    const child = managedInstance(
      { account: '', workspace: '', instance: session.instance },
      install,
    );
    const release = child.freeze();
    try {
      const page = await session.rpc.request('thread/loaded/list', { limit: 1 });
      if (
        !page ||
        typeof page !== 'object' ||
        !('data' in page) ||
        !Array.isArray(page.data) ||
        page.data.length ||
        ('nextCursor' in page && page.nextCursor)
      )
        return false;
      await child.stop(
        () => this.state === 'unverified' && this.recoveryConnection(pid)?.rpc === session.rpc,
      );
      return true;
    } finally {
      release();
    }
  }
  private wake = false;
  private recheck = 0;

  automation?: import('./automation').DesktopAutomation;
  automationStatus?: () => AutomationStatus;
  onActivity?: () => void;
  onRecovered?: (change: RecoveredTurn) => void;
  connection() {
    if (this.state !== 'connected' || !this.index || !this.socket || !this.installation)
      return null;
    return {
      rpc: this.socket,
      index: this.index,
      install: this.installation,
      sample: this.quota.current,
    };
  }
  waitingCount() {
    return this.state === 'connected' ? (this.index?.summary().waiting ?? 0) : 0;
  }
  summary() {
    const counts = this.index?.summary() ?? { active: 0, waiting: 0, loaded: 0 };
    return {
      state: this.state,
      setupIssue: this.setupIssue,
      automation: this.automationStatus?.(),
      tasks:
        this.state === 'connected' && this.index
          ? Array.from(this.index.tasks.values(), (task) => task.summary())
          : [],
      version: this.installation?.version ?? null,
      ...counts,
    };
  }

  setEnabled(enabled: boolean) {
    if (enabled === (this.state !== 'disabled')) return;
    this.generation++;
    this.disconnect();
    this.installation = null;
    this.recheck = 0;
    this.launchUntil = 0;
    this.state = enabled ? 'checking' : 'disabled';
    if (enabled) this.refresh();
  }
  private disconnect() {
    this.quota.clear();
    clearTimeout(this.timer);
    this.index?.close();
    this.index = undefined;
    const conn = this.socket;
    this.socket = undefined;
    this.instance = '';
    conn?.close();
  }
  private schedule(ms: number) {
    clearTimeout(this.timer);
    if (this.state !== 'disabled') this.timer = setTimeout(() => this.refresh(), ms);
  }
  resume() {
    if (this.state === 'disabled') return;
    this.generation++;
    this.disconnect();
    this.state = 'checking';
    this.refresh();
  }
  private refresh(launch = false) {
    if (this.state === 'disabled') return;
    if (this.connecting) {
      this.wake = true;
      return this.connecting;
    }
    const generation = this.generation;
    this.connecting = this.inspect(generation, launch)
      .catch(() => {
        if (generation !== this.generation) return;
        this.disconnect();
        this.state = 'failed';
      })
      .finally(() => {
        this.connecting = undefined;
        this.onActivity?.();
        this.schedule(
          this.wake
            ? 100
            : this.state === 'starting'
              ? 600
              : this.socket
                ? 5000
                : this.state === 'ready'
                  ? 1500
                  : 10000,
        );
        this.wake = false;
      });
    return this.connecting;
  }
  async launch() {
    if (this.state === 'disabled' || this.state === 'starting' || this.socket)
      return this.summary();
    if (this.connecting) await this.connecting;
    await this.refresh(true);
    return this.summary();
  }

  private async inspect(generation: number, launch: boolean) {
    if (this.socket && this.index) {
      if (this.quota.nextRead <= Date.now()) await this.verify(this.socket);
      await this.index?.sync();
      return;
    }
    if (this.socket) {
      if (this.quota.nextRead <= Date.now()) await this.verify(this.socket);
      return;
    }
    if (launch || Date.now() > this.recheck) {
      const install = await (process.platform === 'win32' ? detectWindows : detectDesktop)(
        getCodexCliExecutablePath(),
      );
      if (generation !== this.generation) return;
      this.installation = install;
      this.recheck = Date.now() + 60000;
    }
    const installation = this.installation;
    if (!installation) {
      this.state = 'unavailable';
      return;
    }
    const home = getCodexHomePath();
    const win = process.platform === 'win32';
    const dir = win ? windowsDirectory(home) : runtimeDirectory(home);
    if (this.integrate && this.prepared !== JSON.stringify(installation)) {
      try {
        prepareRelay(dir, installation);
        this.setupIssue = win
          ? !windowsShortcuts(dir, installation)
          : !installLaunchers(linuxLocations(), dir, installation, home, process.execPath);
      } catch {
        this.setupIssue = true;
      }
      this.prepared = JSON.stringify(installation);
    }
    const desktops = win
      ? await windowsDesktops(installation.desktop)
      : runningDesktops(installation.desktop);
    const resolveEndpoint = async () =>
      win
        ? windowsEndpoint(dir, installation, desktops)
        : findEndpoint(dir, installation, desktops);
    const endpoint = await resolveEndpoint();
    if (generation !== this.generation) return;
    if (!endpoint) {
      if (Date.now() < this.launchUntil) {
        this.state = 'starting';
        return;
      }
      if (desktops.length) {
        this.state = 'external';
        return;
      }
      this.state = 'ready';
      if (launch) {
        this.launchUntil = Date.now() + 20000;
        this.state = 'starting';
        if (this.requiredLauncher && installation.launcher !== this.requiredLauncher)
          throw Error('Launcher changed');
        this.launchedPid = await launchDesktop(dir, installation);
      }
      return;
    }
    this.launchUntil = 0;
    this.state = 'checking';
    const conn = new DesktopConnection(
      endpoint.address,
      (event) => {
        if (this.socket !== conn) return;
        if (event.method === 'account/rateLimits/updated') {
          this.quotaSignals++;
          if (this.index && this.quota.notify(this.index.scope, event.params, Date.now()))
            this.onActivity?.();
          return;
        }
        if (event.method === 'account/updated') {
          this.quota.clear();
          this.identityRevision++;
          this.index?.close();
          this.index = undefined;
          this.state = 'checking';
          if (this.connecting) this.wake = true;
          else this.schedule(100);
          return;
        }
        if (event.method === 'thread/started' || event.method === 'turn/started')
          this.schedule(100);
        if (
          event.method?.startsWith('turn/') ||
          event.method === 'item/started' ||
          event.method === 'item/completed' ||
          event.method === 'serverRequest/resolved' ||
          event.method?.startsWith('thread/goal/') ||
          event.method === 'thread/status/changed' ||
          event.id !== undefined
        )
          this.onActivity?.();
        this.index?.notify(event);
      },
      () => {
        if (this.socket !== conn) return;
        this.disconnect();
        this.state = 'checking';
        this.recheck = 0;
        this.schedule(800);
      },
      'token' in endpoint ? endpoint.token : undefined,
    );
    this.socket = conn;
    const actual = await conn.open(async () => {
      const fresh = await resolveEndpoint();
      return fresh?.address === endpoint.address && fresh.instance === endpoint.instance;
    });
    if (this.socket !== conn) return;
    if (fs.realpathSync(actual) !== fs.realpathSync(home)) throw Error('Profile mismatch');
    this.instance = endpoint.instance;
    await this.verify(conn);
  }
  private async verify(conn: DesktopConnection) {
    const revision = this.identityRevision;
    const version = this.quota.revision;
    const signals = this.quotaSignals;
    const at = Date.now();
    let raw: unknown;
    let scope: Scope | null;
    try {
      scope = await readScope(conn, this.instance, (data) => {
        raw = data;
      });
    } catch {
      if (this.socket === conn && revision === this.identityRevision) {
        this.quota.failed(Date.now());
        if (!this.index) this.state = 'unverified';
      }
      return;
    }
    if (this.socket !== conn || revision !== this.identityRevision) return;
    const prior = this.index?.scope;
    if (
      prior &&
      (!scope || prior.account !== scope.account || prior.workspace !== scope.workspace)
    ) {
      this.index?.close();
      this.index = undefined;
      this.quota.clear();
    }
    if (!scope) {
      this.state = 'unverified';
      this.quota.failed(Date.now());
      return;
    }
    this.quota.read(scope, raw, at, this.index ? version : this.quota.revision);
    if (this.index) return;
    if (signals !== this.quotaSignals) this.quota.recheckSoon(Date.now());
    const index = (this.index = new SessionIndex(conn, scope));
    await index.sync();
    if (this.index === index) this.state = 'connected';
  }
}
export const sharedDesktop = new SharedDesktop();
