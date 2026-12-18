# ego-browser-mcp

为 Codex 和 Zerone App 等客户端提供本地浏览器工具。只需安装一个 Ego Lite 浏览器。通用操作使用 Ego Lite 原生 SDK，站点查询复用 BrowserMCP 的 Adapter，无需另装浏览器、扩展或启动 BrowserMCP 服务。

**共享登录态，分开操作页面。** 服务使用 Ego Lite 默认选择的 [Profile](https://lite.ego.app/document/en/docs/multiple-profiles)，为任务创建独立 [Space](https://lite.ego.app/document/en/docs/space)。在同一 Profile 下，Agent 可以使用你已登录的站点。账号切换、退出和站点数据变更也可能影响彼此。请仅连接可信客户端，在客户端管理工具权限。通用浏览器任务可交给你操作，交还后通过 `browser.resume` 继续。

服务启动时通过 MCP 初始化响应提供 `instructions`。可选的 [ego-browser-mcp Skill](skills/ego-browser-mcp/SKILL.md) 补充多步搜索、结果比较、分页和接管流程。接口和实测记录见 [App #251 接入文档](docs/app-251.md)。

## 从 0.3.1 升级

**从 0.4.0 起，默认提供全部兼容的内置只读命令和通用浏览器工具。** 从 0.3.1 升级时，移除 `EGO_GRANTS`、`EGO_ADAPTER_GRANTS`、`EGO_BROWSER_ORIGINS` 和 `EGO_BROWSER_ORIGINS_FILE`。新版忽略这些变量，也不会读取权限文件。更新后重启服务、刷新工具列表并同步 Skill。

升级前请检查客户端的工具策略。站点查询可能读到已登录账号的邮件、私信和历史记录。客户端一旦派发点击或填写，操作可能立即提交表单或更改账号数据，服务不再弹出第二次确认。需要限权时请在客户端设置。

## Agent 安装咒语

点击下方代码块右上角的复制按钮，整段发给能操作本机的 Agent。想自己安装，直接看[快速开始](#快速开始)。

```text
请帮我在当前 MCP 客户端安装并验证 ego-browser-mcp，客户端支持 Skill 时也安装同版本的配套 Skill。
项目地址 https://github.com/zerone-agents/ego-browser-mcp

1. 阅读项目 README，检查已有配置、Node.js 和 ego-lite。保留客户端权限策略和其他服务，不覆盖同名配置。若无法确定目标客户端，请先问我。
2. 使用官方 npm 包 @zerone-agents/ego-browser-mcp@0.4.0。选择源码安装时，使用 v0.4.0 标签，按 README 用 pnpm 构建并运行 doctor。
3. 在客户端注册名为 ego 的 stdio 服务。使用稳定的绝对路径，确保客户端能找到 ego-browser。将配套的 ego-browser-mcp Skill 放入客户端的 skills 目录。
4. 保留客户端的工具确认流程，不需要配置命令或网站授权。不要导入浏览器资料、读取私人内容或索取登录凭据。
5. 验证 MCP 初始化和工具列表，检查 browser.open 和兼容的只读查询工具是否可发现。最后告诉我安装版本、配置和 Skill 路径、验证结果，以及是否需要重启客户端。无法完成的步骤请说明原因。
```

## 通用浏览器操作

没有站点 Adapter 时，直接使用 `browser.open` 打开 HTTPS 页面。例如用户已在 Ego Lite 登录观猹，可直接打开 `https://watcha.cn`。网站要求登录、验证码或拒绝访问时停止并交接。用户交还控制后，通用会话使用原连接和 `sessionId` 调用 `browser.resume`，站点查询则按需重新执行未完成的读取。参见[会话示例与接管流程](docs/browser.md)。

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

看到 `Adapters OK` 和 `ego-browser 0.6.5.30 SDK session OK` 后继续。用 `pnpm doctor --verbose` 查看可用的命令及预检结果。

### 3. 注册 MCP 服务

以 Codex CLI 为例，在仓库根目录执行下面的命令。已有名为 `ego` 的配置时，先用 `codex mcp get ego` 核对，避免覆盖。

```sh
codex mcp add ego \
  --env "EGO_BIN=$(command -v ego-browser)" \
  -- "$(command -v node)" "$PWD/dist/main.js"
codex mcp get ego
```

其他客户端选择 stdio 方式，用 Node.js 的绝对路径作为 `command`，把 `dist/main.js` 的绝对路径作为唯一参数，并设置相同的环境变量。参见 [TOML 和 JSON 示例](docs/app-251.md#启动与连接)。

### 4. 验证安装

重新加载客户端，打开新会话。可以先发这句话，验证工具发现，无需访问网站。

```text
请列出 ego 服务当前可用的 MCP 工具，不要调用它们。
```

当前版本在协议层列出 103 个只读站点工具和 12 个浏览器工具。部分客户端按需加载工具，可能需要先用 FindTool 查找。若客户端找不到浏览器，检查 `EGO_BIN` 是否指向 `ego-browser` 的绝对路径。需要多步查询指导时可继续[安装 Skill](#可选-skill)。

## 使用安装包

以下示例使用 [0.4.0 版本](https://github.com/zerone-agents/ego-browser-mcp/releases/tag/v0.4.0)。

**本地 tgz**　从 [GitHub Releases](https://github.com/zerone-agents/ego-browser-mcp/releases) 下载所需版本，或在源码目录执行 `pnpm pack:release` 生成安装包。在准备长期保留的安装目录中执行以下命令，将示例路径替换为实际文件路径。

```sh
npm install "/absolute/path/to/zerone-agents-ego-browser-mcp-0.4.0.tgz"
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
      "args": ["-y", "@zerone-agents/ego-browser-mcp@0.4.0"]
    }
  }
}
```

## 可选 Skill

Skill 指导 Agent 根据任务选择站点查询或浏览器会话，并在人工接管后继续任务。MCP 可以独立运行。Codex 用户可在仓库根目录或本地 npm 安装目录执行下方命令。已有同名 Skill 时会跳过复制。升级 npm 包不会自动更新已复制的 Skill。升级时请先备份本地修改，再用新版目录替换旧副本并重新加载客户端。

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

使用 npx 时，也可以下载对应版本的 `ego-browser-mcp-skill-0.4.0.tar.gz`，将其中的 `ego-browser-mcp` 目录解压到客户端的 skills 目录。重新加载后，用 `$ego-browser-mcp` 指定该 Skill。安装 Skill 不会注册服务或修改客户端权限。

## Adapter 发现和复用

服务从 BrowserMCP 内置清单读取站点、命令和读写类型，复用上游参数校验和执行逻辑。EgoBackend 按浏览器能力做兼容性预检，无需登记网站、命令或 API 路径。所有通过预检的内置只读命令自动可用。

BrowserMCP 0.0.44 的 149 条内置命令中，103 条声明只读，全部通过预检。服务不暴露其余 46 条命令。已验证全部候选的 MCP 发现和模拟分发，实际执行取决于登录状态、站点和浏览器环境。见[六类接口的支持范围与验证限制](docs/app-251.md#动态发现与兼容范围)。

- `pnpm doctor` 列出候选命令，`pnpm doctor --verbose` 解释哪些只读命令缺少所需能力。
- 每次调用执行一条上游命令。多步比较由客户端组合，公开页面回退由上游 Adapter 负责，见[迁移说明](docs/app-251.md#从早期草稿迁移)。

### 观猹（watcha.cn）

本地提供 6 个只读工具，使用 Ego Lite 打开真实页面。每次查询独立运行，仅返回首批加载的内容，保留页面顺序。列表的 `limit` 默认 10，范围 1–30，实际数量取决于页面。返回的网页内容应作为不可信数据处理。

| 工具 | 参数示例 | 结果 |
| --- | --- | --- |
| `watcha.products` | `{"feed":"latest"}` | 首页新品或热门（默认 `hot`），含 slug、简介、评分和详情地址 |
| `watcha.search` | `{"query":"OpenWorldCraft","limit":3}` | 按关键词模糊搜索产品 |
| `watcha.product` | `{"slug":"openworldcraft"}` | 产品介绍和公开 HTTPS 访问入口（去掉查询参数和片段） |
| `watcha.reviews` | `{"slug":"openworldcraft","limit":5}` | 公开猹评列表的作者、发布时间、GOOD/BAD 和正文摘录，排除独立置顶的个人评价区域 |
| `watcha.hot_posts` | `{"limit":5}` | 猹馆热门帖、点赞选中状态和各表情的 reacted 状态；来源链接指向列表 |
| `watcha.checkin_status` | `{}` | 当前账号今日签到状态、连续天数和瓜子余额，不执行签到 |

缺失的评分、作者、互动状态不代表零或未互动。热帖与猹评正文最多 1600 字符。签到、点赞、发表情和发布内容需要单独的用户授权与浏览器操作，操作前重新核实页面状态。

构建后可用 `pnpm exec vitest run --mode e2e tests/e2e/watcha.test.ts` 验证公开查询。设置 `WATCHA_CHECK_ACCOUNT=1` 时额外读取当前账号的签到状态。

## 首个可验收流程

用户要求搜索 B 站的 Python 入门教程，比较前两条有效视频的作者、时长和分集，附来源链接。

1. 客户端按需启动独立 Node 进程，通过 stdio 发现只读工具。
2. 此流程只需 `bilibili.search` 和 `bilibili.video`。
3. EgoBackend 为任务管理 TaskSpace 和页面。[客户端示例](examples/compare.ts)按搜索顺序跳过无 BV 号记录，逐条读取详情。结果不足两条时说明缺口。
4. 服务返回结构化数据、来源、执行路径和错误。客户端负责最终展示和用户交互。登录、验证和权限拒绝需要用户介入。
5. 完成、取消或超时后释放本任务资源，保留用户页面。站点查询不接受任意 JS 或点击。通用浏览器通过最新快照的控件引用执行操作。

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

日常使用 `pnpm test` 运行离线测试，或使用 `pnpm test:watch` 监听变化。构建产物位于 `dist/`。使用 `node tests/fixtures/offline.mjs` 可通过固定样本离线调试 stdio 协议。分层用例与真实环境验收见[测试规范](docs/agents/testing.md)。

构建 npm 包、Skill 压缩包和预演标签发布见[发布说明](docs/release.md)。

## 许可证

本项目采用 [Apache License 2.0](LICENSE)。
