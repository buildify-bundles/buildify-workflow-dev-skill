# Skill 版本与更新

`prepare.mjs` 会顺带检查版本（等同 `node $S/update-check.mjs`），有新版本时输出一行 `Skill: …`。同一次对话只提示一次：

- 「可从 X 更新到 Y」：在第一条回复开头说一句，然后照常编排，不要停下等回答：

  > buildify-workflow-dev 有新版本 {latest}（当前 {current}）：{notes 用「；」连起来}。说「更新 skill」我来更新。

  这次的汇报表最后加一行「Skill 版本」：`{current}，可更新到 {latest}`。
- 「低于最低版本，必须先问用户是否更新」：当前版本太旧，按它编排可能出错。**停止编排**，说明当前版本、最新版本和要点，请用户确认更新；确认后更新再继续，用户坚持不更新就照常编排，汇报里写明版本过旧。
- 没有 `Skill:` 这一行（已是最新、检查失败或跳过）：什么都不说。

## 用户要求更新或发现旧版仍在使用

1. 对照客户端当前列出的 Skill 路径和正式安装目录。运行 `node "$S/update-check.mjs" --local` 读取 `skillDir` 和 `current`。若客户端指向备份或同时列出多份，先以目标范围内的正式入口为准，重新读取其 `SKILL.md` 并切换脚本路径。检查项目级、全局及旧名 `buildify-flow-dev`。
2. 用户指定本地源码时直接用该目录，包括未提交的修改。用户要求远端更新时运行 `--force` 查预期版本，按 [安装指南](../install.md) 准备独立源码目录。`checked=failed/skipped` 仅表示远端版本未知。`updateAvailable=false` 不能证明安装成功。
3. 从源目录运行 `node "$SRC/scripts/install-local.mjs" --check "$DEST"`。需要安装时用 `--apply`，再用 `--check` 验证文件和同名入口。只检查不安装时保留现场。遇到旧版缺少安装脚本时，从用户指定的新源码或新下载的版本调用。
4. 从目标目录再次运行 `node "$DEST/scripts/update-check.mjs" --local`，核对本地版本、实际路径和来源。重新加载当前任务需要的说明。报告更新前后版本、备份目录、仍有冲突的项目副本及验证范围。客户端若仍显示旧入口，提示新开会话刷新列表。
