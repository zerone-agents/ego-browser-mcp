# 提交与 PR 规范

## 划分变更

一个提交解决一个可独立说明、验证和回退的问题。行为变更与对应测试、契约文档一起提交。将无关格式化、重构和依赖升级分开。仅在依赖变动需要时更新锁文件。

## 提交前

1. 用 `git status --short` 和 `git diff` 核对工作区，检查已有暂存内容。按文件或差异块选择本次变更，保留他人工作。排除浏览器配置、会话数据、未脱敏录制和本地日志。
2. 按[测试规范](testing.md)核对变更对应的验证结果。用 `git diff --cached` 逐项确认待提交范围，运行 `git diff --cached --check` 消除空白错误。

## 提交信息

采用 Conventional Commits 格式 `type(scope): summary`。标题用英文祈使句，省略句末句号。跨模块变更可省略括号及范围。范围选稳定的模块名，如 `mcp`、`backend`、`bilibili`。

按主要意图选类型。新增能力用 `feat`，修复用 `fix`，保持行为的重构用 `refactor`，单独补测试用 `test`，文档用 `docs`，构建和持续集成分别用 `build`、`ci`。

```text
fix(backend): release pages created after cancellation
test(mcp): cover revoked access after tool discovery
docs: describe the standalone stdio acceptance flow
```

破坏兼容性时在冒号前加 `!`，并在正文后的 `BREAKING CHANGE:` 段落说明旧行为、影响和迁移步骤。

## 推送与 PR

推送前核对远端、目标分支和待推送提交。按用户授权范围执行远程写入，区分推送、创建 PR 与合并。推送后核对远端返回的分支和提交。

PR 说明写清变更动机、可观察行为、验证结果和未验证项。涉及公共契约时补充兼容性和迁移说明。有关联工单时附链接，跨仓库引用使用完整仓库名，仅在确实解决工单时使用自动关闭关键词。
