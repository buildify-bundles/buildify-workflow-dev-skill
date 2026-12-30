---
name: buildify-workflow-dev-install
description: >-
  Installs the buildify-workflow-dev Agent Skill and its buildify CLI. The
  agent detects its own client, picks the skills directory, fetches the files,
  installs the CLI and verifies, asking the user only for the API key. Use
  when the user asks to install, update, or set up the buildify-workflow-dev
  skill, or pastes https://github.com/buildify-bundles/buildify-workflow-dev-skill.
---

# 安装 buildify-workflow-dev（给 Agent）

用户把本文件、仓库地址或「安装 workflow-dev skill」发给你时，**由你判断并完成安装**：装到哪个目录、用什么方式取文件、依赖怎么装，都自己决定，装完再汇报。不要把命令贴回去让用户执行，也不要让用户先去装别的东西。

- GitHub：<https://github.com/buildify-bundles/buildify-workflow-dev-skill>
- 备用（GitHub 连不上或超时）：<https://gitee.com/buildify/buildify-workflow-dev-skill>

只同步本地版本、更新 Skill 或排查旧版时，完成步骤 1–3 和技能验证即可。首次配置平台访问时再处理 CLI 和密钥。

## 规则

- 目录名必须是 `buildify-workflow-dev`，不能用仓库名 `buildify-workflow-dev-skill`。根目录直接有 `SKILL.md`（`name: buildify-workflow-dev`）。
- 不要手抄文件，不要改 `SKILL.md`。
- **禁止**写入 `~/.cursor/skills-cursor/`（Cursor 内置技能目录）。
- 不用 `sudo`，不改系统 Python，不改 shell 配置文件。所有东西装在用户目录下。
- 密钥不要写进仓库，不要回显明文。

## 1. 判断客户端和目录

**客户端**：就是你自己所在的产品，按你的系统提示判断。判断不出时看环境变量（`CURSOR_*` → Cursor，`CLAUDECODE` → Claude Code，`CODEX_*` → Codex），再看家目录里有哪些下表的文件夹。

**范围**：用户说了「当前仓库 / 项目级 / 团队共享」才装到仓库里，否则一律**全局**。

**已经装过**时先定位本次实际使用的客户端和范围。查看客户端列出的完整 Skill 路径，再检查该客户端全局和当前项目的 `skills/*/SKILL.md`，按 frontmatter 的 `name` 识别同名副本。记录各目录和 `version.json` 版本，检查旧名 `buildify-flow-dev`、`.bak-*` 及软链接。更新当前范围的正式目录，避免选中另一个客户端、备份目录或在项目和全局之间装错。两处同时存在且用户没指定时优先当前会话加载的正式路径。项目内团队维护的固定版本单独说明。

`DEST` = 下表目录 + `buildify-workflow-dev`。Windows 把 `~` 换成 `%USERPROFILE%`。

| 客户端 | 全局 | 当前仓库 |
|---|---|---|
| Cursor | `~/.cursor/skills/` | `.cursor/skills/` |
| Claude Code | `~/.claude/skills/` | `.claude/skills/` |
| Codex | `~/.agents/skills/` | `.agents/skills/` |
| GitHub Copilot | `~/.copilot/skills/` | `.github/skills/` |
| 通义灵码 | `~/.lingma/skills/` | `.lingma/skills/` |
| Trae 国内版（含豆包编程 / MarsCode） | `~/.trae-cn/skills/` | `.trae/skills/` |
| Trae 国际版 | `~/.trae/skills/` | `.trae/skills/` |
| Qoder 国内版 | `~/.qoder-cn/skills/` | `.qoder/skills/` |
| Qoder 国际版 | `~/.qoder/skills/` | `.qoder/skills/` |
| CodeBuddy | `~/.codebuddy/skills/` | `.codebuddy/skills/` |

