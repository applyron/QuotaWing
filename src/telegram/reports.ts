import { z } from 'zod';
import { conversationTitles, type DesktopTask } from '../codex/desktop/tasks';
import { fingerprint } from '../codex/desktop/recovery';
import { sessionState } from './sessions';
import type { TelegramText } from './text';

const minutes = z.union([
  z.literal(0),
  z.literal(15),
  z.literal(30),
  z.literal(60),
  z.literal(120),
]);
export const tracking = z.object({
  projects: z.array(z.string().length(64)).default([]),
  interval: minutes.default(0),
  stall: minutes.default(0),
  next: z.int().nonnegative().default(0),
});
export type Tracking = z.infer<typeof tracking>;
export function watched(p: Tracking, cwd: string) {
  return p.projects.includes(fingerprint(cwd));
}
export function activity(task: DesktopTask, w: TelegramText) {
  const tr = w.locale === 'tr';
  const kind: Record<string, string> = {
    commandExecution: tr ? 'Komut' : 'Command',
    fileChange: tr ? 'Dosya' : 'File',
    agentMessage: tr ? 'Yanıt' : 'Reply',
    mcpToolCall: tr ? 'Araç' : 'Tool',
    webSearch: tr ? 'Arama' : 'Search',
    plan: tr ? 'Plan' : 'Plan',
  };
  const { progress, phase } = task.summary();
  return [
    sessionState(task, w),
    progress && progress.done + '/' + progress.total,
    phase === 'running' && task.lastKind && kind[task.lastKind],
  ]
    .filter(Boolean)
    .join(' · ');
}
export function overview(tasks: DesktopTask[], w: TelegramText, p: Tracking) {
  const tr = w.locale === 'tr';
  const grouped = new Map<string, string[]>();
  for (const t of [...tasks].sort(
    (a, b) =>
      Number(b.waiting) - Number(a.waiting) ||
      Number(b.status.type === 'active') - Number(a.status.type === 'active'),
  )) {
    const group = grouped.get(t.cwd) ?? [];
    group.push([activity(t, w), conversationTitles.get(t)].filter(Boolean).join(' · '));
    grouped.set(t.cwd, group);
  }
  const waiting = tasks.filter((t) => t.waiting).length,
    running = tasks.filter((t) => t.summary().phase === 'running').length;
  const lines = [
    w.panel,
    tr
      ? grouped.size + ' proje · ' + tasks.length + ' konuşma'
      : grouped.size + ' projects · ' + tasks.length + ' chats',
    tr
      ? running + ' çalışıyor · ' + waiting + ' karar bekliyor'
      : running + ' running · ' + waiting + ' need a decision',
  ];
  for (const [cwd, items] of grouped) {
    const line =
      (watched(p, cwd) ? '⭐ ' : '📁 ') +
      cwd.split(/[\\/]/).at(-1)?.replace(/\s+/g, ' ').slice(0, 80) +
      '\n' +
      items.join('\n');
    if (lines.join('\n').length + line.length > 3850) {
      lines.push('… /projeler');
      break;
    }
    lines.push('', line);
  }
  if (!tasks.length) lines.push(w.empty);
  return lines.join('\n');
}
export class Reports {
  private alerted = new WeakMap<DesktopTask, number>();
  constructor(readonly prefs: Tracking) {}
  async tick(
    tasks: DesktopTask[],
    w: TelegramText,
    save: () => void,
    send: (text: string) => Promise<void>,
    now = Date.now(),
  ) {
    const p = this.prefs;
    const selected = tasks.filter((t) => !p.projects.length || watched(p, t.cwd));
    const silent = selected.filter(
      (t) =>
        p.stall &&
        t.summary().phase === 'running' &&
        t.operation === 'inProgress' &&
        now - t.lastActivity >= p.stall * 60000 &&
        this.alerted.get(t) !== t.lastActivity,
    );
    if (silent.length) {
      const ids = silent.map((t) => t.lastActivity);
      await send(
        '⚠️ ' +
          p.stall +
          (w.locale === 'tr'
            ? ' dakikadır yeni etkinlik görülmedi.'
            : ' min without observed activity.') +
          '\n' +
          overview(silent, w, p),
      );
      silent.forEach((t, i) => this.alerted.set(t, ids[i]));
    }
    if (p.interval && now >= p.next && selected.length) {
      await send(overview(selected, w, p));
      p.next = now + p.interval * 60000;
      save();
    }
  }
}
