# 调试 Buildify 试跑

先核对画布、用例、profile、项目和服务器。只诊断时不保存或发布。`$S` 是技能的 scripts 目录。优先使用已有证据，真实执行前确认数据和副作用。

## 离线回放

从本次 `acceptance.json` 失败项读 problems、assertions 和 file，按 executionId 区分轮次。跳过项不读旧文件。HTTP 用例对应 test-run-case-N.json，自动反例用 test-run-invalid.json，普通试跑或非 HTTP 用例看 test-run.json。

```bash
R=test-run-case-1.json
node "$S/result.mjs" test-run "$R" --flow flow.json --events
node "$S/result.mjs" test-run "$R" --flow flow.json --node "返回订单" --path output.body.id
```

1. **终态**。CLI 退出 0 或 ok=true 只说明取到结果。看 data.success、reason、error。workflow.failed、canceled、timeout 或 completed 带 success=false 都未通过。缺终态且 reason=timeout 只拿到了部分结果，不能据此认定动作未发生。
2. **路径**。`--events` 是 result.mjs 的本地回放，超 40 条显示首尾，可加 `--node` 按 id 或唯一标题筛选并保留终态。旧结果无事件就去掉 `--events` 看汇总。node.running.output 看出口，failed 查错误，completed 表示节点结束。并行事件会交错，结合连线和业务键定位第一处偏差。
3. **字段**。`--path` 相对每条输出 payload。出现 `__truncated` 用 `--path __limits` 查范围，缩小样本或核实真实结果。失败时查看部分记录也退出 1。例：预期订单 1001 返回 200 却走 400，依次核对触发器 pathParams.id、校验 output.valid 和 output.errors。收到字面量 `:id` 就改请求，收到合法字符串仍失败就查规则。Failure 可能是预期拦截，保留原业务期望。

## 最小复现

```bash
node "$S/trial.mjs" flow.json -p P -w W --worker WKR \
  --start-node "整理订单" --inputs '[{"pathParams":{"id":"1001"},"output":{"amount":120}}]'
node "$S/result.mjs" test-run test-run-node.json --flow flow.json --node "整理订单" --path output.amount
```

`--inputs` 是非空 JSON 数组，每项一条脱敏上游消息，去掉 relation、payload 外壳。脚本只提交启用的非触发目标节点与空连线，原图不变，不探测 Webhook。目标节点自身仍可能产生真实写入。依赖上下文、合流、触发器或回调时用整图。复现单次 HTTP 改用 `--request '{"pathParams":{"id":"1001"}}' --no-invalid`，不带节点参数。修复后按[交付](delivery.md)重新校验和整图验收。

## WebSocket 与取消

用 `buildify version`、`buildify help test` 核对版本。CLI 1.6 的 workflow test-run 自动准备会话、连接事件 WebSocket、启动 worker，无需 `--ws` 或添加业务节点。启动后 stderr 给出 `executionId=…`，结束后 stdout 返回聚合 JSON，两路分开。`wsUrl` 含短期令牌，禁止记录。旧版 HTTP 沿用延时等待。

| 现象 | 检查 |
|---|---|
| 无启动信号 | 核对权限、worker 和画布。WebSocket 握手失败查 DNS、TLS、代理 Upgrade。`--base` 只改 HTTP 地址 |
| 已启动但无触发输出 | [HTTP](http.md) 仍需 `/@test`，脚本自动调用，只有 `--manual` 需人工发。查方法、路径、认证和 worker |
| 有输出但不结束 | 查最后分支、等待汇合、回调、循环与外部依赖。CLI 可重连，避免另起一轮。`--timeout` 默认 60 秒，至少 5 秒，外层命令留准备和收尾时间 |
| 超时或断线 | reason=timeout 时 CLI 尝试取消。核实实际状态和写入，取消不会回滚。仍在运行且要停止时按原工作区、项目、worker 和本次执行号取消 |

```bash
buildify --json --profile NAME workflow cancel-test -p P --execution-id EXECUTION_ID --worker WKR
```

[汇报](report.md)写实际范围、第一处偏差、修复、复测和未验证项，隐藏认证头、令牌、完整消息与内部标识。
