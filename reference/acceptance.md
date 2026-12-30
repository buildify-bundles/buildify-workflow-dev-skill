# 从业务规则写验收用例

新建和改业务用 `--cases` 验收。只改显示且此前已试跑通过或已发布的流程默认跳过，用户说要测时照测。首次发布、历史草稿有未经验证的业务改动时，按业务改动验收。只要草稿时可在本地检查用例。

## 先写预期

从用户的样例、测试记录、接口合同和业务规则推导结果。正常、业务拒绝、输入错误、关键边界和重复执行各选有区分度的输入。改已有时加一条受影响的旧路径。写入要核实结果和次数，例如用同一订单号再请求，核对返回原订单和库存未再次扣减。只返回同一个订单号无法证明库存正确。

下面沿用 [订单查询](design.md) 和 [HTTP 骨架](recipes.md)。假设订单 `1001` 已支付，金额是数字 128，`99999999` 不存在。实际使用时替换为已核实的样本，已删除订单另用已知数据验一次。

```json
[
  {
    "name": "客服查到订单状态和金额",
    "request": { "pathParams": { "id": "1001" } },
    "expect": [
      { "node": "查询订单", "exit": "Success", "path": "output.rowCount", "value": 1 },
      { "node": "返回订单", "path": "output.statusCode", "value": 200 },
      { "node": "返回订单", "path": "output.body.data.0.order_no", "value": "1001" },
      { "node": "返回订单", "path": "output.body.data.0.status", "value": "paid" },
      { "node": "返回订单", "path": "output.body.data.0.amount", "value": 128 }
    ],
    "notRun": ["订单不存在", "参数错误"]
  },
  {
    "name": "合法编号查无记录",
    "request": { "pathParams": { "id": "99999999" } },
    "expect": [
      { "node": "查询订单", "exit": "Success", "path": "output.rowCount", "value": 0 },
      { "node": "订单不存在", "path": "output.statusCode", "value": 404 },
      { "node": "订单不存在", "path": "output.body.code", "value": "ORDER_NOT_FOUND" }
    ],
    "notRun": ["返回订单"]
  },
  {
    "name": "非法编号在查库前被拦截",
    "request": { "pathParams": { "id": "abc" } },
    "expect": [
      { "node": "参数错误", "path": "output.statusCode", "value": 400 },
      { "node": "参数错误", "path": "output.body.errors.0.field", "value": "pathParams.id" }
    ],
    "notRun": ["查询订单", "返回订单"]
  }
]
```

## 写法

- `name` 说明业务结果。`expect` 至少一项核对 `path`。`node` 用画布 `summary` 或 id，同名会匹配多颗，需区分时用 id。`exit` 写实际出口。`notRun` 列禁止执行的节点，如校验失败时的写库、推送。已执行但影响 0 行用 `output.affectedRows = 0`。
- `path` 相对输出 payload，用点号取数组下标。触发器和 JS 直接写字段名，普通节点通常写 `output.xxx`。只写路径默认 `exists`，写 `value` 默认 `eq`。支持 `eq ne gt gte lt lte contains exists notExists`。能确定值时写精确值，特别是 0、false 和字符串编号。
- **HTTP** 等待 Webhook 应答的用例在同一应答节点核对 `output.statusCode` 和 `output.body` 的业务字段。直接核对整个 `output.body` 时要比对正文值，仅检查正文存在会被拒绝。空响应、重定向、文件按实际预览核对状态和可观察结果。`/@test` 的接收确认只证明请求送达。`request` 中写了的 `pathParams / query / body / headers` 会整块替换默认值，尤其要写全请求体。多入口明确写 `method` 和 `path`，按接口各自覆盖合法和非法请求。
- **定时、手动**不写 `request`。一次命令只执行一次，所有用例核对同一次结果。需要不同初始数据时分开执行，保存各次证据。多条输出中每个断言有一条符合即可。要证明同一条记录的多个字段，用 `contains` 核对完整数组元素或先按业务键汇总。要证明整批都成功，核对总数、成功数和失败数。

## 检查和试跑

1. 把 `cases.json` 放在 `flow.json` 旁，运行 `node "$S/trial.mjs" flow.json --cases cases.json --check-only`。本地检查引用、路径可达性和断言写法，不发请求。它不能证明条件一定命中、字段存在或业务正确。
2. 真实试跑前确认数据和副作用。HTTP 每条用例发一次请求，按顺序安排依赖用例。单入口的校验未被用例覆盖时脚本还可能补发反例。写操作和多入口优先显式列全反例并加 `--no-invalid`，避免额外请求。需要真实回调、断网或并发等条件而无法安全复现时列入「未验证」。
3. 运行 `node "$S/trial.mjs" flow.json -p P -w W --worker WKR --cases cases.json`。失败时用 `result.mjs test-run test-run-case-1.json --flow flow.json --node 节点 --path output.body` 定位首个偏差。非 HTTP 用 `test-run.json`。按业务依据修正测试数据或流程，避免放宽期望值。
4. 按 [汇报](report.md) 用本次 `acceptance.json` 和命令退出状态报告已验证的结果。附加反例失败也算失败。明确列出推测和未验证项，保留关键缺口时先停在草稿。
