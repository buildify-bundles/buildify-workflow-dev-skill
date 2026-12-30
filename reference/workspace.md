# 1–3. 工作区、项目与服务器

运行 `node "$S/prepare.mjs" [--profile NAME] [-p 项目] [--last 项目id] [--flow 名称] [-b 包]`。复用汇总结果，不重复查密钥、项目、服务器、凭证或流程。出现 `Skill:` 按[更新](update.md)处理。CLI 用 `buildify --json`，`-p/-w` 传 public id。对用户用显示名，不展示内部 id 或 hostname。

## 密钥（prepare 退出码 2）

找不到命令先查 `~/.local/bin/buildify`，再按[安装](../install.md)处理，避免 sudo 和修改系统 Python。密钥只用 stdin，不放在参数、仓库、.env 或回复里。

| 原因 | 处理 |
|---|---|
| missing_api_key | 暂停联网操作，按安装指南提示到「系统设置 → API Keys → buildify-cli 密钥」创建。用 `buildify config add-profile NAME` 从 stdin 接收，名称用工作区简短英文名或 default，再跑 prepare |
| workspace_key_missing | 补齐 `.buildify-workspace` 指定工作区的密钥，不擅自切换 |
| profile_required | 按下节选择工作区，多环境后续联网命令统一传所选 profile |
| 缺少权限 | 密钥有效，按缺少的 scope 补权限。项目 404 先核实工作区和授权范围 |

## 多个工作区

按 tenantId 去重。沿用用户指定、环境变量、仓库绑定或本对话已确认的工作区。未定时不要默认用 current，点选「工作区 / 项目」，超过 12 项先选工作区再跑 prepare。查询失败的工作区说明原因。显示 tenantName，缺失才用 profile 名。`--profile` 传 profile 名，仅用户明确要求更改默认值才执行 `config use`。

## 沿用已有，只问缺的

- 项目顺序为用户点名、`.buildify-project`、`--last`、唯一项目。待选时提供「使用并固定到仓库」，明确选择后才 `prepare.mjs --pin -p P [--worker WKR]`。
- 新建沿用指定名称，缺名建议短名。服务器用用户指定、仓库默认或唯一在线者。创建前说明工作区、项目、流程和服务器。
- 改已有用 `workflow workers -p P -w W` 查绑定，优先用户指定或唯一已绑定（deleteStatus=0）且在线者。未绑定先选服务器，按 [CLI](cli.md) 确认后绑定，已发布流程会向新服务器下发线上版本。试跑和发布用同一台在线服务器。查不到流程时分工作区用 `prepare.mjs --profile NAME --flow 名称` 查，同名时点选完整路径。
- 已绑定凭证沿用，空槽按[凭证](credentials.md)选择。缺项一次点选或编号，建议项优先。标出离线服务器，不能试跑或发布。不要按候选顺序或名称猜选。已有提问可合并画布方向、交付阶段和缺失参数，最终发布另按[交付](delivery.md)确认。

## 切换项目、工作区

`prepare.mjs -p 项目` 后重新选服务器和凭证。换工作区用 `prepare.mjs --profile NAME`，还要重选项目并刷新节点目录。

**把已有流程换到别的项目**需复制重建。源工作区 `workflow get-draft` 保存 draft.json，然后用目标 profile 核对包版本、服务器并重新选择每个凭证槽。缺包时确认改用已有版本或[补包](missing-bundle.md)。用旧节点 id 只写凭证变更，`build.mjs spec.json --base draft.json --no-layout -o flow.json`。暂不绑定的槽从 data.credentials 和 parameters 两处清除。目标项目 `ship.mjs flow.json -p P --create 名称 --worker WKR`，按要求验收发布。说明原流程仍保留及在线状态，明确同意后才按 CLI 删除。
