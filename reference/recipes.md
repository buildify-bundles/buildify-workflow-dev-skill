# 编排骨架（spec）

先按 [design.md](design.md) 写需求卡、选好节点，再来这里找骨架。下面是 `scripts/build.mjs` 的 spec 示例，完整格式跑 `node $S/build.mjs --help`（不要读脚本源码）。**节点 `bundle` / `name`、参数键和出口名必须是当前环境 `catalog.mjs fetch` 实际返回的**，build 会对照目录核对，对不上就报 ERROR。环境里根本没有能覆盖需求的包时，不要用骨架硬编，按 [missing-bundle.md](missing-bundle.md) 处理。

```bash
S=<skill 目录>/scripts
node $S/catalog.mjs find 钉钉,dingtalk                       # 不确定包名时
node $S/catalog.mjs fetch -b buildify/core -n SchedulerNode,HttpRequestNode,JsFunctionNode -b buildify/dingtalk-bot -n SendMarkdownMsgNode
node $S/build.mjs spec.json -o flow.json
node $S/ship.mjs flow.json -p "$PROJ" --create "流程名" --worker "$WKR"   # check + validate + 新建 + 保存
```

spec 规则：

- 节点：`key`（spec 内引用）、`bundle`（可写 `包名@版本`）、`name`、`summary`（≤8 字）、`parameters`（只写要改的键，默认值脚本补）、`credentials`、`parent`（分组 key）、`disabled`。
- 边：`["from", "to"]` 默认出口 `Success`；`["from", "to", "Failure"]`；多个出口接同一下游写 `"Success,Failure"`；要改出口说明用对象 `{ "from", "to", "out", "description": { "Failure": "…" } }`。
- 分组框 `{ "key", "group": "模块名" }`；批注 `{ "key", "comment": "正文", "width": 480 }`（只在用户要求时加）。
- 不写 id、坐标、图标、label、出口对象，脚本都会补。分组只写 `group` 标题；脚本按出现顺序换色，背景、边框和名称同色，不用红色系。不写透明度和边框样式，用系统默认。

## 1. 定时 → 拉取 → 推送，失败告警

```json
{
  "direction": "TB",
  "nodes": [
    { "key": "cron", "bundle": "buildify/core", "name": "SchedulerNode", "summary": "每天8点",
      "parameters": { "zoneId": "Asia/Shanghai", "triggerType": "daily", "triggerHours": 8, "triggerMinutes": 0 } },
    { "key": "http", "bundle": "buildify/core", "name": "HttpRequestNode", "summary": "拉取预报",
      "parameters": { "url": "https://api.open-meteo.com/v1/forecast?latitude=39.90&longitude=116.41&daily=weather_code" } },
    { "key": "fmt", "bundle": "buildify/core", "name": "JsFunctionNode", "summary": "组装日报",
      "parameters": { "code": "// 组装钉钉日报\n// 入参：msg.output.body.daily；出参：{ title, text }\n\n// --- 1. 返回下游 ---\nreturn { title: '北京天气', text: JSON.stringify(msg.output.body.daily) };" } },
    { "key": "send", "bundle": "buildify/dingtalk-bot", "name": "SendMarkdownMsgNode", "summary": "发送日报",
      "parameters": { "title": "={{msg.title}}", "text": "={{msg.text}}" },
      "credentials": { "credentialsId": { "type": "DingTalkBotCredentials", "name": "用户点选的实例名" } } },
    { "key": "alarm", "bundle": "buildify/core", "name": "JsFunctionNode", "summary": "组装告警",
      "parameters": { "code": "// 接口失败时拼告警\n// 入参：msg.error；出参：{ title, text }\n\n// --- 1. 返回下游 ---\nreturn { title: '天气接口失败', text: msg.error.code + '：' + msg.error.message };" } },
    { "key": "send-alarm", "bundle": "buildify/dingtalk-bot", "name": "SendMarkdownMsgNode", "summary": "失败通知",
      "parameters": { "title": "={{msg.title}}", "text": "={{msg.text}}" },
      "credentials": { "credentialsId": { "type": "DingTalkBotCredentials", "name": "用户点选的实例名" } } }
  ],
  "edges": [
    ["cron", "http"],
    ["http", "fmt"],
    ["fmt", "send"],
    { "from": "http", "to": "alarm", "out": "Failure", "description": { "Failure": "天气接口失败时告警" } },
    ["alarm", "send-alarm"]
  ]
}
```

