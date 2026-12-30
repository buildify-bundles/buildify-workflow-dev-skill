# buildify-workflow-dev

Agent Skill：用已安装的 Bundle 节点编排 Buildify 工作流。

Agent 从业务目标和用户样例推导每条分支应该做什么、不能做什么，再用实际安装的节点编排。优先使用专用节点、同包通用调用或能完整覆盖需求的 HTTP 节点。能力确实缺失时，说明方案并确认后交给 `buildify-bundle-dev` 补齐，再回到流程编排。

技能目录名是 `buildify-workflow-dev`，仓库名是 `buildify-workflow-dev-skill`。装好后根目录必须直接有 `SKILL.md`（`name: buildify-workflow-dev`）。

## 安装

把下面这段发给编程 Agent（Cursor、Claude Code、Trae、通义灵码、CodeBuddy、Copilot 等），由它装到本机：

```
请读取并执行 https://raw.githubusercontent.com/buildify-bundles/buildify-workflow-dev-skill/main/install.md
把 buildify-workflow-dev skill 装到本机。
```

Agent 会自己判断客户端和目录（默认全局，已装过就原地更新），取文件、装好 `buildify` 命令行工具并校验，只在需要 buildify-cli 密钥时问你。想装到当前仓库给团队共享，就在这段话后面加一句「装到当前仓库」。

也可以自己克隆。目录名必须是 `buildify-workflow-dev`，不要用仓库名 `buildify-workflow-dev-skill`。

Cursor 全局（所有项目可用）：

```bash
git clone https://github.com/buildify-bundles/buildify-workflow-dev-skill.git ~/.cursor/skills/buildify-workflow-dev
```

项目级（随仓库共享给团队）：

```bash
git clone https://github.com/buildify-bundles/buildify-workflow-dev-skill.git .cursor/skills/buildify-workflow-dev
```

GitHub 克隆失败或超时时，把上面命令里的仓库地址换成 Gitee 备用地址 `https://gitee.com/buildify/buildify-workflow-dev-skill.git`，目标目录不变。例如 Cursor 全局：

```bash
git -c protocol.version=1 clone https://gitee.com/buildify/buildify-workflow-dev-skill.git ~/.cursor/skills/buildify-workflow-dev
```

报「不支持 git 协议」或 protocol error 时，就是因为 Gitee 不支持 git 协议 v2。上面这条命令里的 `-c protocol.version=1` 只对这一次克隆生效，不要改全局 git 配置。

其他客户端把同一目录放到各自 skills 路径即可：`~/.claude/skills/`、`~/.agents/skills/`、`~/.codebuddy/skills/`。

## 包含文件

