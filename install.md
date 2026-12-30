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

唯一必须由用户提供的是 buildify-cli 密钥（控制台「系统设置 → API Keys → buildify-cli 密钥」创建，见第 5 步）。其余只在下面明确写了「停下问」的情况才问。

## 规则

- 目录名必须是 `buildify-workflow-dev`，不能用仓库名 `buildify-workflow-dev-skill`。根目录直接有 `SKILL.md`（`name: buildify-workflow-dev`）。
- 不要手抄文件，不要改 `SKILL.md`。
- **禁止**写入 `~/.cursor/skills-cursor/`（Cursor 内置技能目录）。
- 不用 `sudo`，不改系统 Python，不改 shell 配置文件。所有东西装在用户目录下。
- 密钥不要写进仓库，不要回显明文。

## 1. 判断客户端和目录

**客户端**：就是你自己所在的产品，按你的系统提示判断。判断不出时看环境变量（`CURSOR_*` → Cursor，`CLAUDECODE` → Claude Code，`CODEX_*` → Codex），再看家目录里有哪些下表的文件夹。

**范围**：用户说了「当前仓库 / 项目级 / 团队共享」才装到仓库里，否则一律**全局**。

**已经装过**：先在下表所有目录（全局和当前仓库）里找 `buildify-workflow-dev/SKILL.md`。找到就**原地更新那一份**，不要再装一份新的。更新前记下旧版本：读那一份里的 `version.json` 的 `version`，没有这个文件就记为「未知」。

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

## 2. 取文件

先 `mkdir -p "$(dirname "$DEST")"`，再按 `DEST` 的现状处理：

| `DEST` 现状 | 做法 |
|---|---|
| 不存在 | 克隆，见下 |
| 是 git 仓库，origin 是 GitHub 或 Gitee 那两个地址（含 `git@` 形式） | GitHub：`git -C "$DEST" pull --ff-only`；Gitee：`git -C "$DEST" -c protocol.version=1 pull --ff-only`。失败（有本地改动、分叉，或报 `protocol` / `unsupported`）就按下一行处理 |
| 是本 skill 的旧副本（`SKILL.md` 里 `name: buildify-workflow-dev`），但不是 git 仓库或 pull 失败 | 整个目录改名为 `"$DEST.bak-$(date +%Y%m%d%H%M%S)"` 备份，再重新克隆，汇报里写备份路径 |
| 是 git 仓库但 origin 是别的地址，或里面是别的东西 | **停下问用户**，不要覆盖，也不要改 remote |

克隆只用 `https://` 地址，不要用 `git://` 或 `git@gitee.com:`。Gitee 不支持 git 协议 v2，克隆时加 `-c protocol.version=1`（只对这一条命令生效，不要改用户的 git 配置）。有 `git` 就先 GitHub 浅克隆，失败再 Gitee 浅克隆，浅克隆还失败就去掉 `--depth 1` 完整克隆一次。每次重试前，`$DEST` 存在但里面没有 `SKILL.md` 时，先删掉这个半成品目录：

```bash
[ -d "$DEST" ] && [ ! -f "$DEST/SKILL.md" ] && rm -rf "$DEST"
git clone --depth 1 https://github.com/buildify-bundles/buildify-workflow-dev-skill.git "$DEST" \
  || { [ -d "$DEST" ] && [ ! -f "$DEST/SKILL.md" ] && rm -rf "$DEST"
       git -c protocol.version=1 clone --depth 1 https://gitee.com/buildify/buildify-workflow-dev-skill.git "$DEST"; } \
  || { [ -d "$DEST" ] && [ ! -f "$DEST/SKILL.md" ] && rm -rf "$DEST"
       git -c protocol.version=1 clone https://gitee.com/buildify/buildify-workflow-dev-skill.git "$DEST"; }
```

报错里出现 `protocol`、`unsupported`，或者实际请求的地址被改写成 `git://` / `git@`（用户 git 配置里有 `url.*.insteadOf`）时，不改用户的 git 配置，直接走下面的下载。

没有 `git`，或上面三次克隆都失败时，先下 GitHub 压缩包，不要让用户去装 git：

```bash
mkdir -p "$DEST" && curl -fsSL --max-time 60 \
  https://codeload.github.com/buildify-bundles/buildify-workflow-dev-skill/tar.gz/refs/heads/main \
  | tar -xz -C "$DEST" --strip-components 1
```

压缩包也下不来，就从 Gitee 逐个下载文件。不要下 Gitee 的 zip，匿名下载常常要求登录：

