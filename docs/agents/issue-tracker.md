# Issue tracker: GitHub

Issues and specs for this repo live as GitHub issues. Repo inferred from `git remote -v`: `gehennawu/dsh-service`.

## GitHub CLI 工作流

在仓库内执行下列命令；从其他目录或 fork 操作时加 `-R gehennawu/dsh-service`。先用 `gh auth status --hostname github.com` 核对活动账号。将 `123` 换成目标 Issue 编号。

```bash
gh issue list --state open
gh issue view 123 --json title,body,state,labels,assignees,comments
gh issue edit 123 --add-label needs-info --remove-label needs-triage
gh issue edit 123 --add-assignee @me
gh issue comment 123 --body "关闭说明" && gh issue close 123
gh issue reopen 123
```

以上是独立示例，按需选用。关闭前先评论说明结论。原生命令未覆盖时用 `gh api`，例如 `gh api repos/gehennawu/dsh-service/issues/123 --jq .id` 获取依赖操作所需的数据库 ID。仅在 `gh` 不可用时，才通过已有安全认证的客户端调用 GitHub REST API；若认证失败，停下确认账号及权限，不手动提取或记录 token。

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

## When a skill says "publish to the issue tracker"

用 `gh issue create --title "标题" --body-file "$notes"` 创建 Issue（`$notes` 为正文文件路径），返回创建后的 URL。

## When a skill says "fetch the relevant ticket"

用 `gh issue view 123` 读取正文和标签，需要讨论上下文时加 `--comments`。

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as tickets.

- **Map**: 单个打 `wayfinder:map` 标签的 issue，正文承载 Notes / Decisions-so-far / Fog。
- **Child ticket**: 通过 `Part of #<map>` 正文行 + task-list 挂靠到 map（sub-issues API 不可用时的回退）；标签 `wayfinder:<type>`（research/prototype/grilling/task）。认领后 assign 给驱动会话。
- **Blocking**: 优先用 GitHub 原生 issue dependencies（注意用 database id，不是 `#number` 或 node_id）；依赖特性不可用时回退子 issue 正文顶部 `Blocked by: #<n>, #<n>` 行。全部 blocker 关闭即解除。
- **Frontier query**: 列 map 的 open children，去掉有 open blocker 或已被认领的，按 map 内顺序取首个。
- **Claim**: 第一个对 ticket 的写操作 = 把自己设为 assignee。
- **Resolve**: 评论结论 → 关闭 → 在 map 的 Decisions-so-far 追加上下文指针。
