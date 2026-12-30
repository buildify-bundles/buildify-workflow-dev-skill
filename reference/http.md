# HTTP 接口

## 用 http 宏写入口

在 spec.nodes 写一个宏。边 `["api","work"]` 从校验成功后接业务。每个方法独立一段或独立流程。仅用户或协议要求时手写多方法触发器并说明原因。

```json
{ "key": "api", "http": { "method": "GET", "path": "/orders/:id",
    "validate": ["pathParams.id", ["pathParams.id", "pattern", "^\\d{1,20}$"]] } }
```

- **先校验再查库、写入或外调。** 只校验实际使用项，字段写 `pathParams.id`、`query.page`、`body.userId`。依次验证必填、类型、格式和范围。可选项加 `{"skipIfMissing":true}`，跨字段规则再用 If 或 JS。无入参或明确免校验才写 `"validate":[]`。原字段仍在 msg 根，结果在 msg.output。汇报校验字段和规则。
- **每条等待路径恰好应答一次。** 默认 WebhookNode 模式，未到 WebhookResponseNode 会等到超时（默认 5000ms，504）。校验错误 400 返回 `msg.output.errors`。目录有 Invalid 就接 Invalid，规则故障 Failure 接 500。仅两出口时 Failure 接 400，核对 `output.valid=false`。
- **业务拒绝与技术失败分开。** If、Switch 每个分支自己接应答。宏为未接的 Failure 就近生成独立 500，应答体可用 `onError` 自定义，false 关闭。不要泄露内部异常。特定异常自行连边。仅明确要求才用 `errorShared:true` 共用并说明。示例用 `node "$S/guide.mjs" recipes 2`。

## 认证、验签与跨域

受限数据或写入先确认谁可访问。`http.auth` 写认证方式，宏节点 credentials 按[凭证](credentials.md)选择，触发器已认证则不重复验证。

| auth | 槽及用途 |
|---|---|
| none | 已允许匿名或网关已鉴权 |
| httpBasic | httpBasicAuth（HttpBasicAuth） |
| apiKey | apiKey（HeaderAuth），固定请求头，无需原文验签 |
| jwtAuth | jwtAuth（JwtAuth），Authorization Bearer |

IP 限制用 `http.parameters.options.acl`。微信支付、支付宝、Stripe 等依赖原始字节的回调用渠道专用触发器。普通 Webhook 拿不到原文，下游无法补验。没有专用能力按[验签回调](missing-bundle.md)处理。「处理完再返回」时 Success 末端接 WebhookResponseNode。其他协议仅在无对应触发器认证方式时选实际可用的下游校验节点。

默认关闭 CORS。明确要求才设 `http.cors.allowedOrigins`，每行一个指定来源，缺失先问，不填 `*`。仅带 Cookie 时开 allowCredentials。allowedHeaders 限实际请求头，包含必要认证头。开启时汇报来源。

## 访问地址

`trial.mjs` 探测 worker 的 accessUrls，使用测通的 BASE。正式地址 `BASE/path`，测试 `BASE/@test/path`。未知时给方法、路径并提示「节点管理」设置。只有用户要求才加[接口批注](comment-node.md)，每接口一张，不含密钥。

## 试跑（步骤 9）

按[验收](acceptance.md)运行。CLI 1.6 经 WebSocket 收集事件，脚本等待启动后自动发请求。仅 `--manual` 按提示人工调用。入站认证用用户提供的 `--header` 或人工调用，不猜密钥、不提取凭证明文。

- 退出 5 说明离线或地址不通。列出探测结果，提供处理后重测、`--base` 指定地址、更换服务器或只存草稿。换服务器按 [CLI](cli.md) 确认绑定。
- `--base` 只影响 HTTP 地址。连接异常先[调试](debug.md)并核实已发生的写入。测试调用方只收到接收确认，业务码和正文核对应答预览。按[交付](delivery.md)决定能否发布。
