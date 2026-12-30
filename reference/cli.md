# Buildify CLI 1.6

下文命令加 `buildify --json [--profile NAME]`。`-p P`、`-w W`、`--worker WKR` 用公开 id。查版本用 `buildify version`，查参数用 `buildify help 主题` 或子命令 `--help`。本地脚本用 `node "$S/脚本名.mjs"`。`guide.mjs cli` 列本页目录，追加标题取单节。新建与修改见[编排](build.md)，保存、试跑和发布见[交付](delivery.md)。

## 配置与工作区

`health` 无需密钥。`key test` 返回 tenantName、tenantId、keyName、missingScopes，成功后缓存工作区名称。`config profiles` 列掩码与当前 profile。密钥只用 stdin 传给 `buildify config add-profile NAME`，不改默认值。`set-key api_key` 只更新当前 profile，无 profile 时才写旧单密钥。禁止明文上命令行、进仓库、.env 或回复。仅用户明确要求才 `config use`。

CLI 选择优先级为显式密钥或 BUILDIFY_OPENAPI_API_KEY、profile 或 BUILDIFY_OPENAPI_PROFILE、仓库 .buildify-workspace、[openapi].current、唯一密钥。多环境按[工作区](workspace.md)明确选择。配置在 ~/.buildifyrc，与 buildify-publish 分区。BUILDIFY_OPENAPI_NO_PROMPT=1 可关闭交互，`buildify config set-key base_url https://openapi.buildify.cn` 设置服务地址。

## 退出码

CLI stdout 返回 `{ok,code,msg,http_status,data}`，脚本退出码另看各自帮助。0 命令成功，1 通用失败，2 配置或鉴权，3 本地文件或参数，4 HTTP 错误或 validate 有 ERROR，5 网络错误。401 核实密钥，缺权限按 scope 补授权，项目 404 先核实工作区和可见范围。missing_api_key、profile_required、workspace_key_missing 按[工作区](workspace.md)处理。

## 节点目录

`catalog.mjs find 关键词,同义词` 搜索，`fetch -b 包 -n A,B [-V 版本]` 拉 nodes 和 schema，含默认值、uiComponent、显示条件和出口，旧版回退 node-properties、node-relations。单个名字错误可能导致整批失败。目录 summary 是类型说明。`doc -b 包 --node 节点` 只取相关节。凭证查 `bundle cred-types`、`bundle cred-properties`。核实后仍[缺能力](missing-bundle.md)再提补包方案。

`catalog.mjs cache` 查看缓存，按 profile 隔离。正式版本固定，最新版本查询缓存 1 小时，SNAPSHOT 10 分钟，文档 1 天。新发布用 `--refresh`，`cache --clear` 清对应缓存。

## 改项目、改服务器、改凭证、删除

先确认用户指定的对象、操作及影响。`--json` 不会代为确认。换项目按[工作区](workspace.md)复制，保留原流程。改名保留未指定的简介。

| 操作 | 命令与约束 |
|---|---|
| 查项目或流程 | `project list`、`project get -p P`、`workflow list -p P [-k 名称]` |
| 建项目或改名 | `project create -n 名称`、`project update -p P -n 名称`、`workflow update -p P -w W -n 名称`，可加 `--remark` |
| 选服务器 | `project workers -p P [--online-only]` 看 workerName、remark、isOnline 和 accessUrls。`workflow workers -p P -w W` 查绑定，deleteStatus 0 已绑定、1 待移除 |
| 绑定 | `workflow assign-workers -p P -w W --worker WKR`，可多次指定 worker。已发布时会把当前线上版本发到新服务器，先说明影响。needDeploy=false 无新部署，转述 warnings。正在移除会返回 409 |
| 解绑 | `workflow unassign-workers -p P -w W --worker WKR`。未发布立即解绑，已发布下线并等待服务器确认。仅服务器已不存在或移除卡住时另行确认 `force-unassign-workers` |
| 删除 | `workflow delete -p P -w W` 有绑定含待移除时 409。`project delete -p P` 有流程时 409。不要自动级联删除 |
| 查凭证 | `project credentials -p P [-b 包]`。`project credential-workflows -p P --credentials ID` 查引用，hasNext 为真可翻页 |
| 新建 | 按[凭证](credentials.md)选择。`project create-credential -p P -b 包 --type TYPE` 缺字段退出 3，按 credential_input_required 和 defaults 补齐。显示名自 1.5 用 displayName，旧版 label，命令行仍用 `--label` |
| 修改 | `project update-credential -p P --credentials ID` 至少传 `--label`、`--description`、`--bundle-version`、`--file -` 之一。空说明清除。改表单先列受影响流程，确认后通过 stdin 仅传变更字段，空或掩码密钥保留原值，禁用 `--data` 传密钥 |
| 删凭证 | 先查引用并告知，确认后 `project delete-credential -p P --credentials ID` 软删除。409 时列引用并询问，不自行修改流程 |

## 草稿与试跑

- `workflow get-draft -p P -w W` 的 data.workflowJson 为画布，`draft.mjs` 和 `build.mjs --base` 接受整份响应。方向读 direction，勿依赖编辑器临时字段。
- `workflow validate -p P -f flow.json` 仅校验，`result.mjs validate` 看 ERROR。环要有进展和退出条件。`workflow create -p P -n 名称 --worker WKR -f flow.json` 同时保存，返回 id 和 version。`workflow save-draft -p P -w W -f flow.json` 缺 version 时自动取锁版本。创建或保存加 `--validate` 有 ERROR 则中止。冲突先看最新草稿再重放差异。
- `workflow test-run -p P -f flow.json --worker WKR [-w W] [--timeout 60]` 自动连接 WebSocket。启动号在 stderr，聚合结果在 stdout。看 success、终态与断言，禁止记录 wsUrl。隔离单节点、回放、取消见[调试](debug.md)。仅在原会话仍需停止时 `workflow cancel-test -p P --execution-id ID --worker WKR`。
- 发布先按[交付](delivery.md)检查验收与确认。`workflow deploy -p P -w W --worker WKR --version-name V [--remark 说明] --wait` 发布已保存草稿，服务器必须已绑定，不传 -f。直接用本次摘要[汇报](report.md)，不额外轮询。

## 部署记录与历史版本

仅事后查询。下列 workflow 子命令均加 `-p P -w W`。分页用 `--page 1 --page-size 10`，每页最多 100 条，最新在前。按[汇报](report.md)展示。

- `published [--nodes]` 看线上版本、summary.servers、webhookPaths。`deployment -d ID` 看一次部署状态。
- `deployments [--deployment ID] [--begin "yyyy-MM-dd HH:mm:ss"] [--end "…"]` 取 data，顶层 total/page/pageSize/hasNext。需 project:workflow:view_deployment。
- `versions` 取 data.data，isDraft 为草稿，isRunning 为仍绑定的版本。`get-version --version-id ID` 取画布。需 project:workflow:view_version。恢复先确认，用当前草稿锁版本校验并保存，历史画布不提供锁版本，不直接发布。