- 表里没有的客户端：家目录已有 `~/.<name>/skills/`，且里面是 `技能名/SKILL.md` 这种布局，就装到那里；否则用 `~/.agents/skills/`。不要发明路径。
- Trae 国内版全局必须是 `~/.trae-cn/skills/`，Qoder 国内版全局必须是 `~/.qoder-cn/skills/`。
- Cursor 的系统提示里有用户个人的 Agent Store 时，全局再同步一份到该 store 的 `skills/buildify-workflow-dev/`。
- 只装你自己这个客户端。本机还有其他客户端时不要顺手装，在汇报里列出来，用户要再装。

## 2. 准备要安装的版本

先取得完整的源目录 `SRC`，在扫描目录之外验证后再替换。`DEST` 始终指向正式入口。备份、暂存、失败下载都放在所有 `skills` 目录之外，目录改名后仍含 `SKILL.md` 会被识别。

- **本地安装、同步工作区修改**时直接使用用户指定的本地源码目录，包含未提交的修改。先检查 `SKILL.md` 和 `version.json`。不要切到远端 main 或另一个已安装副本。
- **从远端安装或更新**时，优先把 GitHub 的 main 浅克隆到新临时目录。失败用 Gitee，单次命令加 `-c protocol.version=1`。每次尝试用新的空目录。对比预期版本与源码版本，旧镜像落后时改用其他来源。下载失败保留可用安装。
- **只排查旧版本**时先查本地目录和内容差异。未要求修改时只运行下节的 `--check`。

```bash
git clone --branch main --depth 1 https://github.com/buildify-bundles/buildify-workflow-dev-skill.git "$SRC"
# Gitee 备用，先将 SRC 指向另一空目录
git -c protocol.version=1 clone --branch main --depth 1 https://gitee.com/buildify/buildify-workflow-dev-skill.git "$SRC"
```

