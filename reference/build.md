# 编排

每个流程单独建目录。下文脚本用 `node "$S/脚本名.mjs"`，优先看摘要，缺参数查 `--help`。不读源码、缓存或整份响应，不另写解析器。

## 0. 定结果

用业务样例写清输入、数据来源、条件、动作或禁止动作、结果和验收。先查合同、仓库和草稿，只问影响结果的缺口，相关选项一次问清。小改只列变化和回归点。多分支、写入、批处理或需求不清先按[设计](design.md)推演。仅改显示跳过业务设计。

## 1–5. 核对环境与节点

- **离线**跳过下列在线查询。用 `catalog.mjs show -b 包 -n 节点 --dir DIR`，生成时加 `--offline --dir DIR`，再 `check.mjs flow.json --catalog-dir DIR` 和 `draft.mjs flow.json --dir DIR`。缺目录列缺项，不联网补。
- **在线**用 `prepare.mjs [-p 项目] [--flow 名称] [-b 包]`。沿用已定项，选择不明、切换或退出 2 看[工作区](workspace.md)，出现 `Skill:` 看[更新](update.md)。新建前说明工作区、项目、流程名和服务器。改已有先查 `workflow workers` 及 `buildify --json workflow get-draft -p P -w W > draft.json`，用 `draft.mjs draft.json [--node id]` 看现状。
- **在线选型**用 `catalog.mjs doc -b buildify/core --section 选型口诀`，用 `find 关键词,同义词`、`fetch -b 包 -n 节点,节点` 核实版本、触发方式、参数、凭证和出口。含义不清加 `--hints` 或查 `doc -b 包 --node 节点`。遵守指定做法，优先专用节点、同包 ApiCall、能覆盖协议与鉴权的 HttpRequestNode。查询失败先排环境权限。确实[缺能力](missing-bundle.md)先提方案，授权后交给 `buildify-bundle-dev`，发布后重新 fetch。只为生效的空槽[选凭证](credentials.md)。

## 6. 生成与复核

`spec.json` 写 `nodes` 和 `edges`。新节点用 `key,bundle,name,summary,parameters`，边写 `["起点","终点","出口"]`，默认 Success。同一对节点只连一条边，语义相同的出口逗号合写。用 `node "$S/guide.mjs" recipes 2` 只取所需[示例](recipes.md)，1 定时通知、2 HTTP、3 条件、4 修改、5 分组、6 事务。其他文档同理，如 `guide.mjs expressions 速查`。

- `build.mjs spec.json -o flow.json`。改已有加 `--base draft.json`，用旧 id 写差异，纯参数加 `--no-layout`。仅组内重排用 `layout.mjs --group`，整图重排手调布局先确认。脚本无法表达才按[画布](flow-json.md)手改、`check.mjs --fix` 后排版。无 Node 看[手动布局](layout-manual.md)。
- 逐入边核对类型。触发器读 `msg.xxx`，普通结果常在 `msg.output`，JS 返回替换 `msg`。[表达式](expressions.md)按表单控件选，JSON 整字段 `={{msg.xxx}}`，布尔直接写 SpEL，SQL 值用 `#{…}`。JS 限复杂计算或拼装，中文注释入参、出参和步骤。
- [HTTP](http.md) 用 `http` 宏先校验，等待应答的路径各返回一次。原文验签找渠道触发器。按需查[事务与幂等](data-consistency.md)、[告警](alerts.md)。
- 默认 TB，横向 LR，已有沿用。主线顺直，分支就近结束，`summary` ≤8 字。复杂模块用 `group` 和 `parent`，仅按要求加[批注或接口文档](comment-node.md)。新应答或多路纯失败收口默认按来源拆开，明确要求共用才设 `perSource:false` 或 `errorShared` 并说明。拆已有收口先征得同意，设 `perSource:true`，核实动作次数不变。
- 修 ERROR，逐条评估 WARNING，调整交叉分支并说明保留项。用 `draft.mjs flow.json` 对照原图，沿正常、拒绝、异常路径核对可达性、循环退出、写入及应答次数。按[交付](delivery.md)预检用例，离线到此停止。
