import { randomBytes, createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fingerprint } from '../codex/desktop/recovery';
import type { sharedDesktop } from '../codex/desktop/service';
import { telegramEvents, type TelegramPrefs } from '../types/telegram';
import { TelegramFault, maxFile, type BotApi, type Update } from './api';
import type { TelegramText } from './text';
import { reserved } from './menu';
import { fits, join, styled, type Message } from './format';
import { overview, watched, type Tracking } from './reports';
import {
  control,
  history,
  listChats,
  snapshot,
  startChat,
  type Chat,
  type Operation,
} from './conversations';
import { capture, createProject, folder, listFiles, projectFile, receiveFile } from './transfers';
import { conversationTitles } from '../codex/desktop/tasks';
import { listProjects, type Project } from './projects';
import { sessionState } from './sessions';

type Link = NonNullable<ReturnType<typeof sharedDesktop.connection>>;
type Run = () => Promise<void>;
type Input = NonNullable<Update['message']>;
type Choice = [string, Run];
type Handler = {
  id: number;
  created: number;
  index: Link['index'];
  user: string;
  run: (m?: Input) => Promise<void>;
};
type Context = {
  bot: number;
  owner: number;
  api: BotApi;
  prefs: TelegramPrefs;
  tracking: Tracking;
  save: () => void;
  unfollow: (key?: string) => void;
  words: () => TelegramText;
  send: (m: Message) => Promise<number>;
  write: (index: Link['index'], run: (valid: () => boolean) => Promise<void>) => Promise<boolean>;
  mark: (link: Link) => void;
  follow: (chat: Chat, turn: string, reply: number, user: string) => void;
};
const short = (s: string, n = 56) => Array.from(s.replace(/\s+/g, ' ')).slice(0, n).join('');
const ttl = 300000;
function localized(w: TelegramText, tr: string, en: string) {
  return w.locale === 'tr' ? tr : en;
}
export class Panel {
  private actions = new Map<string, Handler>();
  constructor(private ctx: Context) {}
  prune() {
    for (const [id, h] of this.actions) if (Date.now() - h.created >= ttl) this.actions.delete(id);
    while (this.actions.size > 512) this.actions.delete(this.actions.keys().next().value!);
  }
  matches(u: Update) {
    return (
      u.callback_query?.data?.startsWith('qp.') ||
      this.actions.has('m' + u.message?.reply_to_message?.message_id)
    );
  }
  async handle(
    u: Update,
    link: Link,
    user: string,
    current: () => boolean,
    command?: 'panel' | 'projeler' | 'rapor',
  ) {
    const ctx = this.ctx,
      w = ctx.words();
    this.prune();
    const view = new View(ctx, link, user, current, this.actions);
    try {
      if (command === 'panel') return await view.home();
      if (command === 'projeler') return await view.projects();
      if (command === 'rapor') return await view.reports();
      const m = u.message,
        cb = u.callback_query,
        target = cb?.message ?? m?.reply_to_message;
      if (
        !target ||
        target.from?.id !== ctx.bot ||
        !target.from.is_bot ||
        target.chat.id !== ctx.owner
      )
        return;
      const key = cb?.data ?? 'm' + target.message_id;
      const h = this.actions.get(key);
      if (
        !h ||
        h.id !== target.message_id ||
        h.index !== link.index ||
        h.user !== user ||
        !current()
      ) {
        if (current())
          await ctx.send({
            ...styled(w.stale),
            buttons: [{ text: w.menu, callback_data: 'qw:menu' }],
          });
        return;
      }
      if (
        m &&
        (Math.abs(Date.now() - m.date * 1000) >= 60000 ||
          m.date * 1000 < h.created - 1000 ||
          reserved.test(m.text?.trim() ?? ''))
      )
        return;
      this.actions.delete(key);
      await h.run(m);
    } catch (error) {
      if (error instanceof Error && error.message === 'Project changed') {
        if (current())
          await ctx.send({
            ...styled(
              localized(
                w,
                'Proje veya klasör değişti. Mesaj gönderilmedi. Projeyi tekrar seç.',
                'The project or folder changed. No message was sent. Select the project again.',
              ),
            ),
            buttons: [{ text: w.projects, callback_data: 'qw:projeler' }],
          });
        return;
      }
      const file =
        error instanceof Error &&
        ['Unavailable path', 'Invalid attachment', 'File changed'].includes(error.message);
      const reason = file
        ? localized(
            w,
            'Dosya aktarılamadı. Proje klasörünü, dosya adını ve 10 MB sınırını kontrol edin.',
            'Check project folder, filename and the 10 MB limit.',
          )
        : error instanceof Error && error.message === 'Capture unavailable'
          ? localized(
              w,
              'Ekran görüntüsü alınamadı. Bilgisayarda ekran paylaşım iznini kontrol edin.',
              'Check screen sharing permissions on the computer.',
            )
          : localized(
              w,
              'Proje durumunu yenileyin. İşlemi tekrarlamadan önce son mesajı kontrol edin.',
              'Refresh the project and check the last message before retrying.',
            );
      if (current())
        await ctx.send({
          ...join('\n', styled(w.check), reason),
          buttons: [
            { text: w.panel, callback_data: 'qw:panel' },
            { text: w.menu, callback_data: 'qw:menu' },
          ],
        });
    }
  }
}

