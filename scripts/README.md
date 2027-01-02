# `scripts/` 目录说明

顶层 `scripts/` 仅保留常青工程工具；已入库的历史复现与页面核验脚本按用途归档到子目录。

## 顶层常青工具
- **构建与门禁**：`build-client.mjs`、`client-source.mjs`、`check-client-source.mjs`、`minify-inline-css.mjs`、`check-host-compat.mjs`
- **基准与上游追踪**：`bench-client.mjs`、`check-dsh-upstream.mjs`、`dsh-matrix.mjs`、`dsh-runtime-smoke.mjs`、`dsh-browser-check.mjs`、`dsh-source-diff.mjs`
- **离线数据生成与资产还原**：`generate-holidays.mjs`、`generate-model-icons.mjs`、`model-icons-catalog.mjs`、`ensure-oldhost-fixtures.mjs`、`scan-model-smart-fill.mjs`

## 归档子目录
- `scripts/repro/`：历史问题复现脚本（已入库）
- `scripts/verify/`：历史真机页面验证脚本（已入库）

> 注：本机 `.gitignore` 覆盖的 `scripts/probe-*.mjs` 与 `scripts/verify-*.mjs` 属于老宿主/真机取证回归资产，留在原路径受 `.gitignore` 规则保护，不提交也不删除。
