# 校验、验收与发布

按请求从对应阶段开始。复用已有流程先核对[工作区](workspace.md)、项目 P、服务器 WKR、流程 W 和最新草稿。`-f` 或脚本文件参数决定试跑画布，`-w` 仅提供试跑日志上下文。脚本均用 `node "$S/脚本名.mjs"`。

## 7–8. 校验与保存

- 有用例先 `trial.mjs flow.json --cases cases.json --check-only`，只查引用、可达性、断言。写法见[验收](acceptance.md)。
- `ship.mjs flow.json -p P` 选一种模式。仅校验用 `--validate-only`，保存已有用 `-w W`，新建用 `--create 名称 --worker WKR`。凭证延后加 `--credentials-later`，只存草稿。
- 退出 1 修正重建，只有环提示时确认进展和退出条件。3 查参数、文件、CLI。4 先核实是否已创建，沿用已有 id。冲突用 `latest-draft.json` 重放差异，避免覆盖他人修改。

## 9. 试跑

确认测试数据、次数及写库、通知、外调影响。按[验收](acceptance.md)运行 `trial.mjs flow.json -p P -w W --worker WKR --cases cases.json`。写操作显式覆盖反例并加 `--no-invalid`。CLI 1.6 自动连接 WebSocket，脚本等启动信号再调 `/@test`，不要重复发送。退出 5 查 [HTTP](http.md)，其余失败按[调试](debug.md)先回放，核实已发生的写入。修复后重新校验、保存并按原预期回归。

## 10. 发布与汇报

首次发布或业务变更要求当前画布整图带用例退出 0，核对 `acceptance.json` 和附加反例。超时、仅跑通、单节点成功或关键证据不足停在草稿。只有排版、分组、批注、标题变化且此前已通过试跑或发布时默认免测，用户要求则测。涉及参数、表达式、SQL、凭证、启停、出口或连线均按业务改动处理。

沿用指定版本或用 `release.mjs --stamp` 建议版本，拟一句说明。确认「按此发布 / 发布但不要说明 / 先不发布」，允许修改。确认后对同一服务器运行 `release.mjs -p P -w W --worker WKR --version-name V [--remark 说明]`。按[汇报](report.md)用本次摘要列实际阶段、服务器、凭证、验收证据和未验证项，失败带服务器 message，不重复查询部署记录。