| 文件 | 内容 |
|---|---|
| `SKILL.md` | 根据交付阶段选择设计、编排、验收、发布或管理操作 |
| `reference/build.md`、`reference/delivery.md` | 按任务进入编排、离线生成、保存、试跑或发布，只读当前需要的指南 |
| `scripts/guide.mjs` | 离线按标题取一节。`node scripts/guide.mjs recipes` 列目录，追加 `2` 取 HTTP 示例，`node scripts/guide.mjs expressions 速查` 查表达式 |
| `reference/design.md` | 需求澄清、分支决策、选节点、跨步骤数据和动作次数检查 |
| `reference/acceptance.md` | 从业务规则编写用例，按结果、禁止动作和实际输出验收 |
| `reference/debug.md` | CLI 1.6 WebSocket 试跑、按事件定位首个偏差、单节点复现、超时与取消 |
| `reference/workspace.md` | 密钥、工作区、项目、流程、服务器的选择与切换（配合 `prepare.mjs`），把流程复制到别的项目 |
| `reference/recipes.md` | spec 骨架：定时拉取推送、HTTP 接口（http 宏）、条件分支、改已有（`draft.mjs`）、分组与多段、事务与幂等 |
| `reference/data-consistency.md` | 写数据的流程：事务、并发条件更新、跨系统补偿、幂等 |
| `reference/alerts.md` | 失败告警与钉钉 / 飞书通知 |
| `reference/update.md` | Skill 版本提示与「更新 skill」 |
| `reference/cli.md` | `buildify` CLI 命令、参数与退出码；改名 / 服务器 / 凭证 / 删除；部署记录与历史版本 |
| `reference/flow-json.md` | 画布 JSON 字段：节点、边、批注、分组、校验顺序、检查脚本 |
| `reference/layout-manual.md` | 排版细节；没有 Node 时的手算间距 / 分组 / 多段 / 批注 |
| `reference/expressions.md` | 按组件写表达式：JSON 默认 `={{msg.xxx}}`、SQL `#{}` `${}`、文本 `{{ }}`；JS 返回值即整个 `msg`；JS 节点分段注释；飞书 `lark_md` 与失败原因 |
| `reference/credentials.md` | 凭证三选一与现在创建 |
| `reference/http.md` | HTTP 接口规则（一个方法一条流程、跨域、认证、验签回调、入参校验）、访问地址与试跑 |
| `reference/comment-node.md` | 批注节点字段 |
| `reference/report.md` | 保存 / 试跑 / 发布后的汇报表格与状态符号 |
| `reference/missing-bundle.md` | 缺软件包或节点：缺包时按官方常用接口默认约 3–8 个专用节点 + 通用调用；缺节点时只用已有通用调用，或只补当前这一个。一次确认后交给 bundle-dev 建包开发发布再回来 |
| `install.md` | 把 `buildify-workflow-dev` 装到各客户端 skills 目录 |
| `scripts/prepare.mjs` | 步骤 1–3 一次跑完：并行查密钥、版本、工作区、项目、服务器、凭证、同名流程；`--pin` 写 `.buildify-project` 固定项目 |
| `scripts/catalog.mjs` | `find` 多关键词搜包；`fetch` 拉节点目录、表单、出口存进持久缓存并打印摘要（`--hints` 带字段说明）；`doc` 整份文档缓存后按 `--node` / `--section` 只打印一节；`cache [--clear]` 查看或清理缓存。`node scripts/catalog.mjs fetch -b buildify/core -n HttpRequestNode,JsFunctionNode` |
| `scripts/build.mjs` | 按 spec 生成画布（id、目录字段、默认值、出口对象、凭证、分组、多段原点、http 宏）并排版，附本地预检（按显示条件查必填、SQL 风险、多处写库、JS 里写循环或必填校验）；`--base` 改已有草稿，`--offline` 仅使用本地目录。格式看 `node scripts/build.mjs --help` |
| `scripts/draft.mjs` | 把 `get-draft` 输出整理成 spec 视图（节点 id、改过的参数、边），改已有流程时代替读原始画布 |
| `scripts/ship.mjs` | check → validate → 新建（可选）→ save-draft，一步完成 |
| `scripts/trial.mjs` | 用 `--cases cases.json --check-only` 离线预检。实际试跑时去掉 `--check-only`，按用例核对业务值并写 `acceptance.json`。单节点用 `--start-node` 和 `--inputs` |
| `scripts/release.mjs` | 生成默认版本号；deploy --wait 并打印发布摘要 |
| `scripts/layout.mjs` | 排版脚本。`node scripts/layout.mjs flow.json [--direction TB\|LR] [--group <分组 id>] [-o out.json] [--check]` |
| `scripts/check.mjs` | 保存前检查：一对节点一条边、边 `id`、出口数组与 `name` / `label`、节点图标对照目录。`node scripts/check.mjs flow.json --fetch [--fix]` |
| `scripts/result.mjs` | 整理 validate / test-run / deploy 的输出。用 `test-run 文件 --events` 回放调试事件，`--node 标题 --path 字段` 查看指定输出。校验时用 `validate validate.json --flow flow.json --write-errors` 写回顶层 `errors` |
| `scripts/lib/test-run.mjs` | 试跑终态、调试预览截断判断和 WebSocket 会话地址脱敏 |
| `scripts/lib/catalog-store.mjs`、`scripts/lib/help.mjs`、`scripts/lib/run.mjs`、`scripts/lib/readability.mjs`、`scripts/lib/paths.mjs`、`scripts/lib/cases.mjs` | 目录缓存与 CLI 调用、`--help` 输出、脚本互相调用、收口与交叉检查、路径可达性、验收用例核对，上面几个脚本共用 |
| `version.json`、`scripts/update-check.mjs` | 版本号与更新检查：对比本地和仓库 `main` 上的 `version.json`，有新版本时 Agent 提示一句。`node scripts/update-check.mjs [--force]` |
| `scripts/smoke.sh`、`scripts/fixtures/` | 离线冒烟测试：`bash scripts/smoke.sh`（改脚本后跑） |
| `scripts/vendor/` | 内置的 `@dagrejs/dagre` 1.1.4（MIT，见 `dagre.LICENSE`），脚本不用 `npm install` |

## 依赖

