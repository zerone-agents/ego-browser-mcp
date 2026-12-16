# ego-browser-mcp

独立运行的本地 MCP 服务，通过 BrowserMCP 调度网站适配器，由外部安装的 ego-lite 执行浏览器操作。首个目标客户端是 Codex 和 Zerone App。服务不依赖 Zerone App 或 Kaze。

**当前状态**　可从源码构建并通过 stdio 启动，已验证标准 MCP 客户端和 Codex app-server。尚未发布安装包。接口、部署示例、版本约束和实测数据见 [App #251 接入与验收记录](docs/app-251.md)。

## 快速开始

使用 Node.js 24 和 pnpm 11.7.0，另行安装 ego-lite 并确保 `ego-browser` 可执行。

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm doctor
EGO_ADAPTER_GRANTS=bilibili.search,bilibili.video,bilibili.ranking node dist/main.js
```

最后一行等待 MCP 客户端输入。未配置授权时工具列表为空。仅测试协议和样本时，可将客户端启动命令改为 `node tests/fixtures/offline.mjs`，无需浏览器。该入口使用固定的测试授权，仅供本地验收。

## Adapter 发现和复用

服务从 BrowserMCP 内置清单读取站点、命令和读写类型，复用上游参数校验和执行逻辑。EgoBackend 按浏览器能力做兼容性预检，无需登记网站、命令或 API 路径。客户端只能调用通过预检且显式授权的工具。

BrowserMCP 0.0.44 的 149 条内置命令中，103 条声明只读，全部通过预检。默认开放 0 条。已验证全部候选的 MCP 发现和模拟分发，实际执行取决于登录状态、站点和浏览器环境。见[六类接口的支持范围与验证限制](docs/app-251.md#动态发现与权限)。

- `pnpm doctor` 列出候选命令，`pnpm doctor --verbose` 解释哪些只读命令缺少所需能力。
- 旧变量 `EGO_GRANTS` 仅识别最初的三条 B 站命令。旧配置中的其他名称继续忽略。
- 所有兼容的只读命令均可按全名授权，例如 `EGO_ADAPTER_GRANTS=reddit.search,reddit.hot`。两个变量的有效授权合并，不支持通配符。只读工具也可能访问当前会话的个人数据，请逐项确认。
- 每次调用执行一条上游命令。多步比较由客户端组合，公开页面回退由上游 Adapter 负责，见[迁移说明](docs/app-251.md#从早期草稿迁移)。

## 首个可验收流程

用户要求搜索 B 站的 Python 入门教程，比较前两条有效视频的作者、时长和分集，附来源链接。

1. 客户端按需启动独立 Node 进程，通过 stdio 发现只读工具。
2. 服务按上游只读属性、支持的浏览器能力和客户端授权筛选发现结果，执行前再次校验。此流程使用 `bilibili.search`、`bilibili.video` 和 `bilibili.ranking`。
3. EgoBackend 为任务管理 TaskSpace 和页面。[客户端示例](examples/compare.ts)按搜索顺序跳过无 BV 号记录，逐条读取详情。结果不足两条时说明缺口。
4. 服务返回结构化数据、来源、执行路径和错误。客户端负责最终展示和用户交互。登录、验证和权限拒绝需要用户介入。
5. 完成、取消或超时后释放本任务资源，保留用户页面。原型中的任意 JS 和通用点击不对客户端开放。

## 边界

本项目负责 MCP 协议、BrowserMCP 版本兼容、EgoBackend、任务隔离与清理、受限工具和跨客户端测试。[Zerone App #251](https://github.com/zerone-agents/zerone-app/issues/251) 负责 App 设置、依赖检测、授权与接管界面、SDK 接入及端到端验收。

当前接入 [BrowserMCP](https://github.com/jackwener/BrowserMCP) 与 [ego-lite](https://github.com/citrolabs/ego-lite)。OpenCLI 作为后续适配器来源。上游 0.0.44 仅正式导出 adapter-sdk，版本检测和内部模块定位集中在 [upstream.ts](src/backend/upstream.ts)。

## 本地开发

推荐 Node.js 24，开发工具最低要求 22.13。使用 [package.json](package.json) 指定的 pnpm 版本。

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
pnpm test:coverage
```

日常使用 `pnpm test` 运行离线测试，或使用 `pnpm test:watch` 监听变化。构建产物位于 `dist/`。分层用例与真实环境验收见[测试规范](docs/agents/testing.md)。

## 许可证

本项目采用 [Apache License 2.0](LICENSE)。
