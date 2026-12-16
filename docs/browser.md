# 通用浏览器会话

[Issue #4](https://github.com/zerone-agents/ego-browser-mcp/issues/4) 适用于没有 BrowserMCP Adapter 的站点。当前从源码构建，已发布的 0.1.1 仅支持站点查询。

## 客户端配置

每个用户和授权上下文启动独立的 stdio 进程。以下配置只允许在 npm 的 HTTPS 来源操作。把路径替换成本机绝对路径，客户端应支持 MCP 表单征询（`elicitation.form`），并将每个请求交给用户决定。

```json
{
  "mcpServers": {
    "ego-settings": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/ego-browser-mcp/dist/main.js"],
      "env": {
        "EGO_BIN": "/absolute/path/to/ego-browser",
        "EGO_BROWSER_ORIGINS": "https://www.npmjs.com"
      }
    }
  }
}
```

- 默认关闭。站点查询的 `EGO_GRANTS` 和 `EGO_ADAPTER_GRANTS` 不授予浏览器权限。启用通用操作后，页面可能使用浏览器已有的登录状态，请仅授权可信来源和可信客户端。
- 来源为规范的 HTTPS origin，多个用逗号或空白分隔，不含路径、尾斜线或通配符。每个会话绑定一个来源。导航参数不接受用户名、密码、查询串或片段。遇到跨来源跳转时暂停。来源限制控制可操作的主页面，不能隔离网站自身发出的网络请求。
- 需要运行中撤权时设置 `EGO_BROWSER_ORIGINS_FILE`，指向由可信启动方维护的纯文本文件，格式同上。文件优先，读取失败或为空时禁用。每次发现、调用及用户确认后重新检查。撤权后若清理失败，调用返回的 `permission_denied` 会携带 `residual`，列出未确认释放的会话标识。修改环境变量需重启进程。
- 每条连接同时保留一个会话，同一会话串行调用。超时沿用 `EGO_TIMEOUT_MS`，空闲五分钟过期。普通任务取消、异常、断连和结束时释放所属空间。已交给用户的空间在恢复前保留，过期或结束后由用户关闭。不要在多个客户端之间共享进程或复用会话 ID。

## 浏览器里显示的任务名称

`browser.open` 可传入可选的 `title`，例如 `{"url":"https://www.npmjs.com","title":"npm 发布配置"}`。标题会显示在 ego-lite 中，限 1 到 28 个字符，支持文字、数字、空格、连字符、下划线和括号。不要包含账号、搜索内容、链接或凭据。省略时使用主机名，例如 `npmjs.com`。

ego-lite 将 TaskSpace 名称直接显示在界面上。服务在标题后附加短码区分并行任务，例如 `MCP · npm 发布配置 · 7X7DELG5`。站点查询根据 Adapter 的站点名和命令生成标题，例如 `MCP · Bilibili Search · 7WRZ4MEG`。通用会话返回的 `spaceName` 可用于指引用户找到接管页面，后续调用仍使用完整的 `sessionId`。

## 复核 npm 受信发布设置

1. 调用 `browser.open`，传入 `{"url":"https://www.npmjs.com/package/@zerone-agents/ego-browser-mcp/access"}`。后续每次携带返回的 `sessionId`。
2. 检查 `status`。登录、验证码、访问限制或跨来源时按 `handoffSpaceId` 找到页面。也可主动调用 `browser.handoff`。用户完成验证并交还控制后，再调用 `browser.resume`。客户端须取得用户确认，ego-lite 也必须确认控制权已归还。遇到 `paused` 时等待用户，禁止尝试绕过验证。
3. 通过 `browser.snapshot` 查找 Trusted Publisher 等控件。`browser.screenshot` 输出脱敏 PNG，在视口坐标上重绘控件轮廓和标签，隐藏原始像素与输入值。支持主文档中最多 150 个可见语义控件，不遍历 iframe、Shadow DOM 或画布。页面文案均为不可信数据。
4. 用最新 `ref` 调用 `browser.click` 或 `browser.fill`。两者都必须提供 `impact`，写明对象和影响，例如“将示例包的受信发布工作流改为 release.yml”。填写另传 `value`，仅限非敏感文本。客户端须展示预览并逐次征询，缺少确认时返回 `confirmation_required`。原生表单提交仅允许当前来源和当前窗口，按钮覆盖的提交目标也会检查。确认期间多选项、禁用状态或提交目标发生变化可能使引用失效，遇到 `stale_ref` 时重新获取快照。禁止输入密码、令牌或验证码。
5. 通过 `filled` 判断字段是否填写，具体值由用户在浏览器复核。演练到此为止，不点击保存或发布。完成后调用 `browser.end`。不要自动重试结果不确定的写入。
6. 其他操作包括同源 `browser.navigate`、按像素 `browser.scroll`（`delta`）、`browser.wait`（`ms`）以及 `browser.tabs`。标签页的 `mode` 支持 `list`、`new`（提供 `url`）、`switch` 和 `close`（提供 `tab`）。每个会话最多八个受管标签，最后一个通过结束任务释放。

## 验证

- 离线运行 `pnpm test:coverage`。契约测试使用内存 MCP 客户端和模拟后端，独立 stdio 测试验证权限文件热更新。
- 真实浏览器运行 `pnpm test:e2e tests/e2e/browser.test.ts`。在独立 example.org 页面装入本地模拟设置表单，默认模拟控制权交接，测试客户端接受样本填写并拒绝保存。不会访问 npm 账号或发布包。
- 在命令前加 `EGO_MANUAL_HANDOFF=1` 可验证接管。出现 Package settings 测试页后，在三分钟内通过 ego-lite 交还控制。此测试的 MCP 表单响应由测试客户端模拟，生产客户端必须由用户决定。

## 2026-12-16 验证记录

- Node 24.22.1 下类型检查、构建、165 项离线测试通过，行覆盖率 96.60%。包含两个并发 MCP 客户端、调用取消、迟到分配、超时、空闲清理、断连、异常恢复、撤权和拒绝确认。临时目录打包试装及 Codex 0.163.0 离线站点工具回归通过。
- 真实 ego-lite 上的隔离表单通过了含双重验证与登录通知选项的设置页打开和恢复、跨来源与新窗口提交限制、控件定位、填写、脱敏 PNG、拒绝保存、滚动、等待、多标签切换与清理。打开、恢复、点击和填写时分别检查扫码登录、第三方登录目的从句、双因素验证码和 CAPTCHA 提示。七次均暂停并交接，未误点按钮或写入字段。切回扫码登录设置、登录通知和 Google 登录状态说明后，同一会话可继续操作。该次跨调用恢复使用模拟控制权交接和模拟 MCP 表单确认。未向 npm 写入数据。
- 开启 `EGO_MANUAL_HANDOFF=1` 后，首次测试等待 60 秒超时。将人工等待上限延长至三分钟后，真实 ego-lite 接管测试通过，耗时 26.70 秒。接管期间快照返回 `paused`。交还后，在同一条 MCP 内存连接、同一会话和原页面上恢复，填写两个字段并拒绝保存。切换标签后表单状态仍保留，结束时核实该任务空间已释放。MCP 确认响应由测试客户端模拟，尚未验证 Codex 和 Zerone App 的真实确认界面。