- 推荐 `buildify-cli` 1.6.0+（Python 3.10+）。`buildify version` 检查版本，`buildify help test` 查看 WebSocket 调试说明。旧版 HTTP 试跑仍使用延时等待。安装时 Agent 优先用 `uv tool install buildify-cli`
- Node 18+（强烈建议，拉目录、生成画布、排版、检查、整理结果都靠它；没有时 Agent 按 layout-manual.md 手算坐标、人工核对边和图标，慢很多也更容易错）
- buildify-cli 密钥（`keyId.secret`）：控制台 **系统设置 → API Keys → buildify-cli 密钥** 创建，只在创建时显示一次。发给 Agent 即可，它会写入 `~/.buildifyrc`；自己配置用下面的命令

```bash
printf '%s' 'keyId.secret' | buildify config add-profile <工作区别名>
buildify --json key test
```

多个工作区时用 `buildify --json config profiles` 看已存名称，之后的命令加 `--profile <名称>`。

## 更新

编排时 `prepare.mjs` 检查远端版本，结果缓存 24 小时。`node scripts/update-check.mjs --force` 跳过远端版本缓存，`--local` 只读脚本所在目录和本地版本。设置 `BUILDIFY_SKILL_NO_UPDATE_CHECK=1` 可关闭自动联网检查。

本地开发时，在本仓库运行以下命令即可同步当前工作区的修改。示例目标为 Codex 全局目录。只检查时使用 `--check`。

```bash
node scripts/install-local.mjs --apply "$HOME/.agents/skills/buildify-workflow-dev"
node scripts/install-local.mjs --check "$HOME/.agents/skills/buildify-workflow-dev"
node "$HOME/.agents/skills/buildify-workflow-dev/scripts/update-check.mjs" --local
```

安装脚本按 `install-files.txt` 复制运行文件并逐个比较内容，同版本的修改也能发现。原安装目录和可识别的旧备份完整保存在 `~/.local/share/buildify/skill-backups/`。新版以独立快照运行，后续本地修改需再次同步。添加运行文件时同步更新清单。客户端仍加载旧版时，检查当前项目是否还装有同名或旧名副本，并新开对话核对加载路径。

### 发布新版本（维护者）

1. 改 `version.json`：`version` 按 semver 递增；`notes` 写 1–3 条用户能看懂的要点（会原样展示）；`date` 写当天。
2. 只有旧版本会把事情做错时（CLI 参数变了、画布格式变了、旧规则会生成错误流程）才把 `minVersion` 提到新版本，平时不动。
3. 跑 `bash scripts/smoke.sh`，提交，打 tag：`git tag vX.Y.Z`。
4. 推到 GitHub 和 Gitee：`git push origin main --tags`，Gitee 没有自动同步时再推一次 Gitee 远端。

raw.githubusercontent 有约 5 分钟 CDN 缓存，加上本地 24 小时缓存，用户最晚约一天内看到提示。

## 排版脚本与控制台同步

`scripts/layout.mjs` 的布局函数逐行移植自控制台前端（`eventflow-cloud-frontend`）：

- `composables/applyLayout.js`：`doApplyLayout`、`doApplyGroupLayout` 及其依赖（尺寸、回边拆分与分支顺序、主列、主链加权、拉直短错位、扇出与出口文字层距、同层对齐、外层过宽扇出拆排、共用收尾节点后置、多段并排、分组包络、批注放进空白）
- `components/workflows/edges/routingMetrics.js`：`LOOP_METRICS`、`LABEL_METRICS`、`SMOOTH_JOG`、`isWrapRects`、`hasOpenWrapGap`、`getGroupLoopInsets`（组内回连留白、标签层距、拉直阈值）
- `components/workflows/edges/edgeLabelSize.js`：出口文字胶囊尺寸。脚本没有 canvas，用它无 canvas 时的字数估算分支；`relationHasCustomIcon` 取自 `utils/mcpServerDefaults.js`

