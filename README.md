<div align="center">

[English](./README.en.md)

<img src="./icon.svg" width="80" height="80" alt="dsh-service">

# dsh-service

<p align="center">
  <strong>DeepSeek Harness (DSH) Web 服务控制与运维插件</strong><br>
  <em>A service-control &amp; operations plugin for DeepSeek Harness (DSH) Web.</em>
</p>

[![Version](https://img.shields.io/badge/version-2.4.8-3b82f6.svg?style=flat-square)](package.json)
[![CI](https://img.shields.io/github/actions/workflow/status/gehennawu/dsh-service/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/gehennawu/dsh-service/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-10b981.svg?style=flat-square)](LICENSE)
[![DSH Compatibility](https://img.shields.io/badge/DSH-%E2%89%A50.2.0--rc.2-6366f1.svg?style=flat-square)](https://github.com/deepseek-ai/deepseek-harness)
[![Cordis](https://img.shields.io/badge/Cordis-v4.x-f59e0b.svg?style=flat-square)](https://cordis.moe/)
[![Platform](https://img.shields.io/badge/platform-DSH%20Web-ec4899.svg?style=flat-square)](https://github.com/gehennawu/dsh-service)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=flat-square)](https://github.com/gehennawu/dsh-service/issues)
[![Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com)

<p align="center">
  <a href="#-功能">功能</a> •
  <a href="#-架构">架构</a> •
  <a href="#-安装">安装</a> •
  <a href="#-自动重启配置">自动重启配置</a> •
  <a href="#-平台支持">平台支持</a> •
  <a href="#-安全设计">安全设计</a> •
  <a href="#-参与贡献">参与贡献</a> •
  <a href="#-许可证">许可证</a>
</p>

---

</div>

在 DSH Web 中管理服务、模型和会话，查看用量与额度，完成诊断、备份、升级和重启。

![DSH Service 七个功能页面轮播](https://raw.githubusercontent.com/gehennawu/dsh-service/main/screenshots/preview-dark.webp)

**高清原图** · [服务概览](https://github.com/gehennawu/dsh-service/blob/main/screenshots/overview-dark.png) · [模型统计](https://github.com/gehennawu/dsh-service/blob/main/screenshots/model-usage-dark.png) · [额度查询](https://github.com/gehennawu/dsh-service/blob/main/screenshots/quota-lookup-dark.png) · [供应商与模型](https://github.com/gehennawu/dsh-service/blob/main/screenshots/model-configuration-dark.png) · [会话管理](https://github.com/gehennawu/dsh-service/blob/main/screenshots/session-manager-dark.png) · [空间清理](https://github.com/gehennawu/dsh-service/blob/main/screenshots/space-cleanup-dark.png) · [功能开关](https://github.com/gehennawu/dsh-service/blob/main/screenshots/configuration-dark.png)

## 📑 目录

- [🚀 功能](#-功能)
  - [概览](#概览) · [维护与配置聚合页](#维护与配置聚合页) · [版本与更新](#版本与更新) · [安全重启](#安全重启) · [健康诊断](#健康诊断)
  - [模型统计](#模型统计) · [额度查询](#额度查询) · [备份管理](#备份管理) · [空间清理](#空间清理) · [技能管理](#技能管理)
  - [模型配置](#模型配置) · [子代理模型](#子代理模型) · [主模型限额回退](#主模型限额回退) · [任务通知](#任务通知)
  - [会话管理](#会话管理) · [移动端适配](#移动端适配) · [模型厂家图标](#模型厂家图标) · [外部探活](#外部探活)
- [🏗️ 架构](#-架构)
- [⚡ 安装](#-安装) · [🔄 自动重启配置](#-自动重启配置) · [🖥️ 平台支持](#-平台支持)
- [🔒 安全设计](#-安全设计) · [🤝 参与贡献](#-参与贡献) · [📄 许可证](#-许可证)

## 🚀 功能

从**设置 → 服务控制**进入。重启、额度查询和会话管理还可添加到设置侧栏。

在**插件 → 插件配置**中选择要启用的功能。除移动端适配外，其他功能默认开启；概览和重启始终可用。

### 概览

- 查看服务状态、运行时间、内存和当前负载。
- 优先显示严重问题，点击提醒可进入对应页面。
- 对比近期模型用量、存储占用和仓库提交活跃度。
- 按需显示渠道额度和近期错误，设置常用快捷入口。
- 卡片的顺序、宽度和显隐保存在当前浏览器。没有本地布局时，先读取后台布局；常用操作仍跨设备同步。
- 在告警规则中调整阈值。一般提醒可忽略，错误不能关闭。

### 维护与配置聚合页

- 「维护」集中管理诊断、会话、技能、备份、清理和重启。
- 再次进入「维护」时，回到上次打开的页面。
- 在「配置」中管理功能开关、任务通知和告警规则。
- 调整设置栏标签的顺序和可见性，服务控制入口始终保留。

### 版本与更新

- 查看 DSH 和插件的当前版本。
- 自动检查正式版和预览版更新。
- 浏览历史更新日志，了解新版变化。
- 一键升级；托管环境自动重启，手动启动时会提示重启。
- 已安装但尚未生效的版本会标注为等待重启。

### 安全重启

- 从维护页发起重启，也可开启侧栏快捷入口。
- 确认前查看活跃的智能体、后台任务和终端。
- 也可在对话中发送 `/restart`，有任务运行时会拒绝重启。
- 手动启动的服务退出后不会自动恢复，请先确认启动方式。
- 服务恢复后页面自动刷新。

### 健康诊断

- 查看运行环境、内存占用、会话和后台任务。
- 检查会话存储、工作区、备份和文件权限。
- 排查用量统计缺失或浏览器通知被拦截的原因。
- 新版 DSH 的插件健康检查在插件页，旧版可在此重新加载失败的插件。
- 已释放或未知状态仅作提示，不代表加载失败。
- 权限修复前先查看影响范围，再确认执行。

### 模型统计

- 按项目和时间查看输入、输出及缓存用量。
- 比较各模型的调用次数、用量占比和变化趋势。
- 通过年度热力图找出使用高峰，也可按星期和时段查看。
- 按项目排查近期模型和工具错误。
- 删除会话或项目不会扣减历史用量。

### 额度查询

- 按供应商和账号查看余额、用量进度及重置时间。
- 点击输入框旁的额度圆环，查看当前模型最接近上限的额度。
- 支持手动刷新。暂停查询会保留卡片配置。
- 调整卡片顺序、宽度和可见性，隐藏卡片不会暂停查询。
- 新填的密钥默认仅用于额度查询。要复用已保存的密钥，点击**启用额度查询**，核对密钥名称和服务器后确认。
- 只想暂时停止刷新，选择暂停即可。要让下次启用时重新确认，选择**额度卡片 → 配置 → 停用查询**。

### 备份管理

- 备份会话、配置和插件清单，**不含附件和凭据**。
- 备份文件名包含 DSH 版本（如 `dsh-backup-YYYYMMDD-HHmmss-dsh0.4.0.tar.gz`）。归档内的 `meta/backup.json` 记录 DSH 版本、插件版本和创建时间。
- 创建前估算空间，完成后查看备份时间和大小。
- 导入、导出或跨设备恢复备份。
- 完整性检查会拦截损坏或包含异常文件的归档。
- 恢复预检列出将被替换或移除的内容，确认前请仔细核对。
- 执行前复核备份 SHA-256 和目标指纹，发现变化即停止。

### 空间清理

- 扫描系统空间，或以只读方式分析项目目录。
- 按占用或可清理空间查看第三方插件排行。
- 对比历史报告，找出增长最快的目录。
- 可定时扫描系统空间，不会自动删除文件。
- 按大小和风险选择缓存、临时文件或旧日志，确认后不可撤销。
- 清理不涉及会话原文、附件、备份、已安装插件、配置或凭据。

### 技能管理

- 按名称搜索，按来源、调用状态或说明完整度筛选。
- 分别控制模型自动调用和用户手动调用，内置技能只读。
- 识别并修复可能导致技能无法加载的旧版配置。
- 使用 AI 起草技能说明，支持批量生成和取消。
- 确认后单独保存说明，不改写技能原文。

### 模型配置

- 管理内置和自定义渠道，修改地址、凭据和自定义协议。
- 手填模型 ID，或点击**获取模型列表**后搜索模型。支持批量添加、启停和删除。首次使用已保存的密钥时，先核对服务器。
- 如需重新确认，选择**模型渠道 → ⋯ → 下次获取模型列表时重新确认**。此操作不影响额度查询。
- 设置容量、图片输入和推理等级，智能填充后需核对并保存。
- 基础文本测试需确认，**可能产生费用**。
- 停用不会中断已有任务。仍被引用的模型不可删除。
- 批量保存会重置单独配置。恢复已删渠道不会恢复旧密钥或之前的确认记录。
- 更换共享密钥前，请核对受影响的渠道。其他渠道再次使用新密钥时需要重新确认。

### 子代理模型

- 保留默认行为、跟随主模型，或指定独立模型。
- 可为子代理选择推理等级和独立预设。
- 配置多个候选模型，优先使用额度充足且优先级高的选项。
- 跳过近期失败的候选，全部不可用时恢复默认继承。
- 单次派发明确指定的模型优先于全局设置。
- 在派发记录中查看实际使用的模型及选择来源。

### 主模型限额回退

- 设置全局后备模型和推理等级，也可为单个对话单独配置。
- 选择后备模型不会立即切换当前模型。
- 主模型额度耗尽后，尝试在原对话中用后备模型续跑一次。
- 短期限流、重试中或无法安全续跑时不切换。
- 续跑成功后，原主模型成为该对话的新后备，不改变全局设置。
- 跨渠道回退会将续跑所需的上下文发送给后备渠道。

### 任务通知

- 开启浏览器通知，在主会话完成一轮任务时收到提醒。
- 需要授权、审阅计划或回答问题时也会通知。
- 子代理完成不单独提醒，但需要你操作时仍会通知。
- 分别控制完成提醒、交互提醒和铃铛图标的显示。
- 点击铃铛快速开关通知，点击通知返回对话页面。

### 会话管理

- 按项目、月份或会话状态筛选，也可只看子代理会话。
- 搜索会话正文，直接跳转到匹配内容。
- 查看会话详情，单独或批量导出 ZIP。
- 可归档非运行中的会话。需要保留工作树时，请先开启保留选项。
- 取消归档只能恢复可见性，无法找回已删除的工作树或未提交文件。
- **仅已归档会话可删除**，运行中和存在关联子会话的会话除外。请先核对清单，DSH 0.4.1-alpha.2 起还会清理固定投递到这些会话的定时任务。
- 删除记录只包含通过插件删除的会话，不是回收站。在 DSH 原生菜单中删除的会话不会在这里显示。

### 移动端适配

- 默认关闭，开启后只调整窄屏界面。
- 导航、面板和模型选择弹窗适配手机屏幕。
- 向下滚动隐藏页头和输入框，向上滚动恢复。
- 左右滑动打开或收起侧栏，编辑时减少误触。
- 点击上箭头跳到上一条用户消息，方便回看长对话。

### 模型厂家图标

- 在模型选择器和额度卡片中显示供应商图标。
- 通过渠道名称、前缀或别名识别供应商。
- 名称无法识别时尝试匹配手动设置的适配类型，否则使用默认图标。
- 图标随插件提供，在本地匹配，不上传渠道名称。
- 来源：[LobeHub Icons](https://github.com/lobehub/lobe-icons)（MIT）、[Simple Icons](https://github.com/simple-icons/simple-icons)（CC0）；品牌归厂商。

### 外部探活

- 通过 `/healthz` 检查 DSH Web 是否响应。
- 可接入 Uptime Kuma、Docker 或 Kubernetes。
- 支持 GET 和 HEAD 请求，成功时返回空响应。
- 仅检查服务是否在线，不验证模型调用或剩余额度。
- 在插件配置中关闭探活后，监控地址立即停用。

## 🏗️ 架构

浏览器负责显示界面，宿主负责数据读写和运维操作。两端通过 DSH 鉴权的 RPC 通信。

```mermaid
flowchart TB
    subgraph Client["🌐 Client 浏览器端 (client.js)"]
        UI["设置页「服务控制」面板（六页导航 + 快捷入口）<br/>额度圆环 · 通知铃铛 · 移动端适配"]
    end

    subgraph Host["⚙️ Host 服务端 (index.js)"]
        RPC["DSH RPC · /dsh-service<br/>version / check-update / restart / quota / skills / backup"]
        SPAWN["受控 spawn<br/>chmod / chown / npm 升级"]
    end

    subgraph DSH["🚀 DSH 核心运行时（只读消费）"]
        CORE["agents · jobs · terminals · sessions<br/>sessionQuery · skills · credentials"]
        WEB["webServer 路由<br/>GET/HEAD /healthz"]
    end

    subgraph OS["💾 宿主机与外部"]
        PM["进程管理器<br/>Docker / systemd / pm2"]
        FS["$DSH_HOME<br/>配置 / 备份 / 凭据 / 技能索引"]
        REG["npm registry"]
        QUOTA["上游额度 API"]
    end

    UI -- "Typert JSON-RPC（DSH 鉴权）" --> RPC
    RPC --> CORE
    RPC --> SPAWN
    RPC --> REG
    RPC --> QUOTA
    RPC -- "process.exit(42)" --> PM
    SPAWN --> FS
    MON["外部监控<br/>Uptime Kuma / Docker / K8s"] -- "GET /healthz" --> WEB
```

关键约定：

- **DSH 鉴权**：下载备份还需一次性令牌。
- **重启**：插件退出后由进程管理器重新启动服务。
- **命令白名单**：仅宿主决定命令和参数。
- **凭据**：查询额度或获取模型列表前，宿主核对用途、凭据引用、协议或适配器以及请求目标。升级后沿用匹配的确认记录；范围变化时需重新确认。
- **请求地址**：内置额度适配器使用对应服务的接口。获取模型列表也可以使用自定义 HTTPS 地址，请先确认接收密钥的服务器。

## ⚡ 安装

### 方式一：DSH 插件管理页（图形界面，推荐）

1. 打开侧栏**插件**。
2. 点击右上角 **+ 添加插件**。
3. 在输入框中任选一种来源：
   - **npm（推荐）**：`@gehennawu/dsh-service@2.4.8`
   - **GitHub**：`https://github.com/gehennawu/dsh-service` 或 `github:gehennawu/dsh-service`
   - **本地绝对路径**：`/path/to/dsh-service`
4. 按包名安装默认用 **npm 官方源**，访问受限时可选**中国大陆镜像源**。
5. 点击**安装**，等待当前 profile 安装完成。
6. 在**已安装**中确认插件。重启 DSH 加载宿主端，刷新页面加载客户端。
   - Web：**服务控制 → 重启**，或发送 `/restart`。
   - DSH Desktop：退出并重新打开应用。

> 三种方式都无需手改 profile。GitHub 地址等同于命令行的 `github:` 写法。

> **为什么指定版本？** 包管理器可能暂缓安装刚发布的版本。指定确切版本可避免装到旧版。

### 方式二：命令行

| 方式 | 命令 |
| --- | --- |
| npm（推荐） | `dsh plugin --profile web add @gehennawu/dsh-service@2.4.8` |
| GitHub | `dsh plugin --profile web add github:gehennawu/dsh-service` |
| 本地开发 | `dsh plugin --profile web add link:/path/to/dsh-service` |

命令行使用 npm / pnpm 默认源。如需镜像，请先设置 registry。指定 `@gehennawu/dsh-service@2.4.8` 可避免观察期内装到旧版。

安装或更新后重启 DSH Web：

```sh
dsh web
```

进入**设置 → 服务控制**。

## 🔄 自动重启配置

没有进程管理器时，重启会直接停止 DSH Web。

插件会自动判断启动方式。疑似手动启动时，升级后会提示你自行重启。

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

## 🖥️ 平台支持

| 环境 | 插件功能 | 重启后自动拉起 | 验证状态 |
| --- | --- | --- | --- |
| Linux + Docker Compose | 支持 | 需重启策略 | 已验证 |
| Linux + systemd / pm2 | 预期支持 | 进程管理器 | 未单独验证 |
| macOS / Windows + pm2 等 | 未限制 | 进程管理器 | 未验证 |
| DSH Desktop（Windows） | 支持 | 桌面应用 | 已验证 |
| DSH Desktop（macOS / Linux） | 未限制 | 桌面应用 | 未验证 |
| `dsh web` 手动启动 | 支持 | 不支持 | 符合预期 |

**运行环境**：插件要求 Node.js `>=22`。若 DSH 要求更高版本，请以 DSH 为准。

**升级 DSH 0.4 前**，请先将插件升级至 v2.4.0 或更高版本。

**当前版本**：要求 DSH `>=0.2.0-rc.2`（**无上界**）。旧宿主可能不拦截安装，请先升级 DSH；无法升级时保留原插件。

**实测**：已验证至 `0.4.1-alpha.2`，涵盖加载、鉴权、设置保存和窄屏布局。

**Windows（实验性）**：仅修复凭据文件权限。修复会关闭权限继承，请先备份原权限。

**升级提示**：插件不再提供文件编辑。升级前请先保存草稿；DSH `0.4.1-alpha.2` 起可在右栏选择「代码」查看器编辑 UTF-8 文件。旧版宿主请使用外部编辑器。

升级前停止写入，完整备份 DSH 数据、外部存储和链接插件。降级时一并恢复，不能只回退程序。

macOS 和 Windows 可能默认开启自动电脑操作。若要保持关闭，请在恢复前核对目标配置。

**兼容策略**：不设版本上限，避免升级 DSH 后插件无法加载或自我更新。新功能可能需要适配。**新版会话备份不能用于旧版 DSH。**


**DSH Desktop**：重启时退出并重新打开应用。升级使用官方确认窗口或插件页。通知需系统授权；点击后窗口仍隐藏时，请从托盘打开。其他平台不保证兼容。

## 🔒 安全设计

| 领域 | 边界 |
| --- | --- |
| 输入 | 宿主限制命令和路径。 |
| 网络 | 更新检查只访问固定 npm 源。 |
| RPC | 由 DSH 鉴权，支持身份识别时仅限所有者。远程访问请使用 HTTPS 或安全隧道。 |
| 数据 | 用量索引不存对话、提示词、工具参数或凭据。 |
| 操作 | 重启、删除、权限修复均需两步确认。 |
| 凭据 | 已保存的密钥不回显。停用额度查询或重置模型列表确认不会删除密钥，也不影响正常模型调用。 |
| 进程隔离 | 插件与 DSH 在同一进程运行，发起请求时可读取明文密钥。 |

## 🤝 参与贡献

欢迎提交 [Issue](https://github.com/gehennawu/dsh-service/issues) 或 Pull Request。

## 📄 许可证

[MIT](./LICENSE)