class View {
  constructor(
    private c: Context,
    private link: Link,
    private user: string,
    private current: () => boolean,
    private actions: Map<string, Handler>,
    private readonly selected?: Project,
  ) {}
  private get w() {
    return this.c.words();
  }
  private lang(tr: string, en: string) {
    return this.w.locale === 'tr' ? tr : en;
  }
  private check() {
    if (!this.current()) throw Error('Disconnected');
  }
  private source?: number;
  private async show(
    text: string,
    choices: Choice[] = [],
    input?: (message: Input) => Promise<void>,
    links: NonNullable<Message['buttons']> = [],
  ) {
    this.check();
    const buttons = choices.map(([text]) => ({
      text,
      callback_data: 'qp.' + randomBytes(16).toString('hex'),
    }));
    if (!input) buttons.push(...links, { text: this.w.menu, callback_data: 'qw:menu' });
    const [head, ...body] = text.split('\n');
    const content = { ...join('\n', styled(head), body.join('\n')), buttons, forceReply: !!input };
    // Only replace our own navigation card. Keep decisions, prompts and results intact.
    let id: number | undefined;
    if (this.source && !input && fits(content)) {
      try {
        await this.c.api.editMessage(this.c.owner, this.source, content);
        id = this.source;
        for (const [key, value] of this.actions) if (value.id === id) this.actions.delete(key);
      } catch (e) {
        if (!(e instanceof TelegramFault) || e.kind !== 'rejected') throw e;
      }
    }
    id ??= await this.c.send(content);
    this.check();
    const common = { id, created: Date.now(), index: this.link.index, user: this.user };
    buttons.slice(0, choices.length).forEach((button, i) =>
      this.actions.set(button.callback_data, {
        ...common,
        run: async () => {
          this.source = id;
          try {
            await choices[i][1]();
          } finally {
            this.source = undefined;
          }
        },
      }),
    );
    if (input)
      this.actions.set('m' + id, {
        ...common,
        run: async (m) => {
          if (m) await input(m);
        },
      });
  }
  private async ask(text: string, run: (text: string, id: number) => Promise<void>) {
    await this.show(
      text +
        '\n' +
        this.lang(
          '5 dakika içinde bu mesaja yanıt ver.',
          'Reply to this message within 5 minutes.',
        ),
      [],
      async (m) => {
        const value = m.text?.trim();
        if (!value) throw Error('Missing input');
        await run(value, m.message_id);
      },
    );
  }
  private confirm(text: string, run: Run) {
    return this.show(text, [
      [this.lang('Onayla', 'Confirm'), run],
      [this.lang('Vazgeç', 'Cancel'), () => this.home()],
    ]);
  }
  private async write(action: (valid: () => boolean) => Promise<void>) {
    this.check();
    if (!(await this.c.write(this.link.index, action))) throw Error('State changed');
  }
  private get tasks() {
    return [...this.link.index.tasks.values()];
  }
  async home() {
    const c = this.c,
      w = this.w;
    const options: Choice[] = [
      [w.projects, () => this.projects()],
      [w.reports, () => this.reports()],
      [w.reload, () => this.home()],
    ];
    if (c.prefs.screen)
      options.push([
        this.lang('📸 Ekran görüntüsü', '📸 Screenshot'),
        () =>
          this.confirm(
            this.lang(
              'Ana ekranın tamamı bu sohbete gönderilecek. Diğer uygulamalardaki özel bilgiler de görünebilir.',
              'Send the whole primary display here? Other apps may contain private data.',
            ),
            async () => {
              const data = await capture();
              this.check();
              await c.api.upload(c.owner, 'screen.png', data, c.prefs.quiet);
              await this.show(this.lang('✅ Ekran görüntüsü gönderildi.', '✅ Screenshot sent.'));
            },
          ),
      ]);
    await this.show(overview(this.tasks, w, c.tracking), options, undefined, [
      { text: w.status, callback_data: 'qw:status' },
      { text: w.sessions, callback_data: 'qw:oturumlar' },
      { text: w.accounts, callback_data: 'qw:hesaplar' },
    ]);
  }
  async reports() {
    const c = this.c,
      p = c.tracking;
    const label = this.lang('Rapor', 'Report'),
      stall = this.lang('Hareketsizlik', 'Inactivity');
    const opts: Choice[] = [];
    for (const key of ['interval', 'stall'] as const) {
      const title = key === 'interval' ? label : stall;
      const duration = (n: number) =>
        n ? n + this.lang(' dk', ' min') : this.lang('Kapalı', 'Off');
      opts.push([
        title + ' · ' + duration(p[key]),
        async () => {
          const intervals: Choice[] = [];
          for (const n of [0, 15, 30, 60, 120] as const) {
            intervals.push([
              (p[key] === n ? '✓ ' : '') + duration(n),
              async () => {
                p[key] = n;
                if (key === 'interval') p.next = Date.now() + n * 60000;
                c.save();
                await this.reports();
              },
            ]);
          }
          intervals.push([this.w.reports, () => this.reports()]);
          await this.show(
            title +
              '\n' +
              (key === 'interval'
                ? this.lang(
                    'İlerleme raporu ne sıklıkta gelsin?',
                    'How often should reports arrive?',
                  )
                : this.lang(
                    'Ne kadar süre etkinlik görülmezse uyaralım?',
                    'When should we alert you about inactivity?',
                  )),
            intervals,
          );
        },
      ]);
    }
    if (p.projects.length)
      opts.push(
        [this.lang('⭐ Takip edilenler', '⭐ Following'), () => this.folders(true)],
        [
          this.lang('Takibi temizle', 'Clear tracking'),
          () =>
            this.confirm(
              this.lang('Tüm proje takiplerini kaldır?', 'Remove all follows?'),
              async () => {
                p.projects = [];
                c.unfollow();
                c.save();
                await this.reports();
              },
            ),
        ],
      );
    opts.push([
      this.lang('Bildirimleri yönet', 'Manage notifications'),
      () => this.notifications(),
    ]);
    if (c.prefs.events.length !== 8 || !p.interval || !p.stall)
      opts.unshift([
        this.lang('⚡ Uzaktan takip kur', '⚡ Quick setup'),
        () =>
          this.confirm(
            this.lang(
              'Tüm bildirimler açılsın mı?\nHer 60 dakikada bir rapor ve 30 dakika etkinlik görülmezse uyarı alırsın. Yıldızlı projelerin varsa raporlar onları kapsar.',
              'Enable all notifications? Hourly reports and 30-minute inactivity alerts cover starred projects, or all connected projects if none are starred.',
            ),
            async () => {
              c.prefs.events = [...telegramEvents];
              p.interval = 60;
              p.stall = 30;
              p.next = Date.now() + 3600000;
              c.save();
              await this.reports();
            },
          ),
      ]);
    opts.push([this.w.projects, () => this.projects()]);
    await this.show(
      [
        this.w.reports,
        this.lang(
          'Proje seçmezsen raporlar bağlı tüm işleri kapsar.',
          'Without a selection, reports cover all connected tasks.',
        ),
        '⭐ ' +
          p.projects.length +
          ' · ' +
          this.lang('Bildirimler', 'Notifications') +
          ' ' +
          c.prefs.events.length +
          '/8',
      ].join('\n'),
      opts,
    );
  }
  private async notifications() {
    const { prefs, save } = this.c;
    const opts: Choice[] = telegramEvents.map((e) => {
      const active = prefs.events.includes(e);
      return [
        (active ? '✓ ' : '○ ') + this.w[e],
        async () => {
          prefs.events = prefs.events.filter((k) => k !== e);
          if (!active) prefs.events.push(e);
          save();
          await this.notifications();
        },
      ];
    });
    opts.push(
      [
        this.lang('Tüm bildirimleri aç', 'Enable all notifications'),
        async () => {
          prefs.events = [...telegramEvents];
          save();
          await this.notifications();
        },
      ],
      [this.w.reports, () => this.reports()],
    );
    await this.show(
      this.lang('Bildirimler · ', 'Notifications · ') +
        prefs.events.length +
        '/8\n' +
        this.lang(
          '✓ Açık    ○ Kapalı\nTüm bağlı projelerde değiştirmek için bir satıra dokun.',
          '✓ On    ○ Off\nTap a row to change it across all connected projects.',
        ),
      opts,
    );
  }
  private forProject(selected?: Project) {
    const view = new View(this.c, this.link, this.user, this.current, this.actions, selected);
    view.source = this.source;
    return view;
  }
  async projects(cursors: (string | undefined)[] = [undefined]) {
    const page = await listProjects(this.link.rpc, cursors.at(-1)).catch(() => undefined);
    if (!page || (!page.data.length && cursors.length === 1))
      return this.folders(false, 0, undefined, undefined, !page);
    const opts: Choice[] = page.data.map((p, i) => {
      const star = p.roots.some((r) => watched(this.c.tracking, r.path));
      const same = page.data.some((q) => q.id !== p.id && q.name === p.name);
      const label = (star ? '⭐ ' : '') + (same ? i + 1 + '. ' : '') + p.name;
      return [short(label), () => this.chooseRoot(p)];
    });
    if (cursors.length > 1)
      opts.push([this.w.previousPage, () => this.projects(cursors.slice(0, -1))]);
    const next = page.nextCursor;
    if (next && !cursors.includes(next))
      opts.push([this.w.nextPage, () => this.projects([...cursors, next])]);
    opts.push([
      this.lang('📂 Klasörler ve diğer konuşmalar', '📂 Folders and other conversations'),
      () => this.folders(),
    ]);
    if (this.c.tracking.projects.length)
      opts.push(['⭐ ' + this.lang('Takip ettiklerim', 'Following'), () => this.folders(true)]);
    opts.push([this.w.reload, () => this.projects()]);
    await this.show(
      this.w.projects +
        ' · Codex' +
        (next || cursors.length > 1 ? ' · ' + cursors.length : '') +
        '\n' +
        this.lang(
          'Yeni konuşma başlatmak veya geçmişi görmek için bir proje seç.',
          'Select a project to start a conversation or view history.',
        ),
      opts,
    );
  }
  private async chooseRoot(project: Project, offset = 0) {
    const view = this.forProject(project);
    const dirs = [...new Set(project.roots.map((r) => r.path))];
    if (dirs.length === 1) return view.project(dirs[0]);
    const opts: Choice[] = dirs
      .slice(offset, offset + 8)
      .map((cwd, i) => [
        offset + i + 1 + '. ' + short(path.basename(cwd)),
        () => view.project(cwd),
      ]);
    if (offset) opts.push([this.w.previousPage, () => this.chooseRoot(project, offset - 8)]);
    if (offset + 8 < dirs.length)
      opts.push([this.w.nextPage, () => this.chooseRoot(project, offset + 8)]);
    opts.push([this.w.projects, () => this.projects()]);
    await this.show(
      [
        '📁 ' + short(project.name),
        dirs.length
          ? this.lang('Çalışma klasörünü seç.', 'Choose a working folder.')
          : this.lang(
              'Bu projenin çalışma klasörü yok. Codex’te klasör ekleyin.',
              'Add a working folder in Codex first.',
            ),
        ...dirs.slice(offset, offset + 8).map((d, i) => offset + i + 1 + '. ' + d),
      ].join('\n'),
      opts,
    );
  }
  private async folders(
    only = false,
    offset = 0,
    previous?: string[],
    cursor?: string,
    unavailable = false,
  ): Promise<void> {
    if (this.selected)
      return this.forProject().folders(only, offset, previous, cursor, unavailable);
    const c = this.c,
      p = c.tracking,
      root = c.prefs.projectRoot;
    let dirs = previous;
    if (!dirs) {
      const all = new Set(this.tasks.map((t) => t.cwd));
      if (root) {
        const top = await folder(root).catch(() => undefined);
        if (top)
          for (const f of await fs.readdir(top, { withFileTypes: true })) {
            if (f.isDirectory() && !f.name.startsWith('.')) all.add(path.join(top, f.name));
          }
      }
      const page = await listChats(this.link.rpc, cursor).catch(() => undefined);
      for (const chat of page?.data ?? []) all.add(chat.cwd);
      cursor = page?.cursor;
      dirs = [...all]
        .filter((d) => !only || watched(p, d))
        .sort((a, b) => Number(watched(p, b)) - Number(watched(p, a)));
    }
    const opts: Choice[] = dirs
      .slice(offset, offset + 8)
      .map((d) => [
        (watched(p, d) ? '⭐ ' : '') +
          short(
            path.basename(d) +
              (dirs?.some((other) => other !== d && path.basename(other) === path.basename(d))
                ? ' · ' + path.basename(path.dirname(d))
                : ''),
          ),
        () => this.project(d),
      ]);
    if (offset > 0)
      opts.push([this.w.previousPage, () => this.folders(only, offset - 8, dirs, cursor)]);
    if (offset + 8 < dirs.length)
      opts.push([this.w.nextPage, () => this.folders(only, offset + 8, dirs, cursor)]);
    else if (cursor)
      opts.push([
        this.lang('Daha eski projeler', 'Older projects'),
        () => this.folders(only, 0, undefined, cursor),
      ]);
    if (!only && p.projects.length)
      opts.push(['⭐ ' + this.lang('Takip ettiklerim', 'Following'), () => this.folders(true)]);
    if (root)
      opts.push([
        this.lang('＋ Yeni proje', '＋ New project'),
        () =>
          this.ask(this.lang('Yeni klasör adı', 'New folder name'), async (name) => {
            let dir = '';
            await this.write(async () => {
              dir = await createProject(root, name);
            });
            await this.project(dir);
          }),
      ]);
    opts.push([this.lang('📁 Codex projeleri', '📁 Codex projects'), () => this.projects()]);
    await this.show(
      this.w.projects +
        ' · ' +
        dirs.length +
        (only ? ' ⭐' : '') +
        '\n' +
        this.lang(
          'Konuşmalar, takip ve dosyalar için klasör seç.',
          'Select a folder for chats, tracking and files.',
        ) +
        (unavailable
          ? '\n' +
            this.lang(
              'Codex proje listesi alınamadı. Yeniden denemek için Codex projelerine dokun.',
              'Project list unavailable. Tap Codex projects to retry.',
            )
          : ''),
      opts,
    );
  }
  private async project(cwd: string, cursor?: string, offset = 0, folderHistory = false) {
    const c = this.c,
      p = c.tracking,
      root = c.prefs.projectRoot;
    const selected = this.selected;
    const page = await listChats(
      this.link.rpc,
      cursor,
      cwd,
      folderHistory ? undefined : selected?.id,
    ).catch(() => undefined);
    const chats = new Map<string, Chat>();
    if (!cursor && (!selected || folderHistory))
      for (const t of this.tasks) if (t.cwd === cwd) chats.set(t.threadId, { id: t.threadId, cwd });
    for (const t of page?.data ?? []) chats.set(t.id, t);
    const opts: Choice[] = [];
    const visible = [...chats.values()];
    for (const chat of visible.slice(offset, offset + 8)) {
      const t = this.link.index.tasks.get(chat.id);
      opts.push([
        short(
          (t ? sessionState(t, this.w) : '💬') +
            ' · ' +
            (chat.name ||
              (t && conversationTitles.get(t)) ||
              this.lang('Konuşma ', 'Chat ') + (offset + opts.length + 1)),
        ),
        () => this.chat(chat),
      ]);
    }
    if (offset)
      opts.push([this.w.previousPage, () => this.project(cwd, cursor, offset - 8, folderHistory)]);
    if (offset + 8 < visible.length)
      opts.push([this.w.nextPage, () => this.project(cwd, cursor, offset + 8, folderHistory)]);
    else if (page?.cursor)
      opts.push([this.w.nextPage, () => this.project(cwd, page.cursor, 0, folderHistory)]);
    if (folderHistory) {
      opts.push([this.lang('‹ Projeye dön', '‹ Back to project'), () => this.project(cwd)]);
      await this.show(
        [
          this.lang('📂 Klasör geçmişi', '📂 Folder history'),
          cwd,
          this.lang(
            'Bu klasörü kullanan tüm projelerin erişilebilir konuşmaları.',
            'Accessible conversations from all projects using this folder.',
          ),
          !visible.length && !page?.cursor
            ? this.lang('Gösterilecek konuşma yok.', 'No conversations to show.')
            : '',
        ]
          .filter(Boolean)
          .join('\n'),
        opts,
      );
      return;
    }
    const follows = watched(p, cwd);
    opts.push(
      [
        this.lang('＋ Yeni konuşma', '＋ New conversation'),
        () =>
          this.ask(
            (selected ? short(selected.name) + '\n' : '') +
              cwd +
              '\n' +
              this.lang('İlk mesajını yaz.', 'Write your first message.'),
            async (text, id) => {
              await this.write(async (valid) => {
                const { thread, turn } = await startChat(this.link.rpc, cwd, text, valid, selected);
                if (valid()) c.follow(thread, turn, id, this.user);
              });
              await this.show(
                (selected ? '📁 ' + short(selected.name) + '\n' : '') + this.w.queued,
                [[this.w.projects, () => this.projects()]],
              );
            },
          ),
      ],
      [
        follows ? this.lang('Takibi bırak', 'Unfollow') : this.lang('⭐ Takip et', '⭐ Follow'),
        async () => {
          const key = fingerprint(cwd);
          p.projects = p.projects.filter((k) => k !== key);
          if (!follows) p.projects.push(key);
          else c.unfollow(key);
          c.save();
          await this.project(cwd);
        },
      ],
    );
    if (root && (await folder(root, cwd).catch(() => false))) {
      opts.push(
        [
          this.lang('📥 Projeye yükle', '📥 Upload to project'),
          () =>
            this.show(
              cwd +
                '\n' +
                this.lang(
                  'Yanıt olarak bir dosya veya fotoğraf gönder (10 MB).',
                  'Reply with one file or photo (10 MB).',
                ),
              [],
              async (m) => {
                const f = m.document ?? m.photo?.at(-1);
                if (!f || !f.file_size || f.file_size > maxFile) throw Error('Invalid attachment');
                const data = await c.api.download(f.file_id);
                this.check();
                const saved = await receiveFile(root, cwd, f.file_name ?? 'photo.jpg', data);
                await this.show('✅ ' + saved);
              },
            ),
        ],
        [this.lang('📤 Dosya al', '📤 Get file'), () => this.files(root, cwd)],
      );
    }
    if (selected)
      opts.push([
        this.lang('📂 Klasör geçmişi', '📂 Folder history'),
        () => this.project(cwd, undefined, 0, true),
      ]);
    if (selected && selected.roots.length > 1)
      opts.push([this.lang('Klasör değiştir', 'Change folder'), () => this.chooseRoot(selected)]);
    opts.push([this.w.projects, () => this.projects()]);
    await this.show(
      '📁 ' +
        (selected ? short(selected.name) : path.basename(cwd)) +
        '\n' +
        cwd +
        (!cursor && !visible.length
          ? '\n\n' +
            (page
              ? this.lang(
                  'Henüz konuşma yok. Yeni konuşma ile başlayabilirsin.',
                  'No conversations yet. Choose New conversation to start.',
                )
              : this.lang('Konuşma geçmişi alınamadı.', 'Conversation history unavailable.'))
          : '') +
        '\n\n' +
        this.lang(
          '⭐ Takip, bu klasördeki tüm projelerin gözlenen tur sonuçlarını ve seçili raporları gönderir.',
          '⭐ Following covers observed turns and selected reports for all projects using this folder.',
        ),
      opts,
    );
  }
  private async files(root: string, cwd: string, sub = '', offset = 0) {
    const entries = await listFiles(root, cwd, sub);
    const choices: Choice[] = entries.slice(offset, offset + 8).map((e) => {
      const next = path.join(sub, e.name);
      return e.isDirectory()
        ? ['📁 ' + short(e.name), () => this.files(root, cwd, next)]
        : ['📄 ' + short(e.name), () => this.share(root, cwd, next)];
    });
    if (offset) choices.push([this.w.previousPage, () => this.files(root, cwd, sub, offset - 8)]);
    if (offset + 8 < entries.length)
      choices.push([this.w.nextPage, () => this.files(root, cwd, sub, offset + 8)]);
    if (sub)
      choices.push([
        this.lang('‹ Üst klasör', '‹ Parent folder'),
        () => this.files(root, cwd, path.dirname(sub) === '.' ? '' : path.dirname(sub)),
      ]);
    choices.push(
      [
        this.lang('Dosya yolunu yaz', 'Enter path'),
        () =>
          this.ask(this.lang('Projeye göre dosya yolu', 'Path relative to the project'), (name) =>
            this.share(root, cwd, name),
          ),
      ],
      ['‹ ' + short(path.basename(cwd)), () => this.project(cwd)],
    );
    await this.show(
      '📁 ' +
        path.join(path.basename(cwd), sub) +
        '\n' +
        this.lang('Gönderilecek dosyayı seç. Sınır 10 MB.', 'Choose a file to send. Limit 10 MB.'),
      choices,
    );
  }
  private async share(root: string, cwd: string, name: string) {
    const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');
    const file = await projectFile(root, cwd, name);
    const hash = digest(file.data);
    await this.confirm(
      '📁 ' +
        path.basename(cwd) +
        '\n' +
        name +
        ' · ' +
        Math.ceil(file.data.length / 1024) +
        ' KB\n' +
        this.lang('Bu dosyayı Telegram’a gönder?', 'Send this file to Telegram?'),
      async () => {
        const again = await projectFile(root, cwd, name);
        this.check();
        if (hash !== digest(again.data)) throw Error('File changed');
        await this.c.api.upload(this.c.owner, again.name, again.data, this.c.prefs.quiet);
        await this.show('✅ ' + again.name, [[this.w.projects, () => this.project(cwd)]]);
      },
    );
  }
  private async chat(chat: Chat) {
    const c = this.c,
      w = this.w;
    const before = await snapshot(this.link.rpc, chat);
    const { thread, last, goal } = before;
    const pending = before.waiting || !!this.link.index.tasks.get(chat.id)?.waiting;
    const title =
      '📁 ' +
      path.basename(chat.cwd) +
      '\n💬 ' +
      (thread.name || chat.name || this.lang('Konuşma', 'Conversation'));
    const run = async (op: Operation, text = '', reply = 0) => {
      await this.write(async (valid) => {
        const task = this.link.index.tasks.get(chat.id);
        if (task?.waiting || ((op === 'pause' || op === 'stop') && task && !task.canPause))
          throw Error('Pending work');
        const turn = await control(this.link.rpc, before, op, text, valid, () => c.mark(this.link));
        if (valid() && turn) c.follow(chat, turn, reply, this.user);
      });
      const results = {
        goal: this.lang('Hedef etkin', 'Goal active'),
        pause: this.lang('Görev duraklatıldı', 'Task paused'),
        stop: this.lang('Tur durduruldu', 'Turn stopped'),
        resume: this.lang('Görev sürdürüldü', 'Task resumed'),
        message: w.queued,
      };
      const actions: Choice[] = [
        [w.reload, () => this.chat(chat)],
        [this.w.projects, () => this.project(chat.cwd)],
      ];
      if (op === 'pause' && c.prefs.resume)
        actions.unshift([
          this.lang('▶ Sürdür', '▶ Resume'),
          async () => {
            const paused = await snapshot(this.link.rpc, chat);
            if (
              !last ||
              paused.last?.id !== last.id ||
              paused.last.status !== 'interrupted' ||
              paused.waiting
            )
              throw Error('State changed');
            await this.write(async (valid) => {
              const next = await control(
                this.link.rpc,
                paused,
                'resume',
                this.lang('Kaldığın yerden devam et.', 'Continue where you left off.'),
                valid,
                () => c.mark(this.link),
              );
              if (next && valid()) c.follow(chat, next, 0, this.user);
            });
            await this.show('✅ ' + results.resume + '\n' + title, [
              [w.reload, () => this.chat(chat)],
            ]);
          },
        ]);
      await this.show((op === 'message' ? '' : '✅ ') + results[op] + '\n' + title, actions);
    };
    const choices: Choice[] = [
      [this.lang('📜 Mesajlar ve işlemler', '📜 Messages and activity'), () => this.past(chat)],
      [w.reload, () => this.chat(chat)],
    ];
    if (!pending) {
      choices.push([
        this.lang('✍ Mesaj gönder', '✍ Send message'),
        () => this.ask(title, (text, id) => run('message', text, id)),
      ]);
      if (thread.status.type === 'active' && last?.status === 'inProgress') {
        choices.push(
          [
            this.lang('⏸ Duraklat', '⏸ Pause'),
            () =>
              this.confirm(
                title +
                  '\n' +
                  this.lang(
                    'Turu kesip daha sonra aynı konuşmada sürdür?',
                    'Interrupt this turn to resume later in the same chat?',
                  ),
                () => run('pause'),
              ),
          ],
          [
            this.lang('⏹ Durdur', '⏹ Stop'),
            () =>
              this.confirm(
                title +
                  '\n' +
                  this.lang(
                    'Çalışan turu sonlandır? Etkin hedef de duraklar.',
                    'End the running turn? Active goals will pause.',
                  ),
                () => run('stop'),
              ),
          ],
        );
      } else {
        if (!goal)
          choices.push([
            this.lang('🎯 Hedef belirle', '🎯 Set goal'),
            () =>
              this.ask(title, async (text) =>
                this.confirm(title + '\n🎯 ' + text, () => run('goal', text)),
              ),
          ]);
        if (
          c.prefs.resume &&
          (goal?.status === 'paused' || (!goal && last?.status === 'interrupted'))
        )
          choices.push([
            w.resume,
            () =>
              this.confirm(title + '\n' + w.resume, () =>
                run(
                  'resume',
                  this.lang('Kaldığın yerden devam et.', 'Continue where you left off.'),
                ),
              ),
          ]);
      }
    }
    const states: Record<string, string> = {
      active: w.active,
      paused: w.paused,
      complete: w.done,
      blocked: this.lang('Engellendi', 'Blocked'),
      usageLimited: this.lang('Kota doldu', 'Quota reached'),
      budgetLimited: this.lang('Bütçe doldu', 'Budget reached'),
      completed: w.done,
      inProgress: w.active,
      interrupted: w.paused,
      failed: w.error,
    };
    choices.push(['‹ ' + short(path.basename(chat.cwd)), () => this.project(chat.cwd)]);
    await this.show(
      [
        title,
        goal ? '🎯 ' + states[goal.status] + ' · ' + goal.objective : '',
        pending ? w.useCard : (states[last?.status] ?? w.idle),
      ]
        .filter(Boolean)
        .join('\n'),
      choices,
      undefined,
      pending ? [{ text: w.refresh, callback_data: 'qw:status' }] : [],
    );
  }
  private async past(chat: Chat, cursor?: string) {
    const page = await history(this.link.rpc, chat, cursor, this.w.locale);
    await this.pastPage(chat, page.text, page.cursor);
  }
  private async pastPage(chat: Chat, text: string, cursor?: string) {
    const options: Choice[] = [
      [this.w.reload, () => this.past(chat)],
      [this.lang('‹ Konuşmaya dön', '‹ Back to chat'), () => this.chat(chat)],
    ];
    let split = Math.max(0, text.length - 3400);
    if (split) {
      const line = text.indexOf('\n', split);
      if (line > split && line < split + 500) split = line + 1;
      else if (/[\uDC00-\uDFFF]/.test(text[split])) split--;
    }
    if (split)
      options.push([this.w.previousPage, () => this.pastPage(chat, text.slice(0, split), cursor)]);
    else if (cursor) options.push([this.w.previousPage, () => this.past(chat, cursor)]);
    await this.show(
      '📜 ' + short(chat.name || path.basename(chat.cwd)) + '\n\n' + (text.slice(split) || '—'),
      options,
    );
  }
}
