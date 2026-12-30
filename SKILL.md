---
name: buildify-workflow-dev
description: >-
  将业务描述、接口文档或已有草稿编排成 Buildify 工作流，使用已安装的 Bundle 节点、
  buildify CLI 和本地脚本生成或修改 flow.json、校验、保存草稿、试跑验收和发布。
  适用于 Buildify 流程设计与排障、Webhook 接口与回调、定时数据同步、分支与批处理、
  通知告警、画布排版，以及相关工作区、项目、服务器、凭证和部署版本管理。也用于更新本技能和排查本地版本未生效。
  Use for designing, editing, testing or deploying Buildify workflows.
---

# Buildify 流程编排

先确定用户怎样判断业务完成，再决定需要哪些节点、数据和出口。按用户要求的交付阶段推进。

| 用户要做什么 | 从哪里开始，做到哪里 |
|---|---|
| 只梳理需求、评审、给方案 | 读 [设计](reference/design.md)，给出业务路径、待定项和验收场景。需要验证具体能力时查目录。仅凭文字设计时标明哪些能力待核实 |
| 新建或改业务 | 走下方 0–10。只要 spec / 画布就停在本地，只校验用 `ship.mjs --validate-only`，只保存草稿停在 8，只试跑或先不发布停在 9 |
| 改已有、排障 | 先定位并读草稿，按 [改已有流程](reference/recipes.md#4-改已有流程) 做最小修改。根据失败用例找第一处预期与实际不一致的输出。仅诊断时给出原因和修改点 |
| 只改显示 | 排版、分组、批注、标题不影响执行时，跳过需求卡和默认试跑。改参数、SQL、表达式、凭证绑定、启停、出口或连线均算业务改动。混合修改按业务处理 |
| 只查状态、改名、管理服务器或凭证、删除、查历史、切换项目 | 按 [CLI](reference/cli.md)、[工作区](reference/workspace.md) 或 [凭证](reference/credentials.md) 执行对应操作，遵守各项确认要求 |
| 试跑已有流程、发布已有草稿 | 分别从 9、10 开始。先核实目标草稿和可用的验收证据 |
| 更新本技能、本地安装未生效、出现多个同名入口 | 按 [版本与更新](reference/update.md) 核对实际目录、版本和文件。优先使用正式入口，跳过备份目录 |

## 工具与上下文

`$S` 指本技能目录下的 `scripts`，Node 18+，无需安装依赖。用 `buildify --json` 访问平台。每个流程用独立工作目录保存 spec、画布、用例和本次结果。多工作区时所有命令和脚本都传同一 `--profile`。Buildify 密钥不进命令行参数、仓库、`.env` 或回复。仅用户明确要求时才 `config use`。

编排时先用 `node "$S/脚本名.mjs" --help` 和脚本摘要。用 `draft.mjs`、`result.mjs` 查看草稿和试跑结果，不读脚本源码、目录缓存或整份原始响应，不另写解析脚本。命令不清楚查 `buildify help <topic>`。下列参考按场景读取。

**离线交付**时跳过平台查询、保存和运行。用指定的本地目录代替步骤 1–5 的在线发现，`catalog.mjs show -b 包 -n 节点 --dir DIR` 核对能力，`build.mjs spec.json -o flow.json --offline --dir DIR` 生成，`check.mjs flow.json --catalog-dir DIR` 校验，按第 6 步预检用例。目录不全时列出缺项和可完成的设计。

## 0. 确定交付结果

新建或改业务先读 [设计](reference/design.md)。结合用户原话、样例、接口定义、仓库和已有草稿，说明**谁在什么条件下得到什么结果，哪些动作不能发生**。先做能消除疑问的只读查询，可提前做 1–4。

- 目标清楚时用一条简短需求卡概括输入、规则、数据来源、异常和验收，直接继续。小改动只说明变化和回归点。
- 缺口会改变结果时，给出具体选项和差异。优先澄清决定流程方向的问题，独立且已知的缺口合并问。查得到的事实和已确认的选择直接用。等待时可继续独立设计，依赖未定信息的操作先停下。
- 对每条关键规则写出「条件 → 动作或禁止动作 → 业务结果 → 如何验证」。多分支、写入或跨系统时按 [设计](reference/design.md) 推演边界、重复和失败，先定路径再选节点。

## 1–3. 定位工作区、项目、流程和服务器

按 [工作区](reference/workspace.md) 跑 `node "$S/prepare.mjs" [-b 包] [--flow 名称]`，确定工作区、项目、流程和服务器。退出 2 处理密钥，出现 `Skill:` 按 [更新](reference/update.md) 处理。改已有先 `buildify --json workflow get-draft -p P -w W > draft.json`，用 `draft.mjs draft.json [--node id]` 看现有逻辑。

## 4. 选节点并核实能力

按业务步骤查 `catalog.mjs doc -b buildify/core --section 选型口诀`，用 `catalog.mjs find 关键词,同义词` 和 `catalog.mjs fetch -b 包 -n 节点,节点` 核对当前版本、触发方式、参数、凭证、出口。含义不清加 `--hints` 或 `catalog.mjs doc -b 包 --node 节点`。示例只供查找，所有名称和能力以当前目录为准。

遵守用户指定的做法。优先专用节点 → 同包 `…ApiCall` → 可完整覆盖协议与鉴权的 `HttpRequestNode`。JS 只做现成节点难以表达的计算和拼装。分页、并行、汇总、限流、重试看 [选节点](reference/design.md#选节点)。

缺能力时按 [缺包或节点](reference/missing-bundle.md) 说明缺口、拟方案、确认授权，交给 `buildify-bundle-dev` 建包或补节点并发布。回来重新 fetch 核实真实版本与表单后再编排。查询失败先排查环境和权限。

## 5. 绑定凭证

只处理生效且尚未绑定的凭证槽。按 [凭证](reference/credentials.md) 让用户选已有实例、现在创建或使用时再选。后者保存时加 `--credentials-later` 并停在草稿。

## 6. 生成画布，按业务路径复核

按 `build.mjs --help` 写 `spec.json`，参考 [编排骨架](reference/recipes.md)。运行 `node "$S/build.mjs" spec.json -o flow.json`。改已有加 `--base draft.json`，用旧 id 写变更，纯参数改动加 `--no-layout`。仅组内重排用 `layout.mjs --group`，整图重排用户手调过的布局前先确认。脚本表达不了时才按 [画布字段](reference/flow-json.md) 手改并跑 `check.mjs --fix` 和排版。没有 Node 时看 [手动布局](reference/layout-manual.md)。

- 从返回、写库或通知需要的字段倒推来源，再沿每条入边验证类型和层级。触发器字段在 `msg.xxx`，普通节点结果通常在 `msg.output`，`JsFunctionNode` 返回值替换整个 `msg`。按 [表达式](reference/expressions.md) 的 `uiComponent` 选语法，JSON 整字段用 `={{msg.xxx}}` 保留类型，布尔表达式直接写 SpEL。SQL 值用 `#{…}`，JS 写中文入参、出参和分段注释。
- 正常、业务拒绝、技术失败分别推演。每个执行节点应从对应入口可达。每次循环都要有进展和退出条件。核对一条输入会产生几条输出、几次写入和几次应答。写入读 [事务与幂等](reference/data-consistency.md)，告警读 [通知](reference/alerts.md)。
- 按 [HTTP](reference/http.md) 用 `http` 宏，先校验再执行业务。确认所有等候应答的路径恰好返回一次，逐个核对状态码、正文及失败出口。原始报文验签先找渠道触发器。
- 默认竖排 `TB`，横排 `LR`，已有沿用原方向。主路径顺直，分支就近结束，`summary` 用 ≤8 字说明职责。复杂流程按模块分组，组内写 `parent`。仅用户要求时加 [批注或接口文档](reference/comment-node.md)。
- 同一对节点只连一条边，只有处理语义相同时才合写出口。新建共用应答或多路纯失败收口默认按来源拆开。用户要求共用才设 `perSource: false` 或 `errorShared` 并说明。已有收口先征得同意再 `perSource: true`。按交叉提示调整分支顺序，复制前核实不会重复写入或改变汇总次数。

修正所有 ERROR，逐条判断 WARNING，修复会改变结果的问题，说明有意保留的例外。用 `draft.mjs flow.json` 复核展开后的路径和旧流程差异。用例准备好后，先 `node "$S/trial.mjs" flow.json --cases cases.json --check-only` 离线核对，写法见 [验收](reference/acceptance.md)。

## 7–8. 校验与保存

`node "$S/ship.mjs" flow.json -p P (-w W | --create 名称 --worker WKR)` 依次执行 check、validate 和保存。退出 1 修正后重新 build、ship。退出 3 检查文件、参数或 CLI。退出 4 核实创建或保存结果，若已创建则沿用流程 id。冲突时查看 `latest-draft.json`，对照最新逻辑重放改动。仅剩环提示时确认退出条件再继续。

## 9. 验收

按 [验收用例](reference/acceptance.md) 用真实预期值核对。先确认测试数据和写入、发消息、调用外部系统的影响。运行 `node "$S/trial.mjs" flow.json -p P -w W --worker WKR --cases cases.json`。退出 5 按 [HTTP](reference/http.md) 处理。退出 1 定位是请求、用例、环境还是流程问题。重跑前先核对已发生的写入。业务画布变化后重新保存和验收，保留原业务预期。

## 10. 发布与汇报

新建或改业务须当前版本带用例试跑退出 0、核对交付结果并附证据。失败、超时、仅跑通、关键结果缺证据或用户要求暂缓时停在草稿。只改显示且流程已试跑通过或已发布过，可跳过重测，注明「本次只改了显示，未重新试跑」。用户主动要求试跑时仍执行。

发布前用 `release.mjs --stamp` 建议版本号，用户指定则沿用。拟一句发布说明，点选「按此发布 / 发布但不要说明 / 先不发布」，可自填修改。确认后运行 `node "$S/release.mjs" -p P -w W --worker WKR --version-name V [--remark 说明]`，服务器与试跑一致。直接用发布结果，失败转述服务器 message，避免重复查询部署记录。

按 [汇报](reference/report.md) 用表格说明本次实际完成阶段、服务器、凭证显示名、验收证据、未验证项及访问地址。用业务名称，省略内部 id。
