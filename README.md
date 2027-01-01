<p align="center">
  <img src="images/logo.svg" width="80" alt="">
</p>
<h1 align="center">QuotaWing</h1>
<p align="center">
  See your remaining Codex quota, compare accounts and switch from the system tray.
</p>
<p align="center">
  <strong>English</strong> · <a href="README.tr.md">Türkçe</a> &nbsp; | &nbsp;
  <a href="#install">Install</a> · <a href="#privacy-and-recovery">Privacy &amp; recovery</a> · <a href="CONTRIBUTING.md">Contribute</a>
</p>

![QuotaWing dashboard showing the active account, five-hour and weekly quotas, upcoming resets and a suggested account](docs/screenshots/overview-en.png)

**QuotaWing** is a desktop app for people who manage their own Codex accounts on one computer. Developed and distributed by [**Applyron**](https://applyron.com/urunler/quotawing/). Independent of OpenAI, with no affiliation or endorsement.

|                                               Compare accounts in dark mode                                                |                                                 Choose what runs automatically                                                  |
| :------------------------------------------------------------------------------------------------------------------------: | :-----------------------------------------------------------------------------------------------------------------------------: |
| [![Accounts with quota bars, filters and reset times](docs/screenshots/accounts-en.png)](docs/screenshots/accounts-en.png) | [![General settings with connection and recovery controls](docs/screenshots/settings-en.png)](docs/screenshots/settings-en.png) |

_Screenshots use sample accounts. Select an image to see it at full size._

## Install

Open [Releases](https://github.com/applyron/QuotaWing/releases/latest). Download the package for your system and its matching SHA256SUMS file. Check the hash before installing. These builds are unsigned.

**Settings → Advanced → Updates** defaults to desktop notifications. QuotaWing checks GitHub for a stable release at startup and every six hours without sending account or project data. Choose **Manual only** to stop scheduled checks or **Install automatically** to download and verify the package against GitHub’s SHA-256 digest. Automatic installation waits for the tray and for tracked tasks and approvals to finish. Manual installation can proceed during active tasks. Windows runs the per-user installer silently. Linux ZIP installations need a dedicated user-owned folder and `bsdtar` or `unzip`. The previous folder is kept alongside it. DEB updates open the system installer for approval.

| Platform    | Package | How to install                                                                                                                                                          |
| ----------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux x64   | DEB     | On Debian or Ubuntu, run `sudo apt install ./QuotaWing_*_linux_x64.deb` in a folder with one downloaded version.                                                        |
| Linux x64   | ZIP     | Extract into a dedicated folder, keep all files together and run `./quotawing`. Requires a compatible Linux desktop with glibc and Electron dependencies.               |
| Windows x64 | EXE     | Run the per-user installer, then open QuotaWing from Start. Windows support is experimental. The installer was checked under Wine, with native Windows testing pending. |

On Linux, run `sha256sum -c SHA256SUMS_linux_x64.txt --ignore-missing` and check that the file you downloaded reports OK. On Windows, compare `Get-FileHash .\QuotaWing_*_windows_x64_setup.exe` with the Windows checksum. A checksum from the same download location only checks integrity.

1. Install the [Codex CLI](https://developers.openai.com/codex/cli/) and make sure `codex --version` works. QuotaWing uses your system installation. Unlock your system credential store. Linux needs a working Secret Service provider.
2. Open **Accounts → Add Codex Account** and sign in. Review the account and workspace before activating it. Switching changes the local Codex session. Save ongoing work first.
3. Leave QuotaWing running. Eligible accounts refresh every five minutes. Connected sessions can report changes sooner. **Last used** records an observed quota drop. A missing reading or reset count means the service did not provide a usable value.

The **orange area of the tray icon** tracks the remaining five-hour quota, or the weekly quota on weekly-only plans. Gray can mean zero or unavailable data. Check the tooltip for details. Use **Ctrl+Shift+Space** for quick switching, **Ctrl+K** for commands and **Ctrl+Shift+F9** for privacy mode. If your desktop reserves a shortcut, use the tray menu.

## Desktop connection and automation

**Settings → General → ChatGPT and Codex connection** is enabled by default in packaged installs. It is experimental. On first launch QuotaWing can back up and adapt supported personal launchers. Open ChatGPT or Codex normally after setup. If already open, finish your work and fully reopen the app. Existing sessions without a compatible connection cannot be attached retroactively.

- **Linux** supports recognized ChatGPT layouts launched through `/usr/bin/chatgpt` or `/opt/chatgpt/chatgpt`. The terminal integration needs the personal launcher in `~/.local/bin` to take precedence. Other paths and shells may bypass it.
- **Windows** supports eligible personal desktop and Start menu shortcuts pointing directly to the recognized app without extra arguments. Shared terminal launching is Linux-only.
- **To undo**, turn the connection off before moving or uninstalling QuotaWing. This disables both automation options and restores managed launchers. Check manually edited shortcuts separately. Linux originals are kept beside replaced files under `.quotawing-original-*` until restored.

**Automatic switching** and **same-account recovery** are separate and off by default. When enabled, switching watches for 5% or less remaining in the five-hour window, or the weekly window on confirmed weekly-only plans. It needs fresh data and a verified, non-archived candidate with more than 10% left in each applicable window. Unknown quotas and unsafe operations can prevent a switch.

**Tasks awaiting a reply or approval** do not prevent other projects from switching. During a switch QuotaWing pauses these tasks and flags them for review. It never answers, grants approval or resumes them automatically. When the corresponding Telegram notification is enabled, a separate notice is sent. Previous buttons expire on switching. Review the request in ChatGPT.

In **Accounts**, open the account details, enable **Exclude from automatic switching** and choose **Save details**. The account stays visible and can be selected manually. At the threshold, switching continues with other eligible accounts.

Codex can report that workspace credits or usage have run out even when more than 5% remains. This also triggers switching. QuotaWing checks the latest turn and goal before resuming work that failed with a usage limit during the connected session. It leaves paused goals and unrelated errors alone. A denied workspace stays out of automatic selection until the next quota reset, when it must pass a fresh check.

An exhausted weekly quota also triggers switching. If no account qualifies at the threshold, QuotaWing saves resumable tasks, closes the managed ChatGPT and Codex session and checks quotas while it remains open. The original account can qualify again after a reset. The wait survives a QuotaWing restart. If account or task identity cannot be verified, automatic recovery stops. Check the account and interrupted tasks before clearing the recovery record in Settings → General.

> [!WARNING]
> Switching can interrupt a running command, reopen ChatGPT and try to resume work on a different account, including another team. All connected projects are in scope. Task history may cross workspace boundaries. Check unfinished commands for side effects before retrying. Recovery and uninterrupted execution are not guaranteed.

Check your [OpenAI terms](https://openai.com/policies/row-terms-of-use/), [European terms](https://openai.com/policies/eu-terms-of-use/) or [organization agreement](https://openai.com/policies/services-agreement/) before enabling automation. Restrictions on avoiding usage limits may apply to switching. Use only authorized accounts and workflows. Leave automation off if permission is unclear.

## Telegram · optional

In **Settings → Notifications → Telegram**, enter a dedicated bot token and select **Pair**. Send the displayed code to your own bot in a private chat within three minutes. Verify the chat with **Send test message**. The app polls while running. Use a bot without another listener or webhook.

Telegram is disconnected by default. Each alert starts with a status icon and a short heading. Task and project codes are hidden. Enabling details sends project names, questions, choices, commands, file paths and requested permissions to your paired chat. These may contain private information.

Use the buttons below each message to choose an option or make a decision. Long options and options with descriptions are numbered. Once sent, the receipt shows a short question excerpt and your button selection. The bot never echoes a typed reply. For questions that accept text, use **Reply** on that message. If status queries are enabled, tap **Refresh pending requests** or send `/status` to renew expired controls for requests still awaiting a response. Resuming paused goals is a separate setting. Replies and one-time decisions can affect real tasks across **all** connected accounts and projects.

**Start from your phone.** Send `/menu` to the paired chat. Enable status queries and detailed replies and turn privacy mode off. Keep the computer awake, QuotaWing running and Codex connected.

| Menu                              | Action                                                                                           |
| --------------------------------- | ------------------------------------------------------------------------------------------------ |
| Dashboard · `/panel`              | Review connected projects, pending decisions, recent activity types and available plan progress. |
| Task status · `/status`           | Find pending requests and renew expired controls.                                                |
| Projects · `/projeler`            | Choose a project, start a conversation, send a message or review history and operations.         |
| Codex sessions · `/oturumlar`     | Write to an open conversation or follow its result.                                              |
| Tracking and reports · `/rapor`   | Choose notifications, progress reports and inactivity intervals.                                 |
| Accounts and quotas · `/hesaplar` | See accounts and latest quota measurements.                                                      |

Confirm **Quick setup** for all eight notifications, hourly reports and an alert after 30 minutes of inactivity. Choose 15, 30, 60 or 120 minutes or disable each timer separately. Quiet commands can trigger an alert. Alerts rearm after observed activity.

**Follow** sends results of observed turns in that project directory across restarts and account switches. If any projects are starred, reports and inactivity alerts cover just those projects. General events such as questions and approvals still cover all connected projects.

**Start a session.** With status queries and detailed replies enabled, send `/projeler` in your paired private chat. If ChatGPT is closed, tap **Open ChatGPT** within one minute. Tap **Projects** again after it connects. The computer and QuotaWing must be running with desktop integration enabled. Remote launch is unavailable while waiting for quota or switching accounts.

Codex projects appear even without any conversations. Choose the project and, if it has multiple folders, the working folder. Tap **＋ New conversation** and reply to the prompt with the first message within five minutes. No projects folder setting is required. **Folders and other conversations** opens the previous list of chats and local folders.

**Manage a conversation.** The list includes unarchived conversations visible to the active account. **Messages and activity** shows prior turns and up to the last 2,000 characters of command output. Sensitive content may remain. **Stop** and **Pause** interrupt a running turn and pause its active goal. Enable the local resume option for a **Resume** shortcut after pausing. Without a goal, continuing starts a new turn in the same chat. Previous operations remain in effect. Answer pending decisions on their original cards. Use **Set goal** in an idle conversation without an existing goal.

**Files and screen.** Set an absolute projects folder in desktop Telegram settings to create projects and exchange files in subprojects. Supported documents and photos, up to 10 MB each, are saved under `Telegram` with unique names and never run automatically. Hidden paths and symbolic links are excluded. Enable screenshots separately on the desktop. Confirm each outgoing transfer carefully. The OS may require local screen-sharing approval.

**Accounts and quotas.** With privacy mode off and status queries and detailed replies enabled, `/hesaplar` lists saved account names, email addresses, plans and remaining five-hour and weekly quotas. The active account comes first. Browse ten accounts per page. **Reload** reads the latest QuotaWing measurements, even while Codex is closed. Old measurements show **Outdated** and missing limits show **No data**.

**Send a session message.** Enable status queries and detailed replies in Telegram settings. With privacy mode off, send `/oturumlar` in your paired private chat. Select a project and conversation. Selecting an active session subscribes you to its final answer. To send an instruction, use **Reply** on the selection prompt within five minutes. Use **Reply in this chat** on a result when available, or select the session again.

Your message steers the current turn or starts a turn in an idle conversation. Conversations set aside during a switch are listed when their latest turn can be verified. Use the original approval controls for commands, permissions and file changes. While Codex is closed waiting for quota, the list is read-only. The bot sends only the followed turn’s final text, which may contain sensitive information. Each message includes the project and available conversation title. Long answers arrive in numbered parts. If delivery stops, the bot retries from the first part Telegram has not confirmed. Disconnecting or disabling status queries or details clears subscriptions.

[Bot chats](https://core.telegram.org/bots/faq) are not end-to-end encrypted. Protect your Telegram account and never share bot tokens or pairing codes. **Disconnect** stops polling. **Delete data** removes the local token and preferences. If exposed, revoke the token through [BotFather](https://t.me/BotFather). Remove earlier messages separately in Telegram.

## Privacy and recovery

- **Local data.** Account credentials are encrypted in `~/.quotawing/codex.db` using a key protected by the system vault. Labels, usage history, settings and logs may remain readable. Protect the entire profile, including `~/.config/quotawing` on Linux or `%APPDATA%\QuotaWing` on Windows, and Codex's own `auth.json`. Privacy mode masks account details and limits Telegram to summaries.
- **Back up.** Under **Settings → Data → Create backup**, choose a password of at least 12 characters. Keep the verified `.cax` archive and password separately. It includes sessions, labels, order and priorities. App preferences, history and the bot token stay out. Scheduled backups run while the app is open.
- **Restore.** Unlock the vault, choose **Preview backup**, check the counts and select **Add missing accounts** within two minutes. Existing records and the active session are preserved. Sign in again if a session expired. Lost passwords cannot be recovered. If the vault is unavailable, restore access before changing any data.
- **Remove.** Disconnect integrations, then choose **Settings → Removal → Prepare for removal**. Keeping data is the default. Only choose permanent deletion after checking your backup. Uninstall the package or remove the extracted ZIP folder. Manage exported backups separately.

## License

[MIT](LICENSE) for QuotaWing code and original artwork. [Public Sans](src/assets/fonts/OFL.txt) and [Manrope](src/assets/fonts/Manrope-OFL.txt) retain their font licenses. Packages include third-party notices in `resources/THIRD_PARTY_NOTICES.txt` alongside separate Electron and Chromium notices. The software license does not grant rights to third-party services.