没有 git 或克隆失败时，下载 [GitHub main 压缩包](https://codeload.github.com/buildify-bundles/buildify-workflow-dev-skill/tar.gz/refs/heads/main)，解压到独立临时目录，以直接包含 `SKILL.md` 的目录为 `SRC`。还失败时从 `https://gitee.com/buildify/buildify-workflow-dev-skill/raw/main` 先取 `install-files.txt`，再按清单逐个取文件并保留相对路径。只接受清单内的普通相对文件路径，拒绝绝对路径和 `..`。逐个下载时核对前后版本一致，所有文件到齐再安装。

## 3. 安装并核实生效路径

Node 18+ 用**源目录**的安装脚本。下面是 Codex 全局示例，实际用步骤 1 确认的目标。

```bash
DEST="$HOME/.agents/skills/buildify-workflow-dev"
node "$SRC/scripts/install-local.mjs" --check "$DEST"
node "$SRC/scripts/install-local.mjs" --apply "$DEST"
node "$SRC/scripts/install-local.mjs" --check "$DEST"
```

- `--check` 只读。退出 0 表示清单文件逐个一致且该根目录只发现一个入口，已一致可跳过安装。退出 1 看差异和重复项，未知的同名副本或其他来源先保留并说明。退出 3 检查错误原因，再处理缺失文件或权限。
- `--apply` 安装清单中的运行文件快照，原目录（含 Git 历史和本地修改）、同名时间戳备份和可核实来源的旧名副本完整移到 `~/.local/share/buildify/skill-backups/` 下独立目录。若跨文件系统，最后可另传同一磁盘上所有扫描范围以外的备份根目录。目标已是更高版本时停止降级。未知来源、软链接或用户单独定制的目录先核实。
- 没有 Node 时按同样原则手动检查 `install-files.txt` 中的每个文件，核对源和目标版本，用同一磁盘的扫描范围外目录暂存、备份和切换。失败时恢复原目录。禁止用 `"$DEST.bak-…"` 在原位置旁保留旧入口。
- 最后从**目标目录**重新读取 `SKILL.md` 和 `version.json`，用 `node "$DEST/scripts/build.mjs" --help` 验证脚本可用。复查当前项目和全局的重名入口。明确说明实际路径、源版本、目标版本、备份位置和剩余冲突。当前会话已读取旧说明时，重新读取正式入口及本次要用的参考文件，并把 `$S` 指向同一目录下的 `scripts`。新开会话后再核对客户端显示的入口。

## 4. 装 buildify CLI

编排要用 `buildify` 命令（PyPI 包 `buildify-cli`，要求 Python 3.10+）。**由你装好**，按顺序用第一个可用的办法：

1. 已有 `buildify` 且 `buildify help` 能跑：用 `uv tool upgrade buildify-cli` 或 `pipx upgrade buildify-cli` 升级（看它是哪种方式装的），升不了就保持原样。
2. 有 `uv`：`uv tool install -U buildify-cli`。uv 会自己准备合适的 Python，本机 Python 版本不够也不用管。
3. 有 `pipx` 且 `python3` ≥ 3.10：`pipx install buildify-cli`。
4. `python3` ≥ 3.10：`python3 -m pip install --user -U buildify-cli`。报 `externally-managed-environment` 时不要加 `--break-system-packages`，改用第 5 条。
5. 以上都不行：装 uv 到用户目录，再走第 2 条：

   ```bash
   curl -LsSf https://astral.sh/uv/install.sh | sh        # Windows: powershell -c "irm https://astral.sh/uv/install.ps1 | iex"
   ~/.local/bin/uv tool install -U buildify-cli
   ```

装完运行 `buildify version`，低于 **1.6.0** 时按第 1 条升级一次。再用 `buildify help test` 核对 WebSocket 试跑说明。若仍显示旧版，用 `type -a buildify`（Windows 用 `Get-Command buildify -All`）检查 Agent 所用 PATH 是否先命中旧命令。确保脚本子进程也能找到同一个新版 CLI，仅在本次调用环境调整 PATH，不修改用户的 shell 配置。

升不上去时说明兼容范围。1.5.x 及更早的 HTTP 试跑仍按旧版延时等待。1.4.x 凭证显示名读 `label`，1.3.x 没有工作区显示名时用 profile 名。更早的版本拉目录和新建流程会多几次请求，1.2.0 以下没有修改和删除凭证的命令。找不到命令时检查 `~/.local/bin`（Windows 为 `%USERPROFILE%\.local\bin`）。全部失败才把最后一条命令的输出告诉用户。

## 5. buildify-cli 密钥（只有这一步要用户）

```bash
buildify --json key test
```

- 退出码 0：可以用了。
- `data.reason=missing_api_key`：按下面的说明请用户创建并发来密钥（不要原样转发 `data.userMessage`，里面的菜单路径可能是旧的）。profile 名不必问，用工作区或公司的简短英文名（如 `acme`），没有就用 `default`。

  ```markdown
  ## 需要 buildify-cli 密钥

  编排流程要用一把 buildify-cli 密钥，请在控制台创建：

  1. 打开控制台，进入 **系统设置 → API Keys → buildify-cli 密钥**
  2. 点「创建」，名称随意（如「本机编排」）
  3. 复制完整密钥发给我，格式是 `keyId.secret`（中间有一个点）

  密钥只在创建时显示一次，关掉就看不到了。一把密钥只对应一个工作区；有多个工作区时，在要编排的那个工作区里创建。我只把它存到本机 `~/.buildifyrc`，不会写进仓库，也不会在回复里显示。
  ```

  收到后：

  ```bash
  printf '%s' "$KEY" | buildify config add-profile "$PROFILE"
  buildify --json key test
  ```

- `data.reason=profile_required`：本机已存了多个工作区，列出 profile（名称、工作区显示名 `tenantName`、tenantId、密钥名，不含密钥）请用户点一个，选项写显示名。之后命令加 `--profile`（profile 名，不是显示名）。不要 `config use`。

用户暂时不给密钥也算装完，汇报里写「待配置密钥」。本 CLI 不能创建密钥。不要把密钥写入 `.env`、仓库或后续回复。

## 6. 可选项：只检查，不安装

- `node --version` ≥ 18：目录、生成画布、排版和检查脚本可用（不用 `npm install`），源码包含测试时用 `bash "$SRC/scripts/smoke.sh"` 离线确认，运行文件快照用 `node "$DEST/scripts/build.mjs" --help`。没有或版本太低时不要装 Node，只在汇报里说：编排时改用手算坐标、人工核对边和图标。
- 同一 skills 根目录下有没有 `buildify-bundle-dev/SKILL.md`。没有不用现在装：编排时缺软件包或节点，用户确认默认方案后再按 <https://buildify.cn/buildify-bundle-dev/install.md> 安装（旧版不支持建包时原地更新），由它建包、开发和发布。

## 7. 汇报

一张表，路径写绝对路径：

| 项 | 内容 |
| --- | --- |
| 安装位置 | `/Users/me/.cursor/skills/buildify-workflow-dev`（新装 / 已更新 / 旧副本已备份到 …） |
| Skill 版本 | `1.0.0`（新装 / 从 0.9.0 更新 / 已是最新），取自 `version.json`；有更新时附上 `notes` 要点 |
| 来源 | 本地源码 / GitHub git / Gitee git / GitHub 压缩包 / Gitee 逐个文件 |
| buildify CLI | 已安装（uv tool）/ 已是最新 / 失败：原因 |
| buildify-cli 密钥 | 可用（工作区名）/ 待配置：系统设置 → API Keys → buildify-cli 密钥 |
| Node 18+ | 可用 / 没有，编排时手算坐标 |
| buildify-bundle-dev | 已装 / 未装，缺软件包时再装 |

本机还有其他客户端时，表下加一句「还检测到 Claude Code、Trae，需要的话我也装上」。

表后接一段使用说明，照下面的模板写，不要省略。密钥待配置时把第一句换成「先把 buildify-cli 密钥发给我，然后就可以开始」。不要在这时开始编流程。

```markdown
## 怎么开始用

新开一个对话（当前对话可能还没刷新技能列表），直接用中文说想要什么流程，或者输入 `/buildify-workflow-dev` 再写需求。比如：

- 「做一个 HTTP 接口 `GET /orders/:id`，查 MySQL 订单表返回 JSON」
- 「每小时把新订单同步到飞书多维表格，失败发飞书告警」
- 「收微信支付回调，验签后更新订单状态」
- 「打开『订单查询』这条流程，加一个按手机号查询的分支」
- 「把『订单查询』试跑一下，没问题就发布」

接下来我会：

1. 先用我的话复述：要解决什么、交给谁、对方拿到后做什么；再整理需求卡（目标、规则、数据、异常、验收），能查到的自己查
2. 只问还缺的：会改变交付的歧义、影响结果的业务规则，以及项目、服务器、访问凭证，尽量都是点选
3. 按业务步骤选节点，生成画布并自动排版，校验后保存草稿
4. 新建或改业务时试跑，按验收用例核对并附证据表；没写进用例的会单独标「未验证」。HTTP 接口会先测服务器访问地址通不通。只改排版、分组、批注、节点标题这类显示时，默认不重新试跑，除非你说要试跑
5. 确认版本号后发布，用表格汇报结果和访问地址

默认：画布竖排；不写接口文档和批注（接口的访问地址写在汇报里）；只有特别复杂的流程才按功能模块分组；新建或改业务时试跑通过后发布，只改显示时保存后即可确认发布。想改就在需求里说，比如「横排」「写一份接口文档」「按模块分组」「只保存草稿」「改完再试跑」。没有对应节点时，我会先给出开发方案，你确认后自动开发、发布，再接着编排。
```
