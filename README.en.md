<div align="center">

[中文](./README.md)

# 🛠️ dsh-service

<p align="center">
  <strong>A service-control &amp; operations plugin for DeepSeek Harness (DSH) Web.</strong><br>
  <em>DeepSeek Harness (DSH) Web 服务控制与运维插件。</em>
</p>

[![Version](https://img.shields.io/badge/version-2.4.6-3b82f6.svg?style=flat-square)](package.json)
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

Manage DSH Web services, models and sessions. Check usage and quotas, diagnose issues, back up data, upgrade and restart.

**Windows (experimental)**: repair affects only the credentials file and disables permission inheritance. Back up its permissions first.

**[What's new in v2.4.0](https://github.com/gehennawu/dsh-service/releases/tag/v2.4.0)**

- Reorder and resize overview and quota cards. Compare usage, share and calls in separate columns.
- View yearly usage and download, archive or restore sessions.
- **Before upgrading to DSH 0.4**, install plugin v2.4.0, stop writes and snapshot all of `DSH_HOME`, external storage and linked plugins.

![Overview](./screenshots/overview_en.png)

*Some screenshots show an earlier layout.*

## 📑 Contents

- [🚀 Features](#-features)
  - [Overview](#overview) · [Maintenance and Configuration pages](#maintenance-and-configuration-pages) · [Version and updates](#version-and-updates) · [Safe restart](#safe-restart) · [Health diagnostics](#health-diagnostics)
  - [Model statistics](#model-statistics) · [Quota lookup](#quota-lookup) · [Backup management](#backup-management) · [Space cleanup](#space-cleanup) · [Skills management](#skills-management)
  - [Model configuration](#model-configuration) · [Subagent model](#subagent-model) · [Main model quota fallback](#main-model-quota-fallback) · [Task notifications](#task-notifications)
  - [Session manager](#session-manager) · [Mobile adaptation](#mobile-adaptation) · [Model provider icons](#model-provider-icons) · [Right-Sidebar file editing](#right-sidebar-file-editing) · [External liveness probe](#external-liveness-probe)
- [🏗️ Architecture](#-architecture)
- [⚡ Installation](#-installation) · [🔄 Automatic restart](#-automatic-restart) · [🖥️ Platform support](#-platform-support)
- [🔒 Security design](#-security-design) · [❓ FAQ](#-faq) · [🤝 Contributing](#-contributing) · [📄 License](#-license)

## 🚀 Features

Open **Settings → Service Control** to get started. Optional sidebar shortcuts are available for restart, quotas and sessions.

Choose features under **Plugins → Plugin configuration**. All except mobile adaptation start enabled. Overview and restart are always available.

![Plugin configuration](./screenshots/plugin-config_en.png)

### Overview

- Check service status, uptime, memory and workload.
- See urgent issues first and open the relevant page from an alert.
- Compare model usage, storage and repository activity.
- Show quotas and recent errors or add shortcuts to frequent tasks.
- Resize and reorder cards. Your layout syncs across devices.
- Adjust alert thresholds. You can dismiss reminders but not errors.

### Maintenance and Configuration pages

![Maintenance page](./screenshots/maintenance_en.png)

![Configuration page](./screenshots/configuration_en.png)

- Maintenance groups diagnostics, sessions, skills, backups, cleanup and restart.
- Return to Maintenance where you left off.
- Use Configuration to manage features, notifications and alert rules.
- Reorder or hide settings tabs. Service Control stays visible.

### Version and updates

- Check the installed DSH and plugin versions.
- Automatically check for stable and preview releases.
- Browse release notes before upgrading.
- Upgrade in one click. Managed services restart automatically; manual launches show instructions.
- See which installed updates are waiting for a restart.

### Safe restart

![Safe restart](./screenshots/restart_en.png)

- Restart from Maintenance or enable a sidebar shortcut.
- Review active agents, jobs and terminals before confirming.
- Send `/restart` in chat. Active work blocks the command.
- Check how DSH was launched. Manually started services will not relaunch automatically.
- The page refreshes when the service returns.

### Health diagnostics

![Health diagnostics](./screenshots/health-diagnostics_en.png)

- Inspect the runtime, memory, sessions and background jobs.
- Check session storage, workspaces, backups and file permissions.
- Investigate missing usage data or blocked notifications.
- Check plugin health on the Plugins page in newer DSH versions. Older versions can reload failed plugins here.
- Disposed or unknown states do not necessarily mean a load failure.
- Review affected files before confirming a permission repair.

### Model statistics

![Model statistics](./screenshots/model-usage_en.png)

- Filter input, output and cache usage by project and period.
- Compare call counts, usage shares and trends across models.
- Spot peaks in a yearly heatmap or explore activity by weekday and hour.
- Investigate recent model and tool errors by project.
- Deleting sessions or projects does not reduce historical totals.

### Quota lookup

![Quota lookup](./screenshots/quota-lookup_en.png)

- Check balances, usage and reset times by provider and account.
- Click the ring beside the composer to see which limit is closest.
- Refresh manually at any time. Pausing keeps your card settings.
- Reorder, resize or hide cards. Hiding a card does not pause queries.
- New keys are for quota lookup only by default. To reuse a saved key, click **Enable quota lookup**, check the key name and server, then confirm.
- Pause to stop refreshing temporarily. To require confirmation next time, choose **Quota card → Configuration → Turn off lookup**.

### Backup management

![Backup management](./screenshots/backup-management_en.png)

- Each backup includes sessions, settings and plugin manifests but **excludes attachments and credentials**.
- Backup filenames include the DSH version (for example, `dsh-backup-YYYYMMDD-HHmmss-dsh0.4.0.tar.gz`). The archive’s `meta/backup.json` records the DSH version, plugin version and creation time.
- Estimate space before backing up and review dates and sizes afterward.
- Import, export or restore backups across devices.
- Integrity inspection rejects damaged archives and unsafe files.
- Restore preflight lists what will be replaced or removed for review.
- The restore stops if the archive SHA-256 or target fingerprint changes.

### Space cleanup

- Scan system storage or inspect project directories in read-only mode.
- Rank third-party plugins by storage used or space reclaimable.
- Compare reports to find the fastest-growing directories.
- Schedule system scans without deleting files automatically.
- Select caches, temporary files and old logs by size and risk. Deletion is irreversible.
- Cleanup excludes transcripts, attachments, backups, installed plugins, settings and credentials.

### Skills management

![Skills management](./screenshots/skill-manager_en.png)

- Search by name or filter by source, availability or description status.
- Control automatic and manual invocation separately. Built-in skills are read-only.
- Detect and repair outdated settings that prevent skills from loading.
- Draft descriptions with AI, individually or in cancellable batches.
- Approved descriptions are stored separately without editing the skill text.

### Model configuration

![Model configuration](./screenshots/model-configuration_en.png)

- Manage built-in and custom providers, endpoints, credentials and custom protocols.
- Enter model IDs manually or click **Fetch model list** to search. You can add, enable, disable or delete models in bulk. Check the server before using a saved key for the first time.
- Choose **Provider → ⋯ → Ask again on the next model fetch** to reset that choice without affecting quota lookup.
- Set limits, image input and reasoning levels. Review smart-fill suggestions before saving.
- Basic text tests require confirmation and **may incur charges**.
- Disabling preserves running tasks. Referenced models cannot be deleted.
- Bulk saves reset individual settings. Restoring a deleted provider does not restore its old key or previous confirmations.
- Check which providers share a key before replacing it. You’ll need to confirm again when using the new key with those other providers.

### Subagent model

![Subagent model](./screenshots/subagent-model_en.png)

- Keep default behavior, follow the main model or select a dedicated model.
- Choose a reasoning level and a separate agent preset where supported.
- Rank candidate models by quota health and priority.
- Skip recent failures and fall back to default inheritance if no candidate qualifies.
- An explicit model for a single delegation overrides global routing.
- Check dispatch history to see which model ran and how it was chosen.

### Main model quota fallback

- Set a global fallback model and reasoning level or configure individual chats.
- Choosing a fallback does not switch the active model.
- When quota runs out, the fallback tries to continue once in the same chat.
- Temporary rate limits, pending retries or unsafe resumptions prevent switching.
- On success, the original model becomes that chat’s fallback. Global settings stay unchanged.
- Switching providers sends the context needed to resume to the fallback provider.

### Task notifications

![Task notifications](./screenshots/task-notifications_en.png)

- Enable browser notifications when the main conversation finishes a turn.
- Get alerts for approvals, plan reviews and questions.
- Subagent completions stay quiet, but requests for your input still trigger alerts.
- Configure completion alerts, action requests and bell visibility separately.
- Toggle alerts with the bell. Click a notification to return to the conversation page.

### Session manager

![Session manager](./screenshots/session-manager_en.png)

- Filter by project, month or status, or show only subagent sessions.
- Search transcripts and jump directly to matching text.
- Read session details or export ZIPs individually or in batches.
- Archive inactive sessions. Enable worktree retention first if needed.
- Unarchiving restores visibility, not deleted worktrees or uncommitted files.
- **Only archived sessions can be deleted**, excluding running sessions. Review the list before bulk actions.

### Mobile adaptation

![Mobile adaptation](./screenshots/mobile-adaptation_en.png)

- Off by default. Only narrow screens are affected.
- Navigation, panels and model pickers adapt to phones.
- Scroll down to hide the header and composer, then up to restore them.
- Swipe to open or close sidebars without interfering with editing.
- Tap the up arrow to revisit your previous message in a long chat.

### Model provider icons

- Show provider icons in model pickers and quota cards.
- Match providers by name, prefix or alias.
- If the name is unknown, try the chosen adapter type before using the default icon.
- Bundled icons are matched locally without sending provider names online.
- Sources: [LobeHub Icons](https://github.com/lobehub/lobe-icons) (MIT) and [Simple Icons](https://github.com/simple-icons/simple-icons) (CC0); brand marks belong to their owners.

### Right-Sidebar file editing

- Edit from the sidebar preview or tab menu and switch back to preview anytime.
- Links with line numbers open the editor at the referenced line.
- Save with `Ctrl/Cmd + S` and keep typing while the save completes.
- Preview and reload warn about unsaved edits. Save before closing a tab.
- External changes block automatic overwrites. Reload or confirm replacement.
- Editing respects session permissions. Large files and read-only sessions allow previews only.

### External liveness probe

- Check whether DSH Web responds at `/healthz`.
- Connect Uptime Kuma, Docker or Kubernetes probes.
- Use GET or HEAD. Successful responses have an empty body.
- This checks availability, not model calls or remaining quota.
- Disabling the probe in plugin settings removes the endpoint immediately.

## 🏗️ Architecture

The browser renders the interface. The host handles data and service operations through authenticated DSH RPC calls.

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

Key rules:

- **DSH authentication**: backup downloads also require a single-use token.
- **Restart**: the supervisor relaunches the service after it exits.
- **Command allowlist**: only the host selects commands and arguments.
- **Credentials**: Before checking quota or fetching models, the host verifies the purpose, credential reference, protocol or adapter, and request destination. Matching confirmations survive upgrades. Changes require a new confirmation.
- **Destinations**: Built-in quota adapters use the corresponding service endpoints. Model lists can also come from a custom HTTPS endpoint. Confirm the server that will receive the key.

## ⚡ Installation

### Option 1: DSH plugin manager (graphical, recommended)

1. Open **Plugins** in the sidebar.
2. Click **+ Add plugin** (top right).
3. Enter one source:
   - **npm (recommended)**: `@gehennawu/dsh-service@2.4.6`
   - **GitHub**: `https://github.com/gehennawu/dsh-service` or `github:gehennawu/dsh-service`
   - **Absolute local path**: `/path/to/dsh-service`
4. For npm packages, use the **official registry** or choose the **mainland China mirror** if access is limited.
5. Click **Install** and wait for installation in the current profile.
6. Check **Installed**. Restart DSH to load the host plugin and refresh for the client.
   - Web: **Service Control → Restart** or send `/restart`.
   - DSH Desktop: quit and reopen the app.

> No manual profile edits are needed. GitHub URLs correspond to `github:` in the CLI.

> **Why pin the version?** Package managers may delay new releases. Pinning the version avoids installing an older one.

### Option 2: Command line

| Method | Command |
| --- | --- |
| npm (recommended) | `dsh plugin --profile web add @gehennawu/dsh-service@2.4.6` |
| GitHub | `dsh plugin --profile web add github:gehennawu/dsh-service` |
| Local development | `dsh plugin --profile web add link:/path/to/dsh-service` |

The CLI uses your npm/pnpm registry. Configure a mirror first if needed. Pin `@gehennawu/dsh-service@2.4.6` to avoid getting an older release during the cooldown.

Restart DSH Web after installation or updates:

```sh
dsh web
```

Open **Settings → Service Control**.

## 🔄 Automatic restart

Without a supervisor, restarting stops DSH Web.

The plugin detects how DSH was launched. If it appears to be running manually, updates prompt you to restart it yourself.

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
| Linux + Docker Compose | Supported | Needs restart policy | Verified |
| Linux + systemd / pm2 | Expected | Supervisor | Not tested separately |
| macOS / Windows + pm2 etc. | Unrestricted | Supervisor | Untested |
| DSH Desktop (Windows) | Supported | Desktop app | Verified |
| DSH Desktop (macOS / Linux) | Unrestricted | Desktop app | Untested |
| Manual `dsh web` | Supported | No | As expected |

**Runtime**: the plugin requires Node.js `>=22`. Follow DSH’s requirements if stricter.

**Older plugins**: update the plugin before moving to DSH 0.4.

**Current release**: DSH `>=0.2.0-rc.2` (**no upper bound**). Older hosts may not enforce this minimum. Upgrade DSH first or keep your existing plugin.

**Testing**: verified through `0.4.0-rc.2` for [loading, authentication, saved settings and narrow layouts](https://github.com/gehennawu/dsh-service/actions/runs/52531515655).

**Linux permissions**: forced saves may recreate deleted files. Restrict directory access and check permissions for sensitive files.

Stop writes and snapshot DSH data, external storage and linked plugins before upgrading. Restore them together when downgrading.

Computer Use may be enabled by default on macOS and Windows. Check the target settings before restoring if you want it off.

**Compatibility policy**: a version ceiling could block loading and self-updates after a DSH upgrade. New features may need adaptation. **Do not restore newer session backups on older DSH versions.**


**DSH Desktop**: Quit and reopen to restart. Updates use the built-in dialog or Plugins page. Allow system notifications; if the window stays hidden, open it from the tray. Other platforms are not guaranteed.

## 🔒 Security design

| Area | Boundary |
| --- | --- |
| Input | The host restricts commands and paths. Sidebar edits respect session permissions. |
| Network | Update checks use fixed npm endpoints. |
| RPC | DSH authenticates requests. Only owners have access when identity is available. Use HTTPS or a secure tunnel remotely. |
| Data | Usage indexes exclude messages, prompts, tool arguments and credentials. |
| Actions | Restarts, deletions and permission repairs require two-step confirmation. |
| Credentials | Saved keys are never displayed. Turning off quota lookup or resetting model fetch confirmation does not delete the key or affect normal model calls. |
| Process isolation | The plugin runs in the same process as DSH and can read plaintext keys when making requests. |

## ❓ FAQ

<details>
<summary><strong>It does not come back after restart?</strong></summary>

Plugin only exits; a process manager respawns it ("Automatic restart"). Flagged manual launches exit `dsh web` permanently — use Docker Compose / systemd / pm2.
</details>

<details>
<summary><strong>What is the yellow "no restart assurance" caution in Health?</strong></summary>

Likely manual launch detected: no process manager. Managed by NSSM/WinSW or redirection? Set `DSH_SERVICE_RUNTIME_ENV=managed`.
</details>

<details>
<summary><strong>Why do task notifications not appear on DSH Desktop?</strong></summary>

Enable task notifications, grant browser and system permissions, then check the conversation’s notification settings.
</details>

<details>
<summary><strong>A quota card shows "credential missing"?</strong></summary>

Open the quota card settings and enter the requested credentials. CLIProxyAPI requires the management key, not the proxy key.
</details>

<details>
<summary><strong>A CLIProxyAPI card shows "Temporarily banned by CLIProxyAPI"?</strong></summary>

Repeated authentication failures trigger a temporary ban. Wait for it to expire before retrying with the correct management key.
</details>

<details>
<summary><strong>Command Code shows "credential rejected by upstream"?</strong></summary>

Copy or regenerate the official key in Command Code. Relay keys cannot query official quotas.
</details>

<details>
<summary><strong>Xiaomi shows "credential rejected by upstream"?</strong></summary>

Sign back in to the Xiaomi console and update the console cookie on the quota card.
</details>

<details>
<summary><strong>StepFun Step Plan card shows "credential missing"?</strong></summary>

Step Plan requires a web session token rather than an API key. Enter the console token on the quota card.
</details>

<details>
<summary><strong>StepFun Step Plan card shows "credential rejected by upstream"?</strong></summary>

The token may have expired or belong to a different session. Sign in again and update it.
</details>

<details>
<summary><strong>What does restoring a backup do?</strong></summary>

Check integrity and review the restore plan. Restoring replaces all sessions and updates the listed settings, leaving credentials and attachments untouched.
</details>

<details>
<summary><strong>Why is a skill switch greyed out?</strong></summary>

Built-in skills are read-only. Only writable project and user skills can be toggled.
</details>

<details>
<summary><strong>Saving a skill switch says "the skill file just changed"?</strong></summary>

Concurrency guard: SKILL.md changed externally (version mismatch). Refresh and retry.
</details>

<details>
<summary><strong>The plugin page installed the plugin, but the version is an older one?</strong></summary>

Your package manager may delay new releases. Try again later or specify `@gehennawu/dsh-service@2.4.6`.
</details>

<details>
<summary><strong>Does a failed update check affect other features?</strong></summary>

No. Read-only npm registry request; failures silent, other features unaffected.
</details>

## 🤝 Contributing

[Issues](https://github.com/gehennawu/dsh-service/issues) and pull requests are welcome.

## 📄 License

[MIT](./LICENSE)
