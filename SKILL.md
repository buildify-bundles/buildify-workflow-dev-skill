---
name: buildify-workflow-dev
description: 用 Buildify CLI 设计、编排和修改工作流、Webhook、定时同步与告警，管理画布、项目、服务器、凭证和版本，调试 WebSocket 试跑、验收、发布或更新本技能。
---

按需读对应指南，做到用户指定阶段即停。`$S` 为本技能的 `scripts`（Node 18+）。多工作区联网命令统一 `--profile`。密钥和 `wsUrl` 不入日志或回复。

- 方案读[设计](reference/design.md)。新建、修改、排版或离线生成按[编排](reference/build.md)。
- 校验、保存、试跑或发布按[交付](reference/delivery.md)。先确认真实操作影响。业务改动需当前画布整图验收通过，发布前确认。
- 排障或单节点测试按[调试](reference/debug.md)，先回放已有结果，避免重复执行。
- [工作区](reference/workspace.md)切换、[资源管理与历史](reference/cli.md)、[安装更新与旧版排查](reference/update.md)各按对应指南。