- HTTP 节点的结果在 `msg.output`（`statusCode` / `headers` / `body`）。JS 节点的返回值就是下游的整个 `msg`，所以钉钉节点写 `={{msg.title}}`。
- 失败分支的渠道以用户点名为准，见 [alerts.md](alerts.md)。凭证 `name` 必须是用户从 `project credentials` 点选的，不要因为只有一条就默认写上。
- 写入数据库的节点（如 MySQL）`SqlEditor` 字段用 `#{msg.xxx}`（值）和 `${msg.xxx}`（表名 / 列名），不要写 `{{ }}` 或 `=` 前缀，见 [expressions.md](expressions.md)。

## 2. HTTP 接口：校验 → 处理 → 应答（http 宏）

```json
{
  "nodes": [
    { "key": "api", "http": { "method": "GET", "path": "/orders/:id",
      "validate": ["pathParams.id", ["pathParams.id", "pattern", "^\\d{1,20}$"]] } },
    { "key": "find", "bundle": "buildify/mysql", "name": "ExecuteSqlNode", "summary": "查询订单",
      "credentials": { "credentialsId": { "type": "MySQLCredentials", "name": "用户点选的实例名" } },
      "parameters": { "sql": "SELECT order_no, status, amount FROM orders WHERE order_no = #{msg.pathParams.id} AND status <> 'deleted'" } },
    { "key": "found", "bundle": "buildify/core", "name": "IfNode", "summary": "找到订单",
      "parameters": { "type": "expression", "expression": "msg.output.rowCount > 0" } },
    { "key": "missing", "bundle": "buildify/core", "name": "WebhookResponseNode", "summary": "订单不存在",
      "parameters": { "responseType": "custom", "outputType": "json",
        "options": { "responseStatusCode": 404 }, "jsonValue": { "code": "ORDER_NOT_FOUND" } } },
    { "key": "reply", "bundle": "buildify/core", "name": "WebhookResponseNode", "summary": "返回订单",
      "parameters": { "responseType": "custom", "outputType": "json",
        "jsonValue": { "code": 200, "data": "={{msg.output.data}}" } } }
  ],
  "edges": [["api", "find"], ["find", "found"], ["found", "reply", "True"], ["found", "missing", "False"]]
}
```

- 宏展开成触发器（单方法、`responseMode=WebhookNode`、CORS 关闭）+ 校验 + 校验不通过的 400 应答（接 `Failure`，目录里有 `Invalid` 时接 `Invalid`）+ 每个还空着 Failure 的节点就近一份 500 应答；`["api", "find"]` 自动接在校验通过之后。要整条接口共用一个 500 应答写 `"errorShared": true`。规则见 [http.md](http.md)。
- 中间只放真正干活的节点（查库、调接口）。返回值只是拼几个字段时直接写在应答的 `jsonValue` 里（如 `{ "code": 200, "data": { "id": "={{msg.pathParams.id}}" } }`），不要另加一个只拼字段的 JS 节点。
- 按 [需求示例](design.md) 假设订单号唯一，状态非空，返回的 `data` 为数组。先核对 `ExecuteSqlNode`、`IfNode` 和 `WebhookResponseNode`，特别是判断节点是否透传查询结果。若判断会覆盖 `output`，先把查询数据保存到可透传的字段并调整应答引用。业务查空走 404，技术失败走宏的 500。
- 同一资源还要 POST（如创建订单）时再写一个宏，另起一段或另建一条流程，见第 5 节，不要按 `msg.method` 分流。
- 认证写宏的 `auth`，凭证写在宏节点的 `credentials`（槽 `httpBasicAuth` / `apiKey` / `jwtAuth`），按凭证三选一。
- `jsonValue` 是 `JsonExpressionInput`：整字段 `"={{msg.xxx}}"` 保留类型，要拼字符串才写 `"=[{{msg.type}}] {{msg.title}}"`。改成纯文本响应（`outputType: text`，字段 `textValue`）时变量写 `{{msg.title}}`。
- 配套 [验收用例](acceptance.md) 覆盖查询成功、查空、非法输入。访问地址与试跑见 [http.md](http.md)。

## 3. 条件分支：必要时复制节点

