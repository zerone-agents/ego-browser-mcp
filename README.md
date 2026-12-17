# ego-browser-mcp

为 Codex 和 Zerone App 等客户端提供本地浏览器工具。只需安装一个 Ego Lite 浏览器。通用操作使用 Ego Lite 原生 SDK，站点查询复用 BrowserMCP 的 Adapter，无需另装浏览器、扩展或启动 BrowserMCP 服务。

**共享登录态，分开操作页面。** 服务使用 Ego Lite 默认选择的 [Profile](https://lite.ego.app/document/en/docs/multiple-profiles)，为任务创建独立 [Space](https://lite.ego.app/document/en/docs/space)。在同一 Profile 下，Agent 可以使用你已登录的站点。账号切换、退出和站点数据变更也可能影响彼此。只授权可信客户端和所需操作。通用浏览器任务可交给你操作，交还后通过 `browser.resume` 继续。

服务启动时通过 MCP 初始化响应提供 `instructions`。可选的 [ego-browser-mcp Skill](skills/ego-browser-mcp/SKILL.md) 补充多步搜索、结果比较、分页和接管流程。两者均根据当前授权工具工作。接口和实测记录见 [App #251 接入文档](docs/app-251.md)。

## Agent 安装咒语

点击下方代码块右上角的复制按钮，整段发给能操作本机的 Agent。想自己安装，直接看[快速开始](#快速开始)。

```text
请帮我在当前 MCP 客户端安装并验证 ego-browser-mcp，客户端支持 Skill 时也安装同版本的配套 Skill。
项目地址 https://github.com/zerone-agents/ego-browser-mcp

1. 阅读项目 README，检查已有配置、Node.js 和 ego-lite。保留已有授权和其他服务，不覆盖同名配置。若无法确定目标客户端，请先问我。
2. 优先使用已发布的官方 npm 包 @zerone-agents/ego-browser-mcp，固定具体版本。如果尚未发布，使用本地项目或从上述仓库获取源码，按 README 用 pnpm 构建并运行 doctor。
3. 在客户端注册名为 ego 的 stdio 服务。使用稳定的绝对路径，确保客户端能找到 ego-browser。将配套的 ego-browser-mcp Skill 放入客户端的 skills 目录。
4. 只授权我明确要求的只读工具。未指定时先保持零授权，告诉我如何按需开启。不要导入浏览器资料、读取私人内容或索取登录凭据。
5. 验证 MCP 初始化和工具列表，核对授权是否一致。最后告诉我安装版本、配置和 Skill 路径、验证结果，以及是否需要重启客户端。无法完成的步骤请说明原因。
```

## 通用浏览器操作（0.2.0 起）

没有站点 Adapter 时，可单独授权一个 HTTPS 来源，使用 `browser.*` 在多个调用之间保留页面。默认关闭，已有站点授权不受影响。点击、填写和接管恢复要求客户端向用户征询。参见[客户端配置、npm 设置样例与接管流程](docs/browser.md)。

## 快速开始

以下命令适用于 macOS 或 Linux。已有本地安装包或希望使用 npx，可在第 1 步后跳到[使用安装包](#使用安装包)。

### 1. 检查运行环境

安装 [Node.js](https://nodejs.org/)（推荐 24，最低 22.13）和 [ego-lite](https://github.com/citrolabs/ego-lite)。MCP 不包含浏览器。当前验证过的 `ego-browser` 版本为 `0.6.5.30`。

```sh
node --version
ego-browser --version
```

### 2. 获取源码并构建

需要 Git 和 pnpm 11.7.0。已有源码时，进入仓库根目录，从 `pnpm install` 开始执行。请保留安装目录，客户端每次启动时都会使用其中的文件。

```sh
git clone https://github.com/zerone-agents/ego-browser-mcp.git
cd ego-browser-mcp
pnpm install --frozen-lockfile
pnpm build
pnpm doctor
```

看到 `Adapters OK` 和 `ego-browser 0.6.5.30 SDK session OK` 后继续。用 `pnpm doctor --verbose` 查看可授权的命令及预检结果。

### 3. 注册 MCP 服务

以 Codex CLI 为例，在仓库根目录执行下面的命令。示例只开启 B 站搜索和视频详情。按需替换 `EGO_ADAPTER_GRANTS`，或删除该行以零授权启动。已有名为 `ego` 的配置时，先用 `codex mcp get ego` 核对，避免覆盖。

```sh
codex mcp add ego \
  --env "EGO_BIN=$(command -v ego-browser)" \
  --env EGO_ADAPTER_GRANTS=bilibili.search,bilibili.video \
  -- "$(command -v node)" "$PWD/dist/main.js"
codex mcp get ego
```

其他客户端选择 stdio 方式，用 Node.js 的绝对路径作为 `command`，把 `dist/main.js` 的绝对路径作为唯一参数，并设置相同的环境变量。参见 [TOML 和 JSON 示例](docs/app-251.md#启动与授权)。

### 4. 验证安装

重新加载客户端，打开新会话。可以先发这句话，验证连接和权限，无需访问网站。

```text
请列出 ego 服务当前可用的 MCP 工具，不要调用它们。
```

按上面的示例，应看到 `bilibili.search` 和 `bilibili.video`。未授权时列表为空属于正常现象。若客户端找不到浏览器，检查 `EGO_BIN` 是否指向 `ego-browser` 的绝对路径。需要多步查询指导时可继续[安装 Skill](#可选-skill)。

## 使用安装包

**本地 tgz**　从 [GitHub Releases](https://github.com/zerone-agents/ego-browser-mcp/releases) 下载所需版本，或在源码目录执行 `pnpm pack:release` 生成安装包。在准备长期保留的安装目录中执行以下命令，将示例路径替换为实际文件路径。

```sh
npm install /absolute/path/to/zerone-agents-ego-browser-mcp-0.3.1.tgz
./node_modules/.bin/ego-browser-mcp --version
./node_modules/.bin/ego-browser-mcp --skill-path
```

将第 3 步中 `"$PWD/dist/main.js"` 替换为 `"$PWD/node_modules/@zerone-agents/ego-browser-mcp/dist/main.js"`，再按第 4 步验证。

**npm / npx**　确认目标版本已发布到 npm 后，可直接使用以下配置。若客户端找不到 `ego-browser`，在 `env` 中补充 `EGO_BIN`。

```json
{
  "mcpServers": {
    "ego": {
      "command": "npx",
      "args": ["-y", "@zerone-agents/ego-browser-mcp@0.3.1"],
      "env": { "EGO_ADAPTER_GRANTS": "bilibili.search,bilibili.video" }
    }
  }
}
```

## 可选 Skill

Skill 指导 Agent 根据当前授权选择站点查询或浏览器会话，并在人工接管后继续任务。MCP 可以独立运行。Codex 用户可在仓库根目录或本地 npm 安装目录执行下方命令。已有同名 Skill 时会跳过复制。升级 npm 包不会自动更新已复制的 Skill。升级时请先备份本地修改，再用新版目录替换旧副本并重新加载客户端。

```sh
skills_dir="${CODEX_HOME:-$HOME/.codex}/skills"
skill_src="$PWD/skills/ego-browser-mcp"
if [ ! -f "$skill_src/SKILL.md" ]; then
  skill_src="$(./node_modules/.bin/ego-browser-mcp --skill-path)"
fi
mkdir -p "$skills_dir"
if [ -f "$skill_src/SKILL.md" ] && [ ! -e "$skills_dir/ego-browser-mcp" ]; then
  cp -R "$skill_src" "$skills_dir/"
fi
```

使用 npx 时，也可以下载对应版本的 `ego-browser-mcp-skill-0.3.1.tar.gz`，将其中的 `ego-browser-mcp` 目录解压到客户端的 skills 目录。重新加载后，用 `$ego-browser-mcp` 指定该 Skill。安装 Skill 不会注册服务或修改授权。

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
2. 服务按上游只读属性、支持的浏览器能力和客户端授权筛选发现结果，执行前再次校验。此流程只需 `bilibili.search` 和 `bilibili.video`。
3. EgoBackend 为任务管理 TaskSpace 和页面。[客户端示例](examples/compare.ts)按搜索顺序跳过无 BV 号记录，逐条读取详情。结果不足两条时说明缺口。
4. 服务返回结构化数据、来源、执行路径和错误。客户端负责最终展示和用户交互。登录、验证和权限拒绝需要用户介入。
5. 完成、取消或超时后释放本任务资源，保留用户页面。站点查询不接受任意 JS 或点击。通用浏览器仅能操作经用户确认的快照控件。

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

日常使用 `pnpm test` 运行离线测试，或使用 `pnpm test:watch` 监听变化。构建产物位于 `dist/`。使用 `node tests/fixtures/offline.mjs` 可通过固定授权和样本离线调试 stdio 协议。分层用例与真实环境验收见[测试规范](docs/agents/testing.md)。

构建 npm 包、Skill 压缩包和预演标签发布见[发布说明](docs/release.md)。

## 许可证

本项目采用 [Apache License 2.0](LICENSE)。
