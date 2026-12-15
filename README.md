# ego-browser-mcp

独立运行的本地 MCP 服务，计划通过 BrowserMCP 调度网站适配器，由外部安装的 ego-lite 执行浏览器操作。首个目标客户端是 Codex 和 Zerone App。服务不依赖 Zerone App 或 Kaze。

**当前状态**　设计与原型验证阶段。仓库尚无可安装版本。此前的独立实验验证了有限的页面桥接和进程内 MCP 通信，尚未验证外部客户端通过 stdio 启动、取消和恢复任务。

## 首个可验收流程

用户要求搜索 B 站的 Python 入门教程，比较前两条有效视频的作者、时长和分集，附来源链接。

1. 客户端按需启动独立 Node 进程，通过 stdio 发现只读工具。
2. 服务按客户端授权和命令白名单筛选发现结果，执行前再次校验。首期仅验证 `bilibili.search`、`bilibili.video` 和 `bilibili.ranking`。
3. EgoBackend 为任务管理 TaskSpace 和页面。按搜索顺序跳过无 BV 号记录，逐条读取详情。结果不足两条时说明缺口。
4. 服务返回结构化数据、来源、执行路径和错误。客户端负责最终展示和用户交互。登录、验证和权限拒绝需要用户介入。
5. 完成、取消或超时后释放本任务资源，保留用户页面。原型中的任意 JS 和通用点击不对客户端开放。

## 边界

本项目负责 MCP 协议、BrowserMCP 版本兼容、EgoBackend、任务隔离与清理、受限工具和跨客户端测试。[Zerone App #251](https://github.com/zerone-agents/zerone-app/issues/251) 负责 App 设置、依赖检测、授权与接管界面、SDK 接入及端到端验收。

优先验证 [BrowserMCP](https://github.com/jackwener/BrowserMCP) 与 [ego-lite](https://github.com/citrolabs/ego-lite)。OpenCLI 作为后续适配器来源。上游 0.0.44 仅正式导出 adapter-sdk，独立进程和上游接口的选择需验证。发布前评估许可证、分发方式及版本兼容性。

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
