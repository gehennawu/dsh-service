<div align="center">

[中文](./README.md)

# 🛠️ dsh-service

<p align="center">
  <strong>A service-control &amp; operations plugin for DeepSeek Harness (DSH) Web.</strong><br>
  <em>DeepSeek Harness (DSH) Web 服务控制与运维插件。</em>
</p>

[![Version](https://img.shields.io/badge/version-2.4.5-3b82f6.svg?style=flat-square)](package.json)
[![CI](https://img.shields.io/github/actions/workflow/status/gehennawu/dsh-service/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/gehennawu/dsh-service/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-10b981.svg?style=flat-square)](LICENSE)
[![DSH Compatibility](https://img.shields.io/badge/DSH-%E2%89%A50.2.0--rc.2-6366f1.svg?style=flat-square)](https://github.com/deepseek-ai/deepseek-harness)
[![Cordis](https://img.shields.io/badge/Cordis-v4.x-f59e0b.svg?style=flat-square)](https://cordis.moe/)
[![Platform](https://img.shields.io/badge/platform-DSH%20Web-ec4899.svg?style=flat-square)](https://github.com/gehennawu/dsh-service)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=flat-square)](https://github.com/gehennawu/dsh-service/issues)
[![Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com)

<p align="center">
  <a href="#-features">Features</a> •
  <a href="#-architecture">Architecture</a> •
  <a href="#-installation">Installation</a> •
  <a href="#-automatic-restart">Automatic restart</a> •
  <a href="#-platform-support">Platform support</a> •
  <a href="#-security-design">Security design</a> •
  <a href="#-faq">FAQ</a> •
  <a href="#-contributing">Contributing</a> •
  <a href="#-license">License</a>
</p>

---

</div>

A service-control and operations plugin for DSH Web: safe restart, version management and one-click upgrade, health diagnostics, model-usage statistics, quota lookup, model configuration, credential authorization, backup management, task notifications, skills management, session management, and file-permission maintenance.

Windows (experimental): open Health Diagnostics → Permissions & repair. Directory ACLs estimate access from the current account and groups, not a write test. Repair targets only `DSH_HOME/.credentials.yaml`, never the workspace tree. Save the original ACL (SDDL) before confirming. Repair disables inheritance and grants full control only to the current account, SYSTEM and Administrators. Review deny rules, unexpected owners, links and unreadable ACLs manually. Requires Windows PowerShell 5.1.

**[What's new in v2.4.0](https://github.com/gehennawu/dsh-service/releases/tag/v2.4.0)**

- Reorder and resize overview and quota cards. Compare token usage, share and call counts in separate columns. Quota periods and reset times also line up across accounts.
- Browse model usage by calendar year. View, download, archive or restore sessions directly from the list. On phones, session actions have their own row.
- **Before upgrading to DSH 0.4**, upgrade the plugin to v2.4.0 first. Then stop writes and snapshot `DSH_HOME`, external storage and linked plugins. Plugin backups do not replace a full snapshot.

![Overview](./screenshots/overview_en.png)

*Some screenshots show the previous layout. The workbench and navigation changed in v2.4.0.*

## 📑 Contents

- [🚀 Features](#-features)
  - [Version and updates](#version-and-updates) · [Safe restart](#safe-restart) · [Health diagnostics](#health-diagnostics) · [Model statistics](#model-statistics)
  - [Quota lookup](#quota-lookup) · [Model configuration](#model-configuration) · [Credential access](#credential-access) · [Backup management](#backup-management) · [Skills management](#skills-management) · [Subagent model](#subagent-model)
  - [Task notifications](#task-notifications) · [Session manager](#session-manager) · [Mobile adaptation](#mobile-adaptation) · [Model provider icons](#model-provider-icons) · [Right-Sidebar file editing](#right-sidebar-file-editing) · [External liveness probe](#external-liveness-probe)
- [🏗️ Architecture](#-architecture)
- [⚡ Installation](#-installation) · [🔄 Automatic restart](#-automatic-restart) · [🖥️ Platform support](#-platform-support)
- [🔒 Security design](#-security-design) · [❓ FAQ](#-faq) · [🤝 Contributing](#-contributing) · [📄 License](#-license)

## 🚀 Features

The Settings "Service Control" panel has a six-page navigation: **Overview · Model stats · Quota lookup · Model configuration · Maintenance · Configuration**; "Model configuration" contains Providers & models / Subagent routing, "Maintenance" aggregates six subpages — Health diagnostics · Sessions · Skills · Backups · Space cleanup · Restart (Health diagnostics is the default landing) — and "Configuration" aggregates Features · Task notifications · Alert rules · Settings Nav · Credential access. Restart, Quota lookup, and Sessions can each enable a **quick entry in the settings left navigation** (off by default; the Skills and Subagents sidebar entries were removed).

Under **Plugins → Plugin configuration**, host-level switches: **Health diagnostics, Model statistics, Quota lookup, Model configuration, Backup maintenance, Space management, Git commit activity, Task notifications, Skill manager, Subagent model, Main model quota fallback, Session manager, Mobile adaptation, Model provider icons, Right-Sidebar file editing, `/healthz` liveness endpoint** (all on by default except Mobile adaptation). All are live settings: disabling hides the UI, stops polling/subscriptions, and makes the host reject that capability; Overview and Restart stay available.

![Plugin configuration](./screenshots/plugin-config_en.png)

### Overview

The main panel defaults to a maximum width of 1320 px. On desktop, adjust it from 960 to 2560 px or reset it in the header. This preference stays in the current browser.

Overview uses one, two or three columns depending on available space. **Status & alerts** and **Version info** always occupy full rows. You can move them but cannot hide or resize them. On wide panels, the default layout pairs today’s model usage with storage and the 7-day usage trend with quick actions, each in a 2:1 split. Runtime and Git activity each fill a row. Recent errors and provider quotas are off by default.

Use the four-square **Customize cards** button to toggle optional cards and adjust their spans (up to three columns). Drag a card to preview its position, use the arrow keys on its handle, or press Esc to cancel a drag. Editing preserves empty space; browsing fills it. Existing custom layouts retain their order. Card preferences sync across devices via the host’s `dsh-service-config.json` and are included in plugin backups. The browser cache supplies the initial layout.

Four data widgets — **Today’s model usage**, **7-day usage trend**, **Storage overview** (reads saved scan history with a 7-day size trend without scanning disk), and **Git commit activity** (local Git branch history across registered workspaces, showing an annual heatmap and repo breakdown with year switching) — can be toggled from **Customize cards**; all four are on by default. Disabled widgets issue zero extra RPCs; once enabled, they auto-sync on Overview entry/return and include a manual **Refresh** action. Links jump to the corresponding pages without running repairs, scans, or backups. By default, Overview flags an empty backup directory, pending restore cleanup, or a gap of more than 30 days since the most recent backup file was modified. File times do not indicate the snapshot date of an imported archive.

- **Status summary**: Errors come first, followed by warnings and informational alerts. Expand the list to see more than the first three.
- **Process and runtime**: platform and Node version sit in a compact environment strip beside the heading above four aligned metric columns — RSS memory (client-side 10s polling sparkline with delta badge, keeping up to 30 in-memory samples with zero disk usage), session status (live vs. persisted share bar with jump link), live load (active agents vs. background jobs segmented bar), and uptime (elapsed time and start timestamp).
- **Versions**: icon tiles, borderless monospace version chips, borderless inline changelog toggles, borderless glowing status dot indicators, and an accented inline release-notes panel for both `dsh-service` and `DSH`.
- **Provider quotas and Quick actions**: **Provider quotas** is off by default and shares the Quota page’s snapshots and refresh cycle when enabled; **Quick actions** is on by default and links to enabled model, maintenance, and configuration subpages with dedicated icons — by default it contains Providers & models, Subagent routing, Sessions, Space cleanup and Backups, and its top-right `⋯` menu lets you toggle, reorder, or reset pinned subpages (persisted with the overview layout). Both cards still default to off in an existing customized layout when absent there; adjust them from **Customize cards**.
- **Data widgets (4 available; all on by default)**: toggle **Today’s model usage** (today's tokens, calls, cache hit rate, input/output/cache composition bar, and top 4 models today), **7-day usage trend** (7-day total, daily average, peak day, and 3-color stacked bar + trend line combo chart), **Storage overview** (data size, eligible cleanup, disk usage bar, and 7-day size trend), or **Git commit activity** (GitHub-style daily commit heatmap and per-repo breakdown across all authors and local branches, deduplicated by commit, excluding remote-tracking branches and tags, with click-to-filter repo rows) from **Customize cards**; each respects its feature toggle.
- **Recent errors (off by default)**: when enabled and 48-hour errors exist, shows a model vs. tool comparison bar and per-item proportional bars inside the collapsible lists. In the "all projects" view, identical `tool · code` entries (models: provider/model · code · status) merge into one row with summed counts and an "N projects" note; selecting a single project restores per-project rows.

#### How do I manage Overview alerts?

Open **Configuration → Alert rules** to filter by group, toggle alert types, adjust thresholds or restore defaults. Unlike the dashboard layout, alert preferences stay in this browser and do not sync across devices.

| Alert | Default trigger |
| --- | --- |
| Low disk space | Free space on the data volume falls below both 5 GiB and 10% of capacity. |
| Large backups | Backups exceed both 5 GiB and 10% of disk capacity. |
| Update connection failures | Two consecutive update checks fail due to network problems. Cached results do not count. |
| Authentication failures | Three consecutive authentication failures for the same provider within 15 minutes. |
| Quota or scheduled task failures | Three consecutive failed manual quota checks for the same provider, or three consecutive failures of the same active scheduled task. |

Click `⋯` on a non-error alert row and choose **Ignore this occurrence** to hide just this problem or **Disable this type** to hide the entire category. You can restore individual ignored alerts in **Alert rules**. **Errors cannot be disabled or ignored**. An inaccessible backup directory is one example.

### Maintenance and Configuration pages

![Maintenance page](./screenshots/maintenance_en.png)

![Configuration page](./screenshots/configuration_en.png)

- Maintenance groups Health diagnostics, Sessions, Skills, Backups, Space cleanup and Restart, remembering the latest subpage.
- Configuration groups feature switches, alert rules, notifications, credential access and settings-navigation tabs. Feature switches are presented in five groups (runtime and observation, models, maintenance, interaction, external capabilities) side by side on wide screens, with the write state shown (live or read-only) and save failures reported inline; Alert rules are grouped by versions and updates, backups and storage, models and quota, and service and plugins, with a group filter and per-group enabled counts — errors can never be turned off; Task notifications split into a browser-permission panel and the switch list, explain how to restore a denied permission and turn read-only while the feature is off; settings-navigation tabs support drag / arrow ordering and visibility controls with a live preview of the visible tabs. Service Control always remains visible.
- Navigation and quota-card preferences sync across devices through `$DSH_HOME/dsh-service-config.json`; feature sections do not affect one another.

### Version and updates

- Shows the current DSH and plugin versions, linking to GitHub Releases
- Automatically checks npm **stable + preview** (latest / next dist-tags)
- “Changelog” opens on the current version. Use the version buttons to browse up to eight releases, or click the available-update link to open the new release directly. Press Escape to close.
- One-click upgrade with automatic restart; when no process manager is detected, it confirms the consequences first, keeps running, and shows manual-restart instructions
- Between the upgrade landing and the process restart (common in a manual-launch environment) the version row reads "Installed X — restart to take effect" and the upgrade button is withdrawn; reopening the panel or refreshing the page keeps that state until the process is restarted

### Safe restart

![Safe restart](./screenshots/restart_en.png)

- Detects active agents, background jobs, and terminals before restart; lists them and requires explicit confirmation
- `/restart` also works in conversations; automatically refuses while work is running
- Probes the new process after restart and reloads the page; manual reload offered after 60 seconds. A restart triggered by `/restart` in a conversation reloads the same way: the page records the process identity at load time and compares `instanceId` on reconnect, reloading as soon as the new process is up
- Optional "Restart" entry in the settings left navigation (off by default), sharing the same confirmation flow as the "Maintenance → Restart" subpage
- A suspected manual terminal launch warns that nothing will bring the process back and gets a yellow caution in Health

### Health diagnostics

![Health diagnostics](./screenshots/health-diagnostics_en.png)

- View uptime, memory, sessions, active agents, background jobs, platform, architecture and Node version.
- Check session storage, workspace registry, backups, tar, file permissions, runtime and the usage index.
- **Usage index** reports indexed / failed sessions and update time. Partial failures do not block other sessions; disabling model statistics omits this check.
- **Notification permission** reports blocked or missing browser permission with recovery guidance; it does not affect overview status and is omitted when notifications are disabled.
- **Plugin health checks**: Starting with DSH `0.3.0-rc.1`, use the official Plugins page to check status. Overview still flags plugin load failures and version incompatibilities, but Health no longer lists individual plugins or offers reloads. On older or unrecognized versions it still lists failures and missing dependencies and allows reloading failed plugins after confirmation. Manually disabled plugins are excluded; disposed or unknown states are informational only.
- Permissions & repair provides deep scans and two-step permission repairs.
- Suspected manual launches warn of no restart assurance; missing backups are informational.
- Entry: Maintenance → Health diagnostics (the first subpage and the default landing); failures light the Maintenance tab ⚠ and the sub-tab ⚠.

### Model statistics

Projects with the same name are distinguished by directory suffix when available. Ranking bars and percentages both use all models in the selected project and period, even when the list is collapsed. The daily calendar shows one calendar year at a time, lets you switch between years with data, and shows active days and, when usage is nonzero, the peak day for the selected year.

The cards below the bar chart follow the project filter. The daily average divides the last seven complete days’ usage by seven, counting missing days as zero. The comparison shows “—” if the preceding seven days had zero usage. The third card defaults to month-to-date usage. Switch to today’s usage, cache hit rate, daily peak or top model. The browser remembers your choice. The monthly total includes today; the comparison uses an equal number of complete days in both months.

![Model statistics](./screenshots/model-usage_en.png)

- Input / output / cache token trends switch between 7-day, 14-day, 30-day and all-time windows (default: last 7 days; all time covers everything since the index was built), filtered by project. Top project tabs default to sorting by most recent recorded usage, collapsing projects beyond 5 behind a `+N` toggle. Hover for totals, successful model steps and cache hit rates.
- Per-model breakdowns switch between Today, Last 7 days and All time.
- A **daily usage heatmap** shows a full calendar year with year switching and horizontal scrolling, plus a weekday × hour view; both follow the project filter.
- **Indexed history is permanent**: deleting sessions or projects never subtracts usage. Deleted projects leave the filter but remain in overall totals.
- View model / tool errors from the last 48 hours; omitted when empty. In the "all projects" view identical errors merge into one row with a project-count note; single-project views keep per-project rows.
- Overview reads recent errors from the existing index without scanning sessions. Usage syncs when you open the statistics page, at local midnight or on return to the foreground while on that page. Manual refresh remains available. No idle polling.
- Steps without provider-reported tokens are excluded. Unreadable sessions retain stale cached data and are retried while other sessions continue; expand failure details, with new failures bringing the notice back.

### Quota lookup

![Quota lookup](./screenshots/quota-lookup_en.png)

- The toggle at the top right of each provider card pauses or resumes quota checks without removing the card or its settings. The adjacent “⋯” menu opens **Configuration** (credentials, adapter type, manual reset entries) or lets you **delete the quota card** after confirmation. Deleting leaves the model provider and credentials intact; you can add the card again through manual setup.
- Card **custom layout & width**: **Customize cards** on the quota page (shown with 2+ adapted cards) opens a compact sticky chip toolbar to toggle provider visibility (hiding only affects display, not querying). Each card supports dragging anywhere on the card to preview reordered layout live (Esc cancels; keyboard: focus handle + arrow keys), plus **1 col / 2 cols** width switching (at most two columns per row: 1-col cards sit side by side, 2-col cards fill the row; lone cards fill the row only outside edit mode, and expanding Configuration fills the row), move earlier/later, and quick hide controls. The layout is stored in the `quotaCards` section of `$DSH_HOME/dsh-service-config.json` (cross-device sync with local cache fallback, isolated from other sections)
- A **quota ring** in the conversation composer follows the current session's model provider and shows the tightest budget window (<80% green, ≥80% amber); clicking opens a detail panel that becomes a centered overlay on narrow screens
- Built-in adaptations:

| Provider | Data source |
| --- | --- |
| DeepSeek Platform | Official balance + peak/off-peak ribbon and countdown (peak = Mon–Fri 09:00–12:00 and 14:00–18:00 UTC+8, **excluding Chinese public holidays**; weekends and public holidays are off-peak all day) |
| Zhipu GLM Coding Plan | Official endpoint: 5-hour rolling / weekly / monthly MCP windows + peak/off-peak ribbon and countdown (peak = Mon–Fri 14:00–18:00 UTC+8) |
| OpenCode Go | `{baseURL}/usage` (built-in channel without an explicit baseURL uses the registry default `https://opencode.ai/zen/go/v1`) |
| OpenRouter | Credits used % |
| Kimi / SiliconFlow | CNY balance |
| Vercel AI Gateway | Official `GET /v1/credits` for the team's remaining USD balance (Gateway API key; lifetime spend is not a quota limit) |
| Poe | API-key query for remaining points (non-monetary; no currency gauge) |
| ClinePass | API-key query for 5-hour / weekly / monthly plan usage and reset times |
| StepFun Balance | Official `GET /v1/accounts` (API key, com/ai dual domains) |
| StepFun Step Plan | Console BFF subscription quota (Oasis-Token console session; 5-hour/weekly windows vs Credit pool auto-detected) |
| Xiaomi MiMo Token Plan | Console-origin plan quota (web session cookie) |
| Command Code (command-goat) | Official account quota plane `api.commandcode.ai/alpha/*` (same key reused: balance + period spend + plan + 5-hour/weekly windows) |
| CLIProxyAPI deployment | Official remaining quota of each OAuth upstream account |

- Credentials go into the DSH credential store (`$DSH_HOME/.credentials.yaml`, hot-effective): an API key, the CPA management key, the Xiaomi console cookie, or the StepFun Step Plan console token (Oasis-Token; the `Oasis-Webid` is derived from the token automatically — no manual entry). Official adapters such as Command Code send credentials only to an authorized quota target; a custom model address is not reused to query the official quota plane.
- **Dedicated quota credentials by default**: entering a credential on a card creates a provider-specific reference without overwriting the model inference key. Only an explicit shared-credential choice with a reviewed impact list changes the original; canceling changes nothing.
- **First use of an existing credential requires authorization**: credentials discovered in provider settings, the credential store or compatible environment variables are used for quota requests only after explicit user authorization. A grant binds purpose, credential reference, adapter and the effective HTTPS target (excluding query parameters). Changing any of them invalidates the old grant; switching back does not revive a revoked grant.
- **Credentials can be changed at any time**: every adapted card keeps a credential entry in its **Config** area — unconfigured rows show the per-channel wording, configured rows show "Edit credential (configured)", where the stored value can be overwritten (key rotation, another account, a typo) or cleared; the value is only ever sent with the save request and is never echoed back. Changing or clearing a shared credential first lists the affected channels known to the host and requires confirmation.
- Anti-rate-limit pacing: 60 s result cache, exponential backoff for transient network errors (30 s doubling, capped at 15 min); **deterministic failures switch to manual** — credential errors, 4xx, expired plans, management API disabled, unexpected response shapes and anything else only a config change can fix stop the automatic retries (the error line then reads "Auto-retry paused — retry manually"), and only a successful manual reconnect via the refresh button (5 s cooldown) returns the channel to automatic mode; querying is fully manual — a snapshot is fetched when you open the quota page, expand the ring, or hit refresh, and the client never arms a periodic poll (upstream throttling still lives entirely in the host)
- **CLIProxyAPI management-plane bans get their own notice**: five consecutive auth failures from one IP ban that IP for 30 minutes on the management plane; while banned the card reads "Temporarily banned by CLIProxyAPI" plus the upstream message (including the remaining time). That state offers no credential form (the key is fine) — wait for the ban to expire, or change the host's egress IP, then hit "Retry connection". The ban covers the management plane only; model inference through that CPA is unaffected
- CLIProxyAPI: when an account's live query fails, its last cached snapshot windows are shown with a "cached" badge; snapshot windows whose reset time has already passed (the window they described has ended) are dropped, avoiding the illusion of quota stuck on yesterday
- Failures state their real reason: cards and the ring show "error copy (HTTP status · failing endpoint · failing account · upstream message) · next automatic retry" — a wrong key, an unpaid balance, rate limiting, and a moved endpoint each read differently instead of one generic notice; an upstream 401/403 is classified as "credential rejected by upstream" and the card keeps its credential form available, and business error codes inside an HTTP 200 envelope are classified the same way (auth failure → credential rejected, expired plan → no active subscription, vendor-side failure → upstream service error) instead of being reported as "unexpected response format"; rows switched to manual mode end with "Auto-retry paused — retry manually" instead of a retry time
- API keys are resolved only inside the host process; the browser receives normalized window data only; unadapted providers are never requested. Authorization is checked before network requests; revocation clears related caches and blocks later requests, but cannot recall an already-sent request.

### Backup management

![Backup management](./screenshots/backup-management_en.png)


- **Visual backup overview & snapshot cards**: three KPI cards summarize total storage/average size, latest backup age with a 7-day freshness bar, and recorded DSH version distribution; snapshot cards highlight the latest archive and include relative size bars.
- Creates `.tar.gz` archives of sessions, configuration, and plugin-profile manifests; sessions are snapshotted through the persistence layer's stable-read seam (active-agent writes no longer fail creation), and creation shows one continuous phase progress bar with a 4-step stage tracker (copy / pack / verify / publish, step counter 1/4–4/4, real percentage during copy)
- **DSH version at backup time**: the archive filename carries the DSH version running when the backup was taken (`dsh-backup-YYYYMMDD-HHmmss-dsh0.1.7-rc.1.tar.gz`), and `meta/backup.json` inside the archive records the DSH version, plugin version, and creation time; both the panel row and the restore preflight show it, so you can tell which version a snapshot came from (restoring across a downgrade cannot read newer session formats). Archives written by older plugin versions have no version segment: they still list and restore normally, they simply show no version line, and import accepts filenames both with and without the segment
- Export download / import upload / delete (two-step confirmation); unlimited, never auto-pruned; imported archives must pass the same integrity inspection used by restore
- Creating and importing backups requires a backup filesystem that supports hard links and permits creating them. Publishing never overwrites an archive with the same name; if it cannot publish safely, it reports an error instead of falling back to a replace-on-rename operation.
- **Contents and space estimate**: on demand, review session data, global configuration, profile manifests and patches, and version metadata with a 4-segment stacked content breakdown bar and a temporary-space usage meter comparing estimated staging/archive needs against free disk space. Separate attachments, credential files, node_modules and the pnpm store are excluded. The estimate does not create a backup, reserve space or guarantee success.
- **Integrity inspection** validates gzip/tar structure, paths, and entry types and summarizes entry count, unpacked size, sessions, and config/profile counts in compact metric cards. Only `sessions`, the four allowlisted config files, profile `package.json` and `cordis.patch.yml` files, and `meta/backup.json` are accepted; traversal, links, special files, unknown content, corrupt archives, and invalid profile manifests are rejected
- **Restore preview**: displays a color-coded impact bar and count badges for removals, overwrites, additions, and retained items above the per-category file details after target mapping. Sessions are grouped by top-level entry; configuration and profiles are counted by file. Each action in each category lists up to 20 names. An overwrite means a planned write, not necessarily a change of contents.
- **Restore preflight** produces a single-use five-minute plan showing the full sessions replacement, config replacements/removals, and profile-manifest updates. Final commit rechecks the archive SHA-256 and current-target fingerprint; any drift rejects the restore
- **Cross-device / cross-platform restore**: every path inside an archive is relative and restore lands under the local `$DSH_HOME`, so a different DSH_HOME, username, or mount point makes no difference to import; `meta/backup.json` also records the source platform and architecture, and the preflight reports when the source system differs from the current one. The preflight additionally lists read-only notices (they never block a restore): paths past the classic Windows limit, paths differing only by case collapsing on this volume, and a sessions directory that is currently unwritable (in use or lacking permissions)
- **Target profile selection**: you choose which local profile the archive's `profiles/<name>` content restores into — candidates come from the profiles that actually exist here (the active one is marked), or you can keep the source name. A cross-name mapping does **not** overwrite the local profile's plugin manifest (`package.json`) by default; tick the box to overwrite it explicitly. The Profile configuration layer (`cordis.patch.yml`) is restored whenever the archive carries it
- Restore uses a transaction journal and rollback directory: sessions are replaced in full, config is made exact to the snapshot, and profiles update according to that mapping while keeping node_modules, credentials, and attachments. Managed runtimes restart automatically; manual launches receive hand-restart instructions. On Windows, if a target is in use while being read during preflight or before commit, restore stops and offers guidance. During restore, renames retry briefly if a file is in use; if they still fail, restore attempts a rollback.
- If a file lock or permission issue prevents cleanup after a successful restore, the backup page shows a pending-cleanup notice. Release the lock and refresh the page or restart DSH to retry. This does not roll back the restore or delete old directories without a transaction record.

### Space cleanup

System and project scans share one slot. Manual scans have a 5-minute timeout and scheduled scans a 10-minute timeout. Both can be cancelled; in-flight reads finish before the slot is released. Failed or incomplete scans do not replace the last complete system report. Scheduled scans use lower concurrency and defer while tasks, plugin installs, backups or restores are active, retrying every minute without carrying missed runs into the next period. File metadata is reused only within a scan. No separate system temp directory walk is performed. Cleanup still checks files afresh.

**Maintenance → Space cleanup** is unified into a single view with a target dropdown (**DSH system space** or **Project folder**) and one **Start scan** button. Opening the page loads the last saved system scan snapshot without running an automatic scan; switching targets or finishing cleanup never triggers an automatic scan either. Nothing is selected by default and no cleanup is scheduled.

- **Scheduled scans & history retention**: Off by default. Use the switch to choose a custom interval in minutes, hours or days (15 minutes to 30 days) and an optional next date and time in the browser’s local time zone. Changing the interval fills in the next date and time. Edit either field before confirming to save the values shown. Local times can shift with daylight saving. The schedule survives host restarts without catching up missed scans. The page can be closed. Scheduled scans never inspect project folders or delete files. Scans from the scheduler or another tab do not replace the displayed report. Choose **Load latest result** to switch without scanning. Keep 1–1,000 history summaries (default 100) or the last 1–365 days (up to 1,000 summaries), separately from the latest snapshot. Count-based retention shows an estimated total at capacity, including the latest snapshot, based on average local summary size. Folder details are trimmed at the 4 MiB file limit. Shortening retention removes excess summaries, not the original files.
- **DSH system space & history comparison**: A successful scan archives the previous snapshot; committing cleanup archives the pre-cleanup baseline. The overview shows logical/allocated size, estimated cleanable and remaining space, file counts and available capacity on the containing filesystem (not necessarily the whole NAS), deduplicating hard links. Click a donut segment to see its folders, or drill down through the treemap and ranking. Select any saved baseline to compare totals, cleanable space, file counts, categories and top-level folders. With at least two history entries, a line chart shows up to 30 previous scans and the current one. Select a historical point to switch the baseline while keeping the current scan fixed.
- **Compact cleanup list**: Placed directly below the treemap, eligible items (system residues, pnpm store cache, session cache and dshmarket caches) are sorted by size descending. Each row shows title, risk/source pills, a one-line summary and size, with long descriptions and paths tucked behind a **Details** toggle, plus a manual **Select low risk** shortcut. Select items, choose **Review cleanup**, check the estimates, then **Confirm cleanup** (previews expire after five minutes; deletion is irreversible).
- **Project folder**: Switch the target dropdown to **Project folder**, pick a registered local DSH workspace or subfolder (on the server/container, read-only), and run **Start scan**. The report shows overview metrics, the category donut, and the interactive space treemap with folder ranking. Scans can be cancelled and switching targets preserves existing reports.

- Eligible options include stale restore staging files, session projection caches, a retired model catalog snapshot, request image caches older than 24 hours, startup and plugin manager logs older than 30 days, and dshmarket catalog caches, legacy index copies and logs. Rebuilding caches may take time or require downloads.
- Old plugin versions can leave files in the pnpm store shared by profiles. Only a detected `$DSH_HOME/.pnpm-store/v11` is supported. After confirmation, `pnpm store prune` cleans the store rather than uninstalling individual plugins. Reinstalling or rolling back may require network access. Finish active tasks first and avoid concurrent package operations.
- Session logs, original attachments, backup archives, installed plugins, configuration and credentials are excluded. Docker image history is managed on the host; use `docker system df` there to inspect it.

#### Plugin storage ranking

System cleanup keeps **Plugin storage ranking** collapsed at the bottom (sortable by total or eligible size), omitting file-type and largest-file lists; charts do not grant deletion rights.

### Skills management

![Skills management](./screenshots/skill-manager_en.png)

- **Interactive overview charts & facet filtering**: three top cards summarize invocation status (auto / manual / disabled / invalid), AI notes coverage (annotated / pending / stale), and source-directory horizontal bars (with shadowed/read-only badges); click any status, note state, or source to filter alongside the name search with one-click reset, while the batch card shows a 3-color plan breakdown bar and percentage progress.
- Lists local skills in three sections — **auto-loaded / manual-only / fully disabled**. Bundled directories are read-only. Shadowing labels compare only scanned files; skills registered at runtime can also affect which version a session uses.
- Long lists show 30 skills at a time. Filtering searches all skills without expanding the list first.
- Two switches edit the SKILL.md frontmatter directly (`disable-model-invocation` / `user-invocable`); changes go live within ~200 ms
- Entries with legacy camelCase keys are dropped by the official parser: ⚠ warning + one-click canonical fix
- ✨ Fill with AI: pick a model to draft a description (follows the UI language), saved to a plugin sidecar index — **SKILL.md is never modified**; one-click batch fill runs in the host background and can be cancelled. Already-annotated skills are listed separately in the plan and are only overwritten after a "Confirm forced refill" second confirmation (annotating no longer blocks future batch fills forever); completion-log timestamps use your local timezone

### Model configuration

Manual model tests require confirmation and may incur charges. The page shows the current result, duration and any failure details without saving a test history.

![Model configuration](./screenshots/model-configuration_en.png)

- **Providers & models**: on desktop, the sidebar lists only built-in and custom providers. The right pane shows connection settings and models for the selected provider, restoring the last selection when available. Edit a model in a dialog using its row action. On narrow screens, select a provider to open its details.
- **Configuration write scope**: providers and models remain viewable when a shared home patch, a command-line override, or an unknown write target prevents saving. The workbench explains why before editing.
  - In read-only mode you can still look up and preview smart-fill suggestions, but cannot apply them. Desktop (`app.asar`) and source launches (`apps/cli`) are unverified. If the host's configuration layer modules cannot be resolved, the entire Providers & models workbench reports an unknown write target and stays read-only. Check the host installation and launch method rather than assuming the current profile is writable.
- **Add custom providers** with an ID, display name, protocol, address, API key and model IDs. Creation never probes the endpoint automatically.
- **Mixed-protocol notice**: when a catalog mixes protocols (such as pi-ai's `azure` since 0.2.1-alpha.3), the template picker and provider editor explain that a route-level protocol overrides every model on the route, preventing Chat Completions models from being pinned to the Responses protocol.
- **Provider editing** covers display name, address and credentials. Custom protocols are editable; built-in protocols are read-only. The ordinary interface does not expose advanced provider parameters; unshown headers, timeouts and cache settings remain untouched — use the native DSH model settings to change them.
- **Model discovery** supports manual IDs or explicit Fetch online, with search and batch selection for OpenAI-compatible and Anthropic model lists. Discovery failure never blocks manual entry; a returned list does not prove calls work. "Select all" only adds currently visible candidates; selections outside the current list are counted separately and can be removed in one action.
- **Batch management** keeps selections across searches. Each provider can hold up to 1,000 models. Enable, disable or delete up to 500 at a time. Review the deletion list before confirming; referenced models are skipped. If all models would be removed, choose replacements first. Saving replaces the list and resets individual model settings. Canceling leaves the original list intact. Undo requires a matching snapshot.
- **Model editing** covers ID, display name, context window, max output, image input and reasoning levels. Capacity accepts `256K` / `1M`. Reasoning levels are a single click; **wire value mappings live in a collapsed "Wire value mapping (advanced)" section** — checking a level prefills its own name and the actual protocol value can be corrected after expanding — with distinct states for inherited/undeclared, explicitly unsupported and custom mappings. IDs must be unique per provider, and disabled models must be enabled before renaming.
- **Immediate toggles** block new main-chat and subagent calls while retaining configuration and keys; running calls are not cancelled. **When a provider is referenced by the default model or subagents, disabling first lists the affected references for confirmation**; unreferenced providers still disable in one click, and enabling is always immediate. Unloading the plugin removes this policy.
- **Basic call tests may incur charges**. Every test first shows the fixed content, token ceiling, timeout and billing notice, and only calls after confirmation. Tests use saved models and report elapsed time and sanitized errors; they do not verify images, capacity or every reasoning level, and failures never roll back configuration.
- **Smart fill starts disabled**. It queries local pi-ai, modelparams.dev and OpenRouter metadata by model ID, without provider discovery, inference or automatic saving. Suggestions are per parameter; confirming Fill all changes only the draft and still requires Save.
- **Check reasoning levels against the API**: selectable levels differ from the effort selected for a call. Missing metadata does not mean unsupported; unconfigured values inherit or use API defaults. Manually supplied mappings require verification.
- **Deletion checks references** to the main-chat default, subagent primary and candidate-route models, blocking deletion when referenced. A custom provider cannot lose its final model.
- **Restore and credentials**: provider deletion snapshots configuration and keeps credential references, but revokes the old model authorization. Restore recovers configuration, never old key values or old grants. Recently deleted records can be removed individually after confirmation; removing a record prevents restoration from it but does not affect existing providers or credentials. Replacement defaults to an independent reference; shared replacement lists consumers known to the host and states that external consumers are unknown. After replacement, only the current provider is reauthorized by that confirmation; other providers must authorize separately.
- **Draft and concurrency protection**: failed saves retain drafts; after a dropped connection or host restart the action resets so it can be retried, leaving unsaved edits warns, and external changes prevent overwrite until reviewed again. Drafts do not persist across reloads.

### Credential access

Open **Service Control → Configuration → Credential access**. This page shows authorization metadata only: purpose, provider, credential reference and request target. It never shows secret values. Each authorization can be revoked individually; revocation immediately blocks later online requests under that grant in this plugin, but does not delete the DSH credential or affect normal model inference and other consumers of the same key. The next attempt asks for authorization again; requests already sent cannot be recalled.

- **Explicit first use**: when quota lookup finds an existing credential in provider settings, the DSH credential store or compatible environment variables, that purpose and request target must be authorized before any request is sent. Online model discovery likewise uses saved credentials only for the purpose and target the user confirmed. The prompt identifies the provider/adapter, credential reference, request target and purpose without asking for or echoing the saved value. Declining leaves configuration unchanged and never makes quota lookup retry with another candidate key. Entering a credential for a new model provider is user input; submitting it records the initial authorization for that target.
- **Bound to the target**: changing the purpose, credential reference, protocol/adapter or effective request target requires a new authorization. Renaming a provider or editing non-connection model settings keeps it; changing the address, path, query string or protocol, replacing a key, or restoring a deleted provider revokes the old grant, and switching back does not restore it. Model targets store only the HTTPS origin and a SHA-256 fingerprint of the path/query; grant metadata contains no plaintext path, query parameters or keys. The host performs the check and model discovery rechecks it after DNS resolution but before sending HTTPS, so a revocation in between prevents the request. Already-sent requests cannot be recalled.
- **Dedicated credentials by default**: new quota credentials use a dedicated reference instead of overwriting an inference key; replacing a model key also defaults to a separate reference. Updating a shared reference requires a separate confirmation that lists known consumers. External consumers of the same credential cannot be fully enumerated, and the UI states that limit. Changes or removal of shared credentials list affected providers and quota cards first; deleting a quota card or revoking an authorization does not implicitly delete a shared key.
- **Not process isolation**: the plugin runs inside the DSH host and can resolve plaintext credentials when making an authorized request. These grants limit when, where and which reference this plugin uses; they do not prevent malicious plugin code from reading credentials or change the permission indicators shown by the plugin market.

#### URL and credential safety

- Hosts without trackable configuration revisions remain view-only and refuse writes; configuration changes retain official DSH validation and atomic saving.
- Entering or saving an address never fetches it. Discovery uses the saved current-Profile address and requires public HTTPS on port 443, rejecting private addresses, IP literals and redirects, with timeout / size limits. Local or HTTP providers can still be saved with manual IDs.
- Keys pass over DSH-authenticated RPC into the DSH credential store, never echoed, logged or snapshotted. Model discovery and quota queries send credentials only after the host checks the authorized purpose, reference, protocol and target; metadata-site lookups never carry provider credentials. Users authorize custom addresses too, so "official endpoints only" is not a guarantee for a custom provider.

### Subagent model

![Subagent model](./screenshots/subagent-model_en.png)

- Three modes: **Default** (no override), **Follow main model** (the latest model actually used by the main chat), and **Custom**. Entry: Model configuration → Subagent routing.
- Explicit provider/model values in a delegation always take priority.
- Dispatch records distinguish routed, explicit, inherited and default model selections.
- Custom models with declared reasoning levels offer an effort selection; blank uses the target default. Models without declarations explain that selection is unavailable.
- **Mode switching preserves configuration**: custom model, effort and the candidate-route list remain saved when switching away and back.
- **Candidate routes** in Follow and Custom modes: one route is chosen at dispatch time by quota health first, then priority; routes that failed within the last 5 minutes are skipped, and native inheritance is used when none is available. Runtime route switching inside one subagent only exists on older DSH; newer hosts use recorded failures to improve the next dispatch.
- **Independent Agent preset** (0.2.1-alpha.3+ hosts): give every spawned subagent one independent preset (role and tools together); leave empty to follow the parent, explicit presets win, and only backends that support independent presets are affected.
- An optional composer line shows the models actually used by the session's subagents, including candidate-route hits and explicit routes. Records survive page reloads, not process restarts.
- Configuration lives at `$DSH_HOME/dsh-service-subagent-route.json`, with one-click reset.

### Main model quota fallback

On supported DSH versions, open the model menu beside the composer and choose **Main model quota fallback** → **Backup model**. Use the search field above the provider groups to pick a model. After saving, the settings show the backup model and its provider; reopening the picker shows a check mark beside the saved choice. Turn on fallback for this conversation to enable it. If the backup offers reasoning levels, the settings show the current level. Expand it to change the level or follow the model default. Turning it off preserves the backup model and its reasoning level. Selecting a backup does not immediately switch models or change the global default or subagent routing.

**Service Control → Models → Main model quota fallback** configures global opt-in, the backup model, and reasoning effort. Global opt-in applies to main conversations unless they opt out. New conversations and conversations after a global settings change show the global backup by default. A backup chosen afterward in a conversation applies only there, until the next global settings change. Use the conversation model menu to disable automatic fallback for that conversation only. Its backup model and reasoning effort are kept; global settings and other conversations are unchanged. When global opt-in is off, only conversations individually opted in still fall back. The master feature switch can pause all fallback.

After the main model reports exhausted quota and the turn ends, the plugin attempts to switch to the backup and continue once in the same conversation. If the continuation completes, the previous main model and its reasoning effort become that conversation’s backup without changing global settings. Manual switches and failed continuations do not swap the models. It does not take over for temporary rate limits, ongoing retries, active Goals, or when it cannot safely continue. Cross-provider fallback sends the conversation context required to continue to the backup provider.

### Task notifications

![Task notifications](./screenshots/task-notifications_en.png)

- Browser notification when a root session finishes its turn or any session needs approval / plan review / an answer; subagent completion is silent; clicking focuses the page
- Subagent approval / plan-review / question requests still notify
- Four independent toggles: master, task completion, approvals & questions, composer-bell visibility
- The composer bell toggles the master switch quickly; all toggles persist across reloads

### Mobile adaptation

![Mobile adaptation](./screenshots/mobile-adaptation_en.png)

- Off by default; enabled behavior applies only below a 1024px viewport, leaving desktop unaffected.
- Supports sidebar drawers, narrow-screen settings navigation and full-screen panels, with model selection, task menus and Agent Team dialogs adapted for phones.
- **Scroll immersion** hides the header and composer when scrolling down; scroll up, go to bottom or focus the composer to restore them. Streaming updates never trigger it.
- **Drawer gestures**: swipe right to open the sidebar, left to open the right sidebar, and reverse to close. Editor horizontal scrolling is unaffected.
- An up-arrow jumps through previous user messages, automatically loading earlier history as needed.
- Large conversation JSON responses are compressed, with safe-area and mobile input zoom handling.

### Session manager

![Session manager](./screenshots/session-manager_en.png)

- **Browse** running, cold and archived sessions with workspace, event count and size. Sort by time / title or group by project; Archived is the default view.
- **Visual overview**: a collapsible overview block at the top of the panel — metric tiles (sessions / live / archived / subagents / total size), a per-project donut and a per-month bar chart (zero months are skipped; older years collapse into year bars — click one to drill into that year by month). Click a segment, legend row or month bar to filter the list (click again to clear); the "Sessions" tile clears chart filters at once, while the "Archived" and "Subagents" tiles toggle their matching filters. Chart counts always reflect the full current scope, and chart filters clear automatically when the view or search changes.
- **List and toolbar**: below the overview — a single-choice scope segmented control (All / Archived / Deleted; arrow keys switch directly), sort, refresh (spins while in flight and ignores repeated clicks) and batch selection. The list has a column header — Session (title + status badge, workspace on the second line) | Size | Time | Actions. Each row carries direct icons: view (eye), download, and archive (box with lid); running sessions show a greyed-out archive placeholder, archived sessions turn the third icon into unarchive and add a red delete trash icon, and deleted records show a clear trash icon — actions are no longer collapsed into a three-dot "more" menu. The Deleted view has no size column.
- **Show more** reveals sessions and search results in batches of 50. Select all applies to the entire filtered list, including rows not yet displayed. Check the selection count before a batch action.
- **Details** offer paged Markdown transcripts and collapsible system / tool events; returning preserves list scroll position.
- **Subagents** can be filtered or selected in bulk; plain forks are not misclassified as subagents.
- **Export** complete official ZIPs individually or in batches, including subagents and attachments.
- **Archive and unarchive** non-running sessions individually or in batches. Archiving takes one click when the host can verify that it only hides the sessions. If Git worktree cleanup is possible or cannot be ruled out, the host shows the consequences for confirmation; one such session makes the whole batch require confirmation. Branches and commits remain, but ignored / skip-worktree / assume-unchanged content is not guaranteed to survive. Enable the official `retainOnArchive` setting first if the directory must remain. DSH ≥0.1.6 can restore session visibility, but **unarchiving does not restore removed worktrees or uncommitted files**; older hosts remain archive-only. Batch archiving shows an "Archiving k/N…" progress line while executing; the host runs a cheap batch-wide verification up front (header / title / archived-state changes void the whole plan) and re-reads each session's worktree risk right before its own archive (a changed risk voids only that session, which is never archived).
- **Content search** spans sessions with case-insensitive, whitespace-flexible matching; optionally restrict to archived sessions, jump into match context and navigate previous / next hits.
- **Delete**: Only archived sessions can be deleted, and running sessions are excluded. The confirmation lists IDs, titles, workspaces and sizes. Batch deletion shows progress during preparation and execution. The confirmation window starts when the full preview is ready. Each session is checked again before deletion; ineligible sessions are skipped and successful deletions update the official sidebar. If confirmation expires, request a new preview.
- **Deleted records** can be viewed and cleared individually or in bulk. They contain title / time only, no transcript, and cannot restore a session.
- Entry: Maintenance → Sessions; the optional settings-sidebar shortcut is off by default.

### Model provider icons

- Provider marks appear in model buttons, model lists and quota cards; unknown providers retain the official default icon.
- Covers common built-in pi-ai providers plus Ollama, vLLM, LM Studio, Perplexity, Cohere, Volcengine, Doubao, Hunyuan, StepFun, Cline and others.
- Custom names are recognized by prefixes / aliases such as `openrouter-f`, `zai-coding-cn`, `command-goat` and `cline-official`.
- Unknown names can use the adapter type **manually chosen** on the quota page. Name matches take priority; CLIProxyAPI icons require manual adaptation.
- Icons are bundled, work offline and never send provider names to third parties. Toggle under Plugin configuration → Interaction, on by default.
- Sources: [LobeHub Icons](https://github.com/lobehub/lobe-icons) (MIT) and [Simple Icons](https://github.com/simple-icons/simple-icons) (CC0). Brand marks belong to their owners.
- Relay gateways such as WorkBuddy2API have no brand assets of their own; their icon is the official mark of the upstream WorkBuddy product (the vector favicon of `workbuddy.cn`, bundled locally). Channel names `workbuddy2api-panel` / `workbuddy2api` / `workbuddy` all match.
- See the [icon catalog](docs/model-icons.html) for all marks and provider matching rules.

### Right-Sidebar file editing

- The official right-Sidebar preview header gains an **“Edit” button in its top-right corner** (next to the renderer name): one click enters editing — a monospaced editor with a dirty marker, `Ctrl/Cmd + S` saving, “Reload”, “Undo save”, and a one-click “Preview” back to the official renderer
- Two equivalent extra routes: the original **renderer dropdown**, and **right-click the tab → ⋯ menu → “Edit”** (the latter uses an official menu seat with no DOM injection at all, as the fallback if the header button ever stops working); while the editor tier is active the header button retracts itself
- **File links with a line number**: opening a preview from a numbered file link in a conversation carries that tab's line into Edit. Links without a line open normally. Manual scrolling and search matches aren't carried over, and navigation does not reload the file or discard drafts.
- **The official renderers keep their default status**: suffixes they own (`.md`, `.js`, …) still open as Markdown / code previews; only suffixes with no official renderer — the ones that used to fall back to plain text, such as `.txt`, `.log`, `.conf` — default to the editor. When the official preview is absent (older DSH), the whole block stays silent
- **Writes go through the session's own file service and sandbox policy**: the browser only sends a `dsh-resource://file/session/<session>/<path>` resource address, and the host resolves the session and workspace root itself — free-form paths are refused. Saving carries the version read earlier, so **a file changed by an Agent or another window is never overwritten silently**; you choose “Reload (discard edits)” or “Overwrite with mine”. Read-only sandbox sessions stay preview-only
- **Keep typing while saving**: a save response acknowledges only the submitted text; any newer typing stays in the editor as unsaved changes. The status distinguishes saving, unsaved changes, and saved. You can keep editing after a conflict, and overwrite uses the latest draft shown in the editor
- **Protect drafts before leaving**: the editor's own “Preview” and “Reload” buttons show an inline confirmation when changes are unsaved, with a cancel action to keep editing. “Undo save” also requires confirmation and retains its version guard rather than silently overwriting newer disk changes
- One 2 MiB cap per file (larger files are read-only); editing is unavailable when the session is inactive or the sandbox policy service is missing (the official preview remains available)
- Not in this first version: syntax highlighting, multi-cursor, find/replace (the plugin half has no bundler to borrow an editor component), and no unsaved-changes prompt when a tab closes
- The switch lives under Plugins → Plugin configuration → Interaction (on by default, live)

### External liveness probe

- `GET` / `HEAD /healthz` returns an empty 200; other methods return 405
- Suitable for Uptime Kuma, Docker, Kubernetes, and other external monitors

## 🏗️ Architecture

The plugin is a Cordis two-half structure: the **Host half (`index.js`)** owns all capabilities and data access, while the **Client half (`client.js`)** only renders UI in the browser; the two sides communicate over Typert JSON-RPC on a single-layer absolute path channel `/dsh-service`, with authentication handled by DSH Connection.

```mermaid
flowchart TB
    subgraph Client["🌐 Client browser half (client.js)"]
        UI["Settings : Service Control panel (six-page navigation + quick entries)<br/>quota ring · notification bell · mobile adaptation"]
    end

    subgraph Host["⚙️ Host half (index.js)"]
        RPC["DSH RPC · /dsh-service<br/>version / check-update / restart / quota / skills / backup"]
        SPAWN["Controlled spawn<br/>chmod / chown / npm upgrade"]
    end

    subgraph DSH["🚀 DSH core runtime (read-only consumption)"]
        CORE["agents · jobs · terminals · sessions<br/>sessionQuery · skills · credentials"]
        WEB["webServer routes<br/>GET/HEAD /healthz"]
    end

    subgraph OS["💾 Host machine & external"]
        PM["Process manager<br/>Docker / systemd / pm2"]
        FS["$DSH_HOME<br/>config / backups / credentials / skills index"]
        REG["npm registry"]
        QUOTA["Upstream quota APIs"]
    end

    UI -- "Typert JSON-RPC (DSH auth)" --> RPC
    RPC --> CORE
    RPC --> SPAWN
    RPC --> REG
    RPC --> QUOTA
    RPC -- "process.exit(42)" --> PM
    SPAWN --> FS
    MON["External monitors<br/>Uptime Kuma / Docker / K8s"] -- "GET /healthz" --> WEB
```

Key contracts:

- **DSH authentication**: maintenance uses native host RPC; backup downloads also require a valid single-use token
- **Restart = `process.exit(42)`**: the plugin only sends an exit signal; an external process manager brings it back — no manager, no restart guarantee
- **Zero input concatenation**: the browser side never supplies URLs, package names, commands, or paths; all commands go through a host-side whitelist
- **Credentials never leave the host**: API keys are resolved only inside the host process; the browser receives only normalized window data. Grants store only purpose, provider, reference and target metadata; the host checks them before network requests, and the management page never shows secret values

## ⚡ Installation

### Option 1: DSH plugin manager (graphical, recommended)

1. Open the **Plugins** page in the left sidebar.
2. Click the **+ Add plugin** button in the top-right corner.
3. In the dialog, fill in **one of the three** source forms (the same field accepts all three, and the hint below it follows what you type):
   - **npm package name (recommended)**: `@gehennawu/dsh-service@2.4.5` — **include the exact version** (written as `package@version`);
   - **GitHub repository URL**: `https://github.com/gehennawu/dsh-service` (public repository, no token needed; the shorthand `github:gehennawu/dsh-service` works too);
   - **Local plugin directory**: an absolute path on this machine, e.g. `/path/to/dsh-service` (for your own or pre-downloaded plugins).
4. Pick the **install source** for your network: the default **official npm registry**, or the **China mainland mirror** if fetching from npm is restricted there (it affects package-name installs only; GitHub URLs and local directories are unaffected).
5. Click **Install** and wait for the official layer to add the package to the current profile (the dialog reports progress and the result).
6. The plugin then appears under **Installed**. The host half takes effect after the DSH process restarts; the client half applies on a page refresh.
   - On Web: use this plugin's **Service Control → Restart**, or send `/restart` in a conversation;
   - On DSH Desktop: quit the app and open it again (the desktop app owns the host process, so this plugin never exits it on its own).

> Tip: all three forms go through the official installation path — no manual profile edits; entering a GitHub URL in the dialog is equivalent to the `github:` prefix on the command line.

> **Why the npm form wants a version**: pnpm 11 enables a supply-chain release cooldown by default (`minimumReleaseAge`, 1440 minutes). **Without a version** (including `@latest`), a release published less than the cooldown period ago is not installed automatically, so the package manager falls back to the newest version that has cleared it — which is why the plugin page may report that it installed x.y.z instead of the latest a.b.c. Writing an **exact version** (e.g. `@gehennawu/dsh-service@2.4.5`) installs exactly the release you name. The cooldown is a supply-chain safety policy, not a sign that the new release is broken; if you are not in a hurry, installing without a version after the 24 hours have passed also reaches the new release.

### Option 2: Command line

| Method | Command |
| --- | --- |
| npm (recommended) | `dsh plugin --profile web add @gehennawu/dsh-service@2.4.5` |
| GitHub | `dsh plugin --profile web add github:gehennawu/dsh-service` |
| Local development | `dsh plugin --profile web add link:/path/to/dsh-service` |

The command line uses the default npm / pnpm registry; if you need a mirror, point npm / pnpm's registry at one the usual way first, then run the command above. The npm method is subject to the same pnpm release cooldown: without a version it installs the newest release that has cleared the cooldown, while an exact version (`@gehennawu/dsh-service@2.4.5`) installs that release (see the note under Option 1).

Restart DSH Web after installing or updating:

```sh
dsh web
```

Open DSH Web Settings and select **Service Control**.

## 🔄 Automatic restart

The plugin only sends an exit signal; it does not start the process again. Without a process manager, restart stops DSH Web.

The plugin passively detects a process manager (environment variables, `/.dockerenv`, `/proc/1/cgroup`, terminal TTY): with Docker/systemd/pm2/supervisord/Kubernetes detected it restarts as usual; when nothing is detected and stdin/stdout are an interactive terminal, it treats the launch as manual — flagged in Health diagnostics and switching one-click upgrade to keep running with manual-restart instructions. Heuristics cannot cover redirected output or wrappers such as NSSM/WinSW; declare `DSH_SERVICE_RUNTIME_ENV=managed|manual|desktop` explicitly.

### Docker Compose

```yaml
services:
  dsh:
    restart: unless-stopped
```

### systemd

```ini
[Service]
ExecStart=/usr/local/bin/dsh web --host 127.0.0.1
Restart=on-failure
RestartSec=2
```

### pm2

```sh
pm2 start "dsh web --host 127.0.0.1" --name dsh-web
```

## 🖥️ Platform support

| Environment | Plugin features | Automatic recovery | Verification |
| --- | --- | --- | --- |
| Linux + Docker Compose | Supported | Supported with a restart policy | Verified |
| Linux + systemd / pm2 | Expected to work | Managed externally | Not separately tested |
| macOS / Windows + pm2 or similar | Not blocked by the code | Managed externally | Not tested |
| DSH Desktop (Windows, Electron) | Supported | Owned by the desktop app | Verified (real host, 2026-09-28) |
| DSH Desktop (macOS / Linux, Electron) | Not blocked by the code | Owned by the desktop app | Not verified |
| Direct `dsh web` execution | Supported | Not supported | Expected behavior |

Requirements: Node.js `>=22` (DSH `0.2.2` and later require Node.js `>=24.9` on the host side; `0.2.3-alpha.2` raises that to `^24.22.3 || >=26.13.1`), and a DSH Web installation capable of loading both Host and Client plugin halves. Update checks require access to `registry.npmjs.org`; network failures do not affect other features.

**Published v2.3.x support**: DSH `0.1.1-rc.2` through `0.3.0-rc.5`, inclusive. Before moving to DSH 0.4, upgrade the plugin to v2.4.0.

**Minimum version and upgrade order**: This branch requires DSH `>=0.2.0-rc.2` (**no upper bound**). Older hosts may not block incompatible installs. On 0.1.x or 0.2.0-rc.1, upgrade DSH before upgrading the plugin. If you cannot upgrade DSH yet, keep your existing plugin. Published v2.4.3 still declares the previous minimum, but this does not guarantee all features work on older hosts.

**Test record**: On `0.2.0-rc.2`, we verified authentication, four read-only RPCs, the main panel, six settings tabs, and narrow layouts. This branch was verified through `0.4.0-rc.2`. [Isolated checks](https://github.com/gehennawu/dsh-service/actions/runs/52531515655) covered plugin activation, version RPC authentication, configuration toggles and persistence across reloads, and 390/360 px layouts. All 45 active CSS stems and 14 slots matched. Earlier checks of v2.4.0 on `0.4.0-rc.1` also covered twelve read-only RPCs and the 1440 px layout. This round did not test live model calls, live cascading deletion, or remote-host file editing.

**File permissions**: Starting with `0.4.0-rc.2` on Linux, forcing an overwrite in the sidebar editor may recreate a deleted file with mode `0644` under `umask 022`. Replacing an existing file preserves its permissions. Keep sensitive files in a `0700` directory or set `umask 077` before starting the process that writes them.

Before upgrading, stop writes and snapshot all of DSH_HOME, external storage and linked plugins. Normal plugin backups exclude storages; rollback requires restoring data from the same point in time, not just the previous executable.

Starting with DSH `0.3.0-rc.3`, Computer Use is on by default on macOS and Windows. Restore preflight flags this change when the plan writes a profile patch or plugin manifest. Removing the old dependency does not turn the feature off. To keep it off, check before confirming that the restored configuration will explicitly set `ui-cua.enabled` to `false`.

Previous verification: `0.2.3-alpha.3` (the largest breaking release of the 0.2.3 line: 30 new upgrade guides—**React 19** on the client, `ui-slots`/`ui-primitives`/`ui-dockkit` as `immediately` dynamic packages, `display:contents` DOM roots for list/factory/hoc slots, built-in General Settings rows moved to group item slots, SQLite sessions stored one row per event, and more. Plugin seam review: the host `sessionQuery`/`sessionPersistence`/`workspace`/`web-app` public surfaces are unchanged except version strings; the client's static Service catalog still has 8 entries and the slot catalog grows 131→143 (+12/−0), with all 11 real keys among the plugin's 12 `slots.inject` keys present (`settings.plugin.item` has been gone since 0.1.6; the plugin's registration is a no-op on both ends). Isolated real-machine run (npm alpha.3 + plugin working tree, port 3187): 11/11 read-only RPCs 200, `/healthz` 401, backup create/list 200, six main tabs and their subpages, model-menu icons, sidebar main panel, 1440/390/360 with zero page errors, and no console warnings or errors under React 19. The only actual breakage is the mobile immersive phase-root depth: on alpha.2 the phase root already sits 4 levels above the scroller, and alpha.3 adds the hoc `data-slot-children` outlet for 6; 2.1.10's "at most 3 levels" cannot see `data-phase`, so immersion fails. Working-tree `6d265c73` climbs up to 8 levels and is verified against both shapes, and shipped in 2.1.11. History: alpha.2 republished `cordis 4.2.0-alpha.1` / `cordis-plugin-loader 1.2.0-alpha.1` and moved its dependency ranges onto them, removing alpha.1's module-linking failure; the fixes for alpha.1's two breakages were re-verified on the published host artifact—deferring `webServer` mounting restores all 10 read-only RPCs to 200 and `/healthz` to 401, and injecting `uiSession.sessionStatus` by service name makes the status observer subscribe; six main tabs and their subpages, 1440/390/360, backup create/list and diagnostics all pass with zero page errors; the host now requires Node `^24.22.3 || >=26.13.1`. rc.5 makes the web-search provider follow the model route—the base composition no longer pins `web.searchProvider`, DeepSeek routes use server-side search and other models the DeepSeek Search API, and `WebSearchRequest` gains `llmProvider`—the plugin references neither `web.searchProvider` nor `web_search`, so no code change was needed; this deployment pins `anysearch`, so the new default did not take effect. rc.4 changes DeepSeek refusal errors from `MALFORMED_RESPONSE` to `CONTENT_REFUSED` and reports billed usage before the failure, and fixes the desktop LiveShare tunnel—the plugin aggregates error codes verbatim and does not treat a refusal as retryable, so no code change was needed; both subagent activation argument shapes, archive risk assessment and consequence confirmation, and the native Gemini capability gate carry over from the rc.2 adaptation in 2.1.6. The optional DeepSeek chat import bundle added in rc.3 is off by default and was not enabled in this deployment, so its sidebar-button occupied state was not exercised; rc.3 makes the official ZIP export tolerate missing attachments and write `attachments-missing.txt`, so an export may succeed with the missing entries absent from the archive. Archiving a session may trigger host cleanup of eligible worktrees—enable `retainOnArchive` in the official worktree configuration first if the directory must be retained; plugin backups exclude `attachments` by design, so imported Session logs are backed up while their image attachments are not; real-channel writes and destructive operations have not been tested). Why no upper bound: since `0.2.1-alpha.4` the host gates plugin compatibility on a declared `engines.dsh` alone, so any pinned ceiling blocks the whole plugin on each new DSH release (**and the plugin's own one-click upgrade is blocked by that same gate, leaving no self-recovery path**). An open range keeps the plugin loading on newer versions; individual features may need adaptation, but the version gate does not block the entire plugin and no release is needed just to move the ceiling. Older DSH cannot read newer session formats; **backups cannot be restored across a downgrade**.


**DSH Desktop**: restart and post-restore restart require quitting and reopening the app; "Upgrade plugin" opens the desktop app's own official update confirmation dialog (cancel returns to settings; hosts without it fall back to the plugin page). Notifications require system permission, and clicking one may not restore a hidden window—use the tray. Other platforms are best-effort, without compatibility guarantees.

## 🔒 Security design

| Area | Boundary |
| --- | --- |
| Input | The browser cannot supply URLs, package names, commands, or file paths. **One exception**: right-Sidebar file editing accepts only a `dsh-resource://file/session/<session>/<path>` resource address (decoded per segment; every other shape is refused); the session and workspace root are always resolved host-side, and writes are fenced by the session's sandbox policy |
| Network | Update checks only access fixed npm registry endpoints |
| RPC | On DSH versions with login, DSH authenticates requests without additional plugin IP or Host restrictions. When principals are available, only owners can use the service. Remote and local owners can restart, delete and download backups. Pre-login `0.1.1-rc.2` requires a direct loopback connection. Limit DSH access to trusted administrators and use HTTPS or a secure tunnel for remote access. |
| Data | The usage index stores no messages, prompts, tool arguments, or credentials; API keys are used inside the host process only |
| Actions | Destructive operations (restart, delete, permission repair) all require two-step confirmation |
| Credentials | Stored in the DSH credential store (`$DSH_HOME/.credentials.yaml`) and never echoed. Model discovery and quota queries send credentials only after a host-verified grant bound to purpose, reference, adapter and request target; grants can be revoked. Official adapters use fixed endpoints; users authorize custom model addresses separately. The plugin shares a process with DSH, so this is not an isolation boundary against reading plaintext credentials |

## ❓ FAQ

<details>
<summary><strong>It does not come back after restart?</strong></summary>

The plugin only sends an exit signal; a process manager brings it back (see "Automatic restart"). When the panel flags a manual launch, a plain `dsh web` terminal process exits for good — run it under Docker Compose / systemd / pm2 instead.
</details>

<details>
<summary><strong>What is the yellow "no restart assurance" caution in Health?</strong></summary>

It is the "likely manual terminal launch" detection — no process manager found. If it is actually managed by NSSM/WinSW or output redirection, declare `DSH_SERVICE_RUNTIME_ENV=managed` to clear it.
</details>

<details>
<summary><strong>Why do task notifications not appear on DSH Desktop?</strong></summary>

Check two things first: (1) the **master notification switch** under "Configuration → Notifications" must actually be on — it defaults to off and only turns on after you click "Enable notifications" and the system grants permission (if you only see the "Enable notifications" button, permission has not been granted yet); (2) the session must really go from running to finished, and it must not be a subagent session. System notifications themselves do work on the desktop app: Windows "Settings → System → Notifications" registers an `electron.app.DeepSeek Harness` entry, and a real "task complete" toast has been observed on the actual machine. The only known boundary is that **clicking the notification does not bring the window back** — closing the window hides it and the current desktop bridge exposes no window API; use the system tray instead.
</details>

<details>
<summary><strong>A quota card shows "credential missing"?</strong></summary>

Use the inline form on the card: an API key for regular adaptations, the management key for CLIProxyAPI (not the proxy key), and the console cookie for Xiaomi Token Plan. The value goes into the DSH credential store and the provider refreshes automatically; if a process environment variable shadows the name, the host refuses the write — change the variable itself. To fix a typo or rotate a key, a configured card keeps an "Edit credential (configured)" entry in its **Config** area where the stored value can be overwritten or cleared.
</details>

<details>
<summary><strong>A CLIProxyAPI card shows "Temporarily banned by CLIProxyAPI"?</strong></summary>

Repeated wrong management keys tripped the CPA fail2ban: five failures from one IP ban that IP for 30 minutes, and while banned **even the correct key is rejected**. That state deliberately offers no credential form (the key itself is fine). Wait for the ban to expire (the upstream message carries the remaining time), or change the DSH host's egress IP, then hit "Retry connection". The ban applies to the `/v0/management` plane only — model inference through that CPA keeps working.
</details>

<details>
<summary><strong>Command Code shows "credential rejected by upstream"?</strong></summary>

The inference and quota planes share one key (`user_*` prefix, created in Studio's API keys page). This error means the upstream rejected the key: regenerate or copy it in Studio at commandcode.ai, then paste it via "Set API credential". If the channel's baseURL points at a self-hosted relay rather than `api.commandcode.ai`, note the quota plane always queries the official account plane — a relay key cannot read official quota.
</details>

<details>
<summary><strong>Xiaomi shows "credential rejected by upstream"?</strong></summary>

The web session expired. Log back in at platform.xiaomimimo.com, copy the `Cookie:` header from any `/api/v1/tokenPlan/` request, and paste it again via "Set console cookie".
</details>

<details>
<summary><strong>StepFun Step Plan card shows "credential missing"?</strong></summary>

Step Plan has no API-key query endpoint — it needs a web session token. Log in at platform.stepfun.com, press F12 → Application → Cookies → platform.stepfun.com, copy the full `Oasis-Token` value (shaped like `xxx...yyy`; the two-dot separator is part of the token format, do not split it), then paste it via "Set console token (Oasis-Token, browser session)". The `Oasis-Webid` is derived from the token automatically.
</details>

<details>
<summary><strong>StepFun Step Plan card shows "credential rejected by upstream"?</strong></summary>

The token expired (the official `oasis-token is embezzled` error means the token and web_id no longer match). Log back in at platform.stepfun.com, copy the full new `Oasis-Token` from Cookies and paste it again; if the copied value carries an `Oasis-Token=` or `Cookie: ` prefix it is stripped automatically.
</details>

<details>
<summary><strong>What does restoring a backup do?</strong></summary>

The host first runs an integrity inspection and presents a restore-preflight plan for final confirmation. Immediately before commit it rechecks the backup SHA-256, current-target fingerprint, and running work; any change aborts without a partial overwrite or restart. A successful commit replaces sessions in full, makes the allowlisted config files exact to the snapshot, and updates profiles exactly as the preflight mapping says (a cross-name mapping restores only the Profile configuration layer unless you tick the manifest box; node_modules, credentials, and attachments stay untouched). Docker/systemd/pm2-style managed runtimes restart automatically; likely terminal-launched instances show manual-restart instructions. Deleting a backup also requires two-step confirmation.
</details>

<details>
<summary><strong>Why is a skill switch greyed out?</strong></summary>

That skill lives in a read-only bundled directory. Only `project-*` and `user-*` sources support the two-way switches.
</details>

<details>
<summary><strong>Saving a skill switch says "the skill file just changed"?</strong></summary>

Concurrency protection kicked in: SKILL.md was just modified by an external editor (version mismatch). Refresh to get the latest state and retry.
</details>

<details>
<summary><strong>The plugin page installed the plugin, but the version is an older one?</strong></summary>

pnpm 11 enables a supply-chain release cooldown by default (`minimumReleaseAge`, 1440 minutes): **installing without a version** (including `@latest`) only selects the newest release that has already cleared the cooldown, so a freshly published release is skipped and the official plugin page reports that it installed x.y.z instead of the latest a.b.c. To get the new version right away: uninstall it in the plugin page and reinstall with `package@version` (e.g. `@gehennawu/dsh-service@2.4.5`), or use this plugin's **Service Control → Upgrade** — it installs an exact version and is not subject to the cooldown. The cooldown is a supply-chain policy (a fresh release may contain defects that are not known yet); after the 24 hours have passed, installing without a version also reaches the new release.
</details>

<details>
<summary><strong>Does a failed update check affect other features?</strong></summary>

No. It is a read-only request to the npm registry and fails silently; everything else keeps working.
</details>

## 🤝 Contributing

Issues and pull requests are welcome. See AGENTS.md in the repository for the development roadmap and conventions, and its "Release" section for publishing rules.

## 📄 License

[MIT](./LICENSE)