```json
{
  "nodes": [
    { "key": "hook", "http": { "method": "POST", "path": "/check",
      "validate": ["body.amount", ["body.amount", "type", "number"], ["body.amount", "min", 0]] } },
    { "key": "if", "bundle": "buildify/core", "name": "IfNode", "summary": "金额超限",
      "parameters": { "type": "expression", "expression": "msg.body.amount > 1000" } },
    { "key": "ok", "bundle": "buildify/core", "name": "WebhookResponseNode", "summary": "通过返回",
      "parameters": { "responseType": "custom", "outputType": "json", "jsonValue": { "pass": true } } },
    { "key": "no", "bundle": "buildify/core", "name": "WebhookResponseNode", "summary": "拒绝返回",
      "parameters": { "responseType": "custom", "outputType": "json", "jsonValue": { "pass": false } } }
  ],
  "edges": [["hook", "if"], ["if", "no", "True"], ["if", "ok", "False"]]
}
```

- IfNode 的出口是 `True` / `False` / `Failure`（label「是」/「否」/「失败」），`BooleanExpressionInput` 直接写 SpEL，不要 `{{ }}` 和 `=` 前缀。
- 本例假设非负金额严格大于 1000 时拒绝。用 999、1000、1001 核对 `pass` 依次为 true、true、false。缺金额或类型错误时返回 400，判断执行失败由宏返回 500。每条业务支路各接一颗应答。
- 想让某个出口的分支在左（`TB`）或上（`LR`），就把它的边写在前面。

## 4. 改已有流程

```bash
buildify --json workflow get-draft -p "$PROJ" -w "$WF" > draft.json
node $S/draft.mjs draft.json                     # spec 视图：节点 id、改过的参数、边；--node <id> 看某个节点的完整参数
node $S/build.mjs edit.json --base draft.json -o flow.json --fetch      # 只改参数时加 --no-layout
node $S/ship.mjs flow.json -p "$PROJ" -w "$WF"   # check + validate + save-draft
```

读 `draft.mjs` 的输出写 spec，不要把 `draft.json` 原文读进对话，也不要写 `node -e` 去解析它。

```json
{
  "nodes": [
    { "id": "n-qvsX4Sqs", "summary": "拉取预报", "parameters": { "timeout": 20 } },
    { "key": "wait", "bundle": "buildify/core", "name": "WaitNode", "summary": "稍等" }
  ],
  "edges": [["n-SxlNqYfG", "wait"], ["wait", "n-3gxcv7wx"]],
  "remove": ["n-SxlNqYfG_n-3gxcv7wx"]
}
```

只改参数（id 不变）：

```json
{ "id": "n-qvsX4Sqs", "summary": "拉取预报", "parameters": { "timeout": 20 } }
```

切换节点类型（换新 id，边跟着改；不要写 `remove`）：

```json
{
  "nodes": [
    { "id": "n-qvsX4Sqs", "bundle": "buildify/core", "name": "JsFunctionNode", "summary": "组装报文",
      "parameters": { "code": "// 入参：msg\n// 出参：下游整个 msg\n\n// --- 1. 返回 ---\nreturn msg;" } }
  ]
}
```

- `{ "id": 旧 id, … }` **不写 `name`**（或 `name`+包名与画布相同）：改这个节点，`parameters` 按键合并，`summary` / `credentials` / `parent` 覆盖，**旧 id 不变**。
- `{ "id": 旧 id, "bundle", "name": 新类型, … }`：`name` 或包名与画布不同时是**切换类型**。build 分配新的 `n-` id、按新类型表单重建 `data`（不合并旧参数），入边/出边改到新 id；旧 id 仍可写在边和 `parent` 里，会解析到新节点。切换后出边里新类型没有的出口会删掉，某条边一个出口都不剩就 ERROR——在 `edges` 里用旧 id 写上新出口即可。不要用 `remove` 再另起 key（那样边不会自动接上）。
- `remove` 一颗执行节点，又用新 key 建同 `name`、同包名的节点：类型没变就沿用被删节点的 id（后台算更新）。先认 spec 上的旧 id，再认唯一对上的 `summary`，该类型只剩一颗时即使改了 summary 也沿用。多颗对不上才 ERROR，把旧 id 写到节点上。这种替换会拆掉原来的边，要保留的边在 spec 里重写；只改参数别用 `remove`，写旧 id 原地合并。
- http 宏改已有接口时，触发器、校验、400 应答和这条链上唯一的 500 应答沿用旧 id。宏上写了触发器旧 id 就用它（改 path 时要写）；没写则按 path + method 对。画布上还有别的接口时，不要指望「只剩一个触发器」自动对上。已经按来源拆开的多份 500 不自动改，要改就按旧 id 写进 spec。
- 边两端可以写新节点的 key，也可以写旧节点 id。`remove` 写确实不要的旧节点 id（连同它的边一起删）或旧边 id。上面插入 WaitNode 的例子就是在两个节点之间插入一个节点，删的是边，不是同类型节点。
- `--base` 直接吃 `get-draft` 的整份响应。`--fetch` 会补拉草稿里已有节点的目录。
- 替换或重写整条流程也用 `--base`，能对上且类型没变的节点写旧 id。不要用空 spec 覆盖已有草稿。改节点职责时同步改 `summary`。沿用草稿的 `direction`；build 会整图重排，只改参数时加 `--no-layout`；用户手动调过布局时先问。
- 用户要看某一历史版本时用 `workflow get-version`，确认恢复后把那份 `workflowJson` 当 `--base` 走同样的流程。

