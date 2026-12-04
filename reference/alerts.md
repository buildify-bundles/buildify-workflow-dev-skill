# 通知与失败告警

- 失败告警的渠道以用户点名为准。没点名就问，选项是本流程已经在用的通知方式。不要把成功路径上的钉钉、飞书、邮件全部复制到失败分支；成功路径已有的通知不要因此删掉或改格式。
- 几个节点的 `Failure` 接同一个告警时，这个告警是收口节点，build 默认按来源各复制一份（含它独占的下游），线不拉到主链尽头，spec 不用写 `perSource`。用户明确要统一一个告警节点时写 `"perSource": false`，并说明线会变长。
- 每份告警尽量只有一颗发送节点：正文直接写在发送节点的文本字段里（如 `{{msg.error.code}}：{{msg.error.message}}`）。「组装告警 → 发送」两颗一条链按来源复制后，相邻两份会互相交叉，build 会报连线交叉。正文确实要分支或拼复杂结构（如飞书卡片）时才加 JS 组装，交叉 WARNING 在汇报里说明原因。
- `HttpRequestNode` 走 Failure 时上游字段还在，另带 `msg.error`（`code`、`message`，有时有 `statusCode`）。告警正文把 `code` 和 `message` 写在一起（如 `HTTP_IO_ERROR：ConnectException`）。
- 飞书卡片 `lark_md` 只稳定支持加粗、换行、链接。钉钉和飞书正文分开组装，失败告警 header `template` 用 `red`。见 [expressions.md](expressions.md)「飞书卡片与失败原因」。
- 要试跑失败出口时，另用一份**不保存**的画布把请求地址改成连不上的地址再试跑，草稿里仍是原地址。
