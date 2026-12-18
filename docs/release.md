# 发布 ego-browser-mcp

## 本地构建与预演

使用 Node 24、pnpm 11.7.0、Git、npm 和 tar。源码仓库保留 `private: true`。在仓库根目录运行以下命令，生成的产物放在 `release/`。

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
pnpm test:coverage
pnpm pack:release
pnpm test:package
npm publish ./release/zerone-agents-ego-browser-mcp-0.5.0.tgz --dry-run --ignore-scripts --access public
```

`pack:release` 在临时目录重新编译，防止旧 dist 文件混入。它以 Git 反向校验补丁，打包修正后的内置 Adapter、清单、上游许可证和变更说明。运行时以及 SDK 来自固定版本的 npm 依赖。终端用户不需要安装 pnpm 或手动打补丁。ego-lite 单独安装。

`test:package` 需要访问 npm 依赖源。它在临时目录安装 tgz，禁用安装脚本，验证命令入口、版本、独立 Skill 与包内文件一致、默认工具列表、只读命令范围、参数校验和上游风控处理。站点响应使用模拟数据。运行真实验收时可把 `EGO_TEST_ENTRY` 指向试装后的绝对路径 `node_modules/@zerone-agents/ego-browser-mcp/dist/main.js`，再运行 `pnpm test:e2e tests/e2e/live.test.ts`。

GitHub Actions 中手动运行 [Release](../.github/workflows/release.yml) 会执行两版 Node 检查和 npm 预演，生成可下载的 `release` artifact，跳过两个发布作业。预演不会验证 npm 写权限。

## 首次发布前

- 确认 npm 组织 `@zerone-agents` 及公开包名的发布权限，复核 Apache-2.0 许可证和变更说明。GitHub 组织名不代表 npm 组织权限。
- 优先按 [npm 受信发布文档](https://docs.npmjs.com/trusted-publishers/) 配置 GitHub Actions，仓库填 `zerone-agents/ego-browser-mcp`，文件名填 `release.yml`。工作流使用 GitHub 托管的 Node 24 运行器和 OIDC。
- 若首次创建包需要令牌，可在 GitHub Actions 配置临时密钥 `NPM_BOOTSTRAP_TOKEN`，仅授予所需 npm 发布权限。首发后配置受信发布并撤销临时令牌。不要把令牌写入仓库或 MCP 环境。
- 限制谁能推送 `v*` 标签。标签发布作业有 npm 发布和创建 GitHub Release 的权限，普通 PR 没有这些权限。

## 正式发布

将 `package.json` 的版本变更合并到 main，确认预演通过。获得发布授权后，对已验收的 main 提交推送对应的稳定版标签，例如 `v0.5.0`。工作流会拒绝版本不符、预发布标签及未合入 main 的提交。

Node 22、24 均通过后，工作流将已经试装过的 Node 24 构建产物发布到 npm，再创建 GitHub Release，附上同一份 tgz、独立 Skill 压缩包和 SHA256SUMS。使用 `sha256sum -c SHA256SUMS` 校验下载内容，macOS 可用 `shasum -a 256 -c SHA256SUMS`。

若 npm 已成功而 GitHub Release 失败，先核对 npm 版本和仓库发布记录，只重跑失败的 GitHub Release 作业。不要覆盖已发布的 npm 版本或挪动已发布的标签。代码有误时使用新版本。