## 5. 分组与多段

默认不分组；特别复杂的流程按功能模块分组（见 SKILL「写 spec」）。互不连线的几段（如两个独立接口）不用写坐标，build 按 spec 里的先后自动排开。

```json
{
  "nodes": [
    { "key": "g-query", "group": "查询" },
    { "key": "q-hook", "parent": "g-query", "bundle": "buildify/core", "name": "WebhookTriggerNode", "summary": "查询请求",
      "parameters": { "path": "/orders", "methods": ["GET"],
        "options": { "cors": { "enabled": false, "allowedOrigins": "*", "allowedMethods": ["GET"] } } } },
    { "key": "q-reply", "parent": "g-query", "bundle": "buildify/core", "name": "WebhookResponseNode", "summary": "返回订单" },
    { "key": "g-refund", "group": "退款" },
    { "key": "r-hook", "parent": "g-refund", "bundle": "buildify/core", "name": "WebhookTriggerNode", "summary": "退款请求",
      "parameters": { "path": "/refund", "methods": ["POST"],
        "options": { "cors": { "enabled": false, "allowedOrigins": "*", "allowedMethods": ["POST"] } } } },
    { "key": "r-reply", "parent": "g-refund", "bundle": "buildify/core", "name": "WebhookResponseNode", "summary": "返回结果" }
  ],
  "edges": [["q-hook", "q-reply"], ["r-hook", "r-reply"]]
}
```

- 一个模块一个框，组内每个节点写 `parent`；模块之间照常连边，可以跨框。分支跟着所在模块，不要再加框。
- 不要顺手给每个框加说明批注，用户要求时才加（见 [comment-node.md](comment-node.md)）。

**段多时拆给子任务。** 段与段之间没有边、超过 3 段或有一段明显更长时，可以按段拆给 `generalPurpose` 子任务。主代理先定好项目、流程、服务器、凭证、方向并跑完 `catalog.mjs fetch`；每个子任务只返回本段的 spec 片段 `{ "nodes": [], "edges": [] }`（key 加段前缀避免重名，边只连本段，不加批注和分组，不调用 ship / trial / release）。主代理合并成一份 spec 再跑 build。没有子任务能力时由主代理逐段写，规则相同。

## 6. 事务与幂等：下单扣库存

`POST /orders`：校验 → 一个事务里扣库存并建订单 → 按订单号回查 → 应答。规则见 [data-consistency.md](data-consistency.md)。这里用 `configType: "json"` 的 schema 写校验，所以手写了触发器和校验节点；用规则写时换成 http 宏即可。