```bash
BASE=https://gitee.com/buildify/buildify-workflow-dev-skill/raw/main
for f in SKILL.md README.md install.md version.json reference/cli.md reference/flow-json.md reference/expressions.md \
         reference/recipes.md reference/comment-node.md reference/report.md reference/missing-bundle.md \
         reference/layout-manual.md reference/credentials.md reference/http.md reference/workspace.md \
         reference/data-consistency.md reference/alerts.md reference/update.md reference/design.md \
         scripts/layout.mjs scripts/check.mjs scripts/catalog.mjs scripts/build.mjs scripts/result.mjs \
         scripts/draft.mjs scripts/prepare.mjs scripts/ship.mjs scripts/trial.mjs scripts/release.mjs \
         scripts/update-check.mjs scripts/lib/catalog-store.mjs scripts/lib/help.mjs scripts/lib/run.mjs \
         scripts/lib/readability.mjs scripts/lib/cases.mjs \
         scripts/vendor/dagre.min.js scripts/vendor/dagre.LICENSE; do
  mkdir -p "$DEST/$(dirname "$f")" && curl -fsSL --max-time 60 "$BASE/$f" -o "$DEST/$f" || echo "下载失败 $f"
done
```

压缩包和逐个文件装出来的副本以后更新时，就按「旧副本」那一行备份后重装。克隆后若多了一层 `buildify-workflow-dev-skill/`，把内容挪到 `DEST` 根下。

## 3. 校验文件

```bash
grep -E '^name: buildify-workflow-dev$' "$DEST/SKILL.md"
for f in version.json reference/cli.md reference/flow-json.md reference/expressions.md reference/recipes.md \
         reference/comment-node.md reference/report.md reference/missing-bundle.md \
         reference/layout-manual.md reference/credentials.md reference/http.md reference/workspace.md \
         reference/data-consistency.md reference/alerts.md reference/update.md reference/design.md \
         scripts/layout.mjs scripts/check.mjs scripts/catalog.mjs scripts/build.mjs scripts/result.mjs \
         scripts/draft.mjs scripts/prepare.mjs scripts/ship.mjs scripts/trial.mjs scripts/release.mjs \
         scripts/update-check.mjs scripts/lib/catalog-store.mjs scripts/lib/help.mjs scripts/lib/run.mjs \
         scripts/lib/readability.mjs scripts/lib/cases.mjs \
         scripts/vendor/dagre.min.js; do test -f "$DEST/$f" || echo "缺少 $f"; done
```

有缺失就换另一个来源重取一次；还缺就把路径和 `ls` 结果告诉用户，不要假装成功。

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

装完 `buildify help` 确认，再看 `buildify version`：低于 **1.5.0** 时按第 1 条升级一次。升不上去就照常继续：1.4.x 的凭证显示名还在 JSON 的 `label` 里，脚本会退回读它；1.3.x 没有工作区显示名，提问和汇报仍用 profile 名；再低时脚本会退回旧命令（拉目录变慢、新建流程多一次保存），1.2.0 以下还没有改凭证、删凭证的命令，在汇报里说明。找不到命令时多半是 `~/.local/bin`（Windows 是 `%USERPROFILE%\.local\bin`）不在 `PATH` 里：后续直接用绝对路径调用，汇报里提一句把它加进 `PATH`，不要替用户改 shell 配置。全部失败才把最后一条命令的输出告诉用户。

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

- `node --version` ≥ 18：目录、生成画布、排版和检查脚本可用（不用 `npm install`），用 `bash "$DEST/scripts/smoke.sh"` 确认（离线，最后一行是「smoke: 全部通过」；逐个文件下载的副本没有 smoke.sh，改用 `node "$DEST/scripts/build.mjs" --help`）。没有或版本太低时不要装 Node，只在汇报里说：编排时改用手算坐标、人工核对边和图标。
- 同一 skills 根目录下有没有 `buildify-bundle-dev/SKILL.md`。没有不用现在装：编排时缺软件包或节点，用户确认默认方案后再按 <https://buildify.cn/buildify-bundle-dev/install.md> 安装（旧版不支持建包时原地更新），由它建包、开发和发布。

## 7. 汇报

一张表，路径写绝对路径：

| 项 | 内容 |
| --- | --- |
| 安装位置 | `/Users/me/.cursor/skills/buildify-workflow-dev`（新装 / 已更新 / 旧副本已备份到 …） |
| Skill 版本 | `1.0.0`（新装 / 从 0.9.0 更新 / 已是最新），取自 `version.json`；有更新时附上 `notes` 要点 |
| 来源 | GitHub git / Gitee git / GitHub 压缩包 / Gitee 逐个文件 |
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
