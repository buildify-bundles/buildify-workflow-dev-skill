# 业务验收

按用户样例、合同与真实测试记录选取正常、拒绝、非法、边界、重复及受影响的旧路径。写入核对实际结果与次数，重复返回同一个订单号无法证明库存未再扣减。发布条件见[交付](delivery.md)。

## 写法

- `cases.json` 为数组。每项写 name、expect，可加 notRun 禁止执行的节点。expect 至少核对一条 path。node 用 id 或 summary，同名会一起匹配。exit 写真实出口。影响零行用 `output.affectedRows` 核对。
- path 相对 payload，数组下标用点号。触发器和 JS 取根字段，普通节点通常取 output 下字段。只给路径默认 exists，有 value 默认 eq。op 支持 `eq ne gt gte lt lte contains exists notExists`。注意 0、false、字符串编号的类型。
- 等待 HTTP 应答时在同一节点核对 output.statusCode 具体值和 output.body 业务字段，整段正文须比较值。空响应、文件和重定向至少核对状态。`/@test` 只返回接收确认。request 的 pathParams、query、body、headers 逐块替换默认值。多入口写 method 和 path。
- 非 HTTP 不写 request，同轮共用一次结果，不同初始数据分轮保存证据。每条断言独立匹配任一输出。验证同一记录用 contains 比对完整数组元素或先按键汇总。整批核对总数、成功数和失败数。

## 检查和试跑

1. `node "$S/trial.mjs" flow.json --cases cases.json --check-only` 离线核对引用、可达性和写法。
2. 确认真实数据和副作用。HTTP 每条用例各试跑一次，按依赖排序，单入口可能补发反例。写操作和多入口主动列全反例并加 `--no-invalid`。
3. `node "$S/trial.mjs" flow.json -p P -w W --worker WKR --cases cases.json`。不要混用 `--start-node`。超时、取消或通信失败会停止后续请求。部分事件不能证明 notRun，截断预览不能证明字段缺失。失败按[调试](debug.md)回放本轮 file，不放宽预期。
4. 用退出状态与 acceptance.json [汇报](report.md)。附加反例失败也算失败，skipped、真实回调、并发等未核实项标为未验证。

## 订单查询示例

配合[HTTP 骨架](recipes.md)第 2 节，实际替换为已核实的样本，已删除订单另测。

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