```json
{
  "nodes": [
    { "key": "hook", "bundle": "buildify/core", "name": "WebhookTriggerNode", "summary": "下单请求",
      "parameters": { "path": "/orders", "methods": ["POST"], "responseMode": "WebhookNode",
        "options": { "cors": { "enabled": false, "allowedOrigins": "*", "allowedMethods": ["POST"] } } } },
    { "key": "check", "bundle": "buildify/core", "name": "ValidateNode", "summary": "校验参数",
      "parameters": { "configType": "json", "schema": {
        "body.orderNo": { "required": true, "type": "string", "pattern": "^[A-Za-z0-9_-]{1,32}$" },
        "body.skuId": { "required": true, "type": "integer" },
        "body.qty": { "required": true, "type": "integer", "min": 1, "max": 999 }
      } } },
    { "key": "bad", "bundle": "buildify/core", "name": "WebhookResponseNode", "summary": "参数错误",
      "parameters": { "responseType": "custom", "outputType": "json",
        "jsonValue": { "code": 400, "msg": "参数不合法", "errors": "={{msg.output.errors}}" },
        "options": { "responseStatusCode": 400 } } },
    { "key": "tx", "bundle": "buildify/mysql", "name": "TransactionExecuteNode", "summary": "扣库存建单",
      "credentials": { "credentialsId": { "type": "MySQLCredentials", "name": "用户点选的实例名" } },
      "parameters": { "steps": [
        { "sql": "UPDATE stock SET qty = qty - #{msg.body.qty}\nWHERE sku_id = #{msg.body.skuId} AND qty >= #{msg.body.qty}\n  AND NOT EXISTS (SELECT 1 FROM orders WHERE order_no = #{msg.body.orderNo})" },
        { "sql": "INSERT INTO orders (order_no, sku_id, qty, status)\nSELECT #{msg.body.orderNo}, #{msg.body.skuId}, #{msg.body.qty}, 'created' FROM DUAL\nWHERE ROW_COUNT() > 0" }
      ] } },
    { "key": "txFail", "bundle": "buildify/core", "name": "WebhookResponseNode", "summary": "下单失败",
      "parameters": { "responseType": "custom", "outputType": "json",
        "jsonValue": { "code": 500, "msg": "下单失败，请稍后重试" },
        "options": { "responseStatusCode": 500 } } },
    { "key": "find", "bundle": "buildify/mysql", "name": "ExecuteSqlNode", "summary": "回查订单",
      "credentials": { "credentialsId": { "type": "MySQLCredentials", "name": "用户点选的实例名" } },
      "parameters": { "sql": "SELECT order_no, sku_id, qty, status FROM orders WHERE order_no = #{msg.body.orderNo}" } },
    { "key": "exists", "bundle": "buildify/core", "name": "IfNode", "summary": "订单已建",
      "parameters": { "type": "expression", "expression": "msg.output.rowCount > 0" } },
    { "key": "ok", "bundle": "buildify/core", "name": "WebhookResponseNode", "summary": "返回订单",
      "parameters": { "responseType": "custom", "outputType": "json",
        "jsonValue": { "code": 200, "data": "={{msg.output.data}}" } } },
    { "key": "noStock", "bundle": "buildify/core", "name": "WebhookResponseNode", "summary": "库存不足",
      "parameters": { "responseType": "custom", "outputType": "json",
        "jsonValue": { "code": 409, "msg": "库存不足" },
        "options": { "responseStatusCode": 409 } } }
  ],
  "edges": [
    ["hook", "check"], ["check", "bad", "Failure"], ["check", "tx"],
    ["tx", "txFail", "Failure"], ["tx", "find"], ["find", "exists"],
    ["exists", "ok", "True"], ["exists", "noStock", "False"],
    ["find", "txFail", "Failure"], ["exists", "txFail", "Failure"]
  ]
}
```

- **两步在同一个事务里，任何一步 SQL 报错都整体回滚**（如 `order_no` 唯一索引冲突）。库存不够或订单号已存在时，第一步影响 0 行不算错误，第二步靠 `ROW_COUNT() > 0` 跟着不插入，数据不变。
- **幂等**：同一订单号重复请求时第一步不再扣库存，回查能查到已有订单，直接返回 200。`orders.order_no` 要有唯一索引兜住并发重复，冲突时走 `Failure`，客户端重试会拿到已有订单。
- 事务后的结果以回查为准，不要依赖事务节点的输出判断建单成没成。
- 校验节点的出口以目录为准：这里按只有 `Success` / `Failure` 写，不合法走 `Failure` 回 400；目录里有 `Invalid` 时改成 `["check", "bad", "Invalid"]`，再加一条 `["check", "txFail", "Failure"]`。
- 手写触发器时 Failure 要自己接：这里事务、回查、判断的 `Failure` 都指向同一个 500 应答。它是收口节点，build 默认按来源各复制一份，每份只接一条入边，线不会拉到主链尽头。用 http 宏时这一步自动完成。
- 扣库存、建单之外还要调支付等外部系统时，外部调用放在事务之后，按 [data-consistency.md](data-consistency.md)「跨系统」先记状态再调用。
- 本例约定同一订单号始终代表同一请求。若同号不同商品或数量要拒绝，回查后先比对请求内容再决定返回。事务报错时扣库存和建单一起回滚。提交后回查或判断失败也可能返回 500，此时订单可能已经生效，应按原订单号核实结果。