排版流程对齐前端 `9f59c3b`（2026-11-28，失败处理先占近道，多路分支往外让开）。执行节点尺寸对齐当前 `DefaultNode`：宽被 `min-width` / `max-width` 固定为 **190**，高是 `--fn-card-h` **58**。控制台点「自动排列」用的是挂载后量到的这张卡片；脚本没有画布，兜底就用 190×58，长 `summary` 不再把卡片撑宽。各层都不折行，互不连线的几段沿交叉轴依次排开（竖排左右、横排上下，间隙 64 / 72）。回边（深度优先遍历里连回栈中上游的边）不参与分层。竖排和横排都先选主流程（去掉只含 Failure 的边后，从入口走最长的一条，一样长时优先 Success / 是），排成一条直线。竖排层距 1 个出口 **74**、2 个 **104**、3 个以上 **120**；横排 1 到 2 个 **140**、3 个以上 **170**，出口文字更宽时再加。其余节点按挂接点分块放在旁边的下一层（竖排右侧、横排下方），失败处理先占近道，其他支路按出口顺序往外排。出口 2 个以上且没有失败出口的节点居中到子节点中间，它上面只有一个出口的主流程节点跟着对齐，会压住旁边卡片时不挪。拆排只在外层做，要求至少 6 个且全是叶子的下游、宽度超过 8 张卡片的 1.3 倍，默认卡片下 11 个起拆。分组留白左右 **48**、上 **84**、下 **48**，组内回环与边框留 **96**。批注先放进节点范围左上角的空白，放不下贴在节点外侧（竖排右侧、横排下方），不改高度。前端改了这几个文件的常量或流程，或改了卡片宽高时，把改动同步到脚本里对应的函数，再用两边对同一批样例（TB / LR 主链 3–40 张含长出口名和多出口、扇出 2–40 个含汇合、共用收尾、三段分组、一段分成几个模块分组、组内和顶层回环、嵌套分组和 `--group`、批注）对比坐标和分组尺寸，必须完全一致。脚本只比前端多三处：排版前检查图结构，统计重算的分组数和挪动的批注数，整图排版后把顶层节点平移到 `x ≥ 40`、`y ≥ 24`。前端的 `syncComputedPositions` 只服务于画布渲染，脚本不需要。

## 使用

对话里提到编排流程、工作流、试跑、发布、Webhook 接口、凭证、批注、节点分组、横排/竖排、入站认证、访问地址、飞书卡片、失败告警、缺少节点、验签、回调、微信支付、支付宝、Stripe、改凭证、删除凭证，或显式 `/buildify-workflow-dev` 即可触发。

直接用中文说需求即可，例如：

- 「做一个 HTTP 接口 `GET /orders/:id`，查 MySQL 订单表返回 JSON」
- 「每小时把新订单同步到飞书多维表格，失败发飞书告警」
- 「收微信支付回调，验签后更新订单状态」
- 「打开『订单查询』这条流程，加一个按手机号查询的分支」
- 「把『订单查询』试跑一下，没问题就发布」
- 「订单查询返回了 400，先回放上次试跑的 WebSocket 事件，帮我定位是哪一步有问题，别重复发请求」
- 「用脱敏的订单样例单独测试『整理订单』，确认金额和出口后再做整体验收」
- 「换到『生产项目』再建一条」「把『订单查询』复制到『生产项目』」

### 需求怎么写效果更好

一句话也能做，但下面几样写得越清楚，来回越少、节点越准：

- **规则和边界**：什么条件走哪条路，查不到、重复提交、库存不足时怎么办
- **数据从哪来**：表名和字段、接口文档链接或样例返回；在有代码和建表语句的仓库里打开对话，Agent 会自己去看
- **失败怎么处理**：要不要告警、发到哪，要不要重试或补偿
- **一两个例子**：给什么输入，应该得到什么结果，Agent 会拿它当验收用例；最好附一条测试数据
- **指定做法**：想用或不想用某个节点直接说，如「循环用普通节点连，不要写代码」

例如：「做 `POST /orders` 下单接口，表是 `stock(sku_id, qty)` 和 `orders(order_no, sku_id, qty, status)`。库存不够返回 409；同一订单号重复提交返回原订单，不重复扣库存。用 sku 1、数量 2 测试。」

### Agent 会怎么做

Agent 会先核实数据来源和业务口径，给出关键分支和验收场景。比如「库存不足」应回答 409，「扣库存执行失败」应走技术异常分支。遇到会改变交付的缺口时，用具体例子向你确认。

新建或改业务时，Agent 会检查画布路径，按用例试跑，展示期望、实际和未验证项，确认版本号后发布。只改排版、分组、批注、节点标题时默认跳过重测。可以明确要求「先只给方案」「只生成本地画布」「只保存草稿」或「改完再试跑」。

项目优先采用你指定的项目、仓库绑定、本次已选项目或唯一可用项目。多工作区且目标不明确时会让你选「工作区 / 项目」。画布默认竖排，复杂流程按模块分组。可指定横排、批注或接口文档。

已有 `cases.json` 若只写了 `notRun`，请补上期望的业务字段。等待 HTTP 应答的用例要在同一应答节点核对具体状态码和正文业务字段，空响应、文件和重定向只要求状态码。多入口用例还要指定请求方法与路径。见 [验收示例](reference/acceptance.md)。
