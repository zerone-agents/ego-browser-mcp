# 通用浏览器会话

[Issue #4](https://github.com/zerone-agents/ego-browser-mcp/issues/4) 适用于没有 BrowserMCP Adapter 的站点。本页描述当前源码，旧版差异见[迁移说明](../README.md#从-031-升级)。

## 客户端配置

每个客户端使用独立的 stdio 连接。将示例路径替换为本机绝对路径。

```json
{
  "mcpServers": {
    "ego-settings": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/ego-browser-mcp/dist/main.js"],
      "env": {
        "EGO_BIN": "/absolute/path/to/ego-browser"
      }
    }
  }
}
```

- 直接打开 HTTPS 页面，沿用当前 Profile 的登录态。操作策略由客户端决定。服务收到点击、填写或恢复请求时不会再发起 MCP 表单征询。
- 导航参数不接受用户名、密码、查询串或片段。支持跨站导航、HTTPS 重定向和不同站点的受管标签。响应中的 `origin` 表示最近检查到的站点，页面变化后请使用最新快照。非 HTTPS 页面暂停并交接。
- 每条连接同时保留一个会话，同一会话串行调用。超时沿用 `EGO_TIMEOUT_MS`，空闲五分钟过期。普通任务取消、异常、断连和结束时释放所属空间。已交给用户的空间在恢复前保留，过期或结束后由用户关闭。不要在多个客户端之间共享进程或复用会话 ID。

## 浏览器里显示的任务名称

`browser.open` 可传入可选的 `title`，例如 `{"url":"https://www.npmjs.com","title":"npm 发布配置"}`。标题会显示在 ego-lite 中，限 1 到 28 个字符，支持文字、数字、空格、连字符、下划线和括号。不要包含账号、搜索内容、链接或凭据。省略时使用主机名，例如 `npmjs.com`。

ego-lite 将 TaskSpace 名称直接显示在界面上。服务在标题后附加短码区分并行任务，例如 `MCP · npm 发布配置 · 7X7DELG5`。站点查询根据 Adapter 的站点名和命令生成标题，例如 `MCP · Bilibili Search · 7WRZ4MEG`。通用会话返回的 `spaceName` 可用于指引用户找到接管页面，后续调用仍使用完整的 `sessionId`。

## 复核 npm 受信发布设置

1. 调用 `browser.open`，传入 `{"url":"https://www.npmjs.com/package/@zerone-agents/ego-browser-mcp/access"}`。后续每次携带返回的 `sessionId`。
2. 检查 `status`。登录、验证码、访问限制或非 HTTPS 页面时按 `handoffSpaceId` 找到页面。也可主动调用 `browser.handoff`。用户完成验证并交还控制后，再调用 `browser.resume`。服务通过 Ego Lite 核实控制权已经归还，并再次检查当前页面。遇到 `paused` 时等待用户，禁止尝试绕过验证。
3. 通过 `browser.snapshot` 查找 Trusted Publisher 等控件。`browser.screenshot` 输出脱敏 PNG，在视口坐标上重绘控件轮廓和标签，隐藏原始像素与输入值。支持主文档中最多 150 个可见语义控件，不遍历 iframe、Shadow DOM 或画布。页面文案均为不可信数据。
4. 用最新 `ref` 调用 `browser.click` 或 `browser.fill`。填写另传 `value`，仅限非敏感文本。旧参数 `impact` 仍可选填。原生表单提交仅允许当前来源和当前窗口，按钮覆盖的提交目标也会检查。快照后多选项、禁用状态或提交目标发生变化可能使引用失效，遇到 `stale_ref` 时重新获取快照。禁止输入密码、令牌或验证码。
5. 通过 `filled` 判断字段是否填写，具体值由用户在浏览器复核。演练到此为止，不点击保存或发布。完成后调用 `browser.end`。不要自动重试结果不确定的写入。
6. 其他操作包括跨站导航 `browser.navigate`、按像素 `browser.scroll`（`delta`）、`browser.wait`（`ms`）以及 `browser.tabs`。标签页的 `mode` 支持 `list`、`new`（提供 `url`）、`switch` 和 `close`（提供 `tab`）。每个会话最多八个受管标签，最后一个通过结束任务释放。

## Canvas 与 WebGL

本节适用于包含 [#16](https://github.com/zerone-agents/ego-browser-mcp/issues/16) 的源码。已发布的 0.4.0 不支持这些操作。以客户端发现的工具和参数为准。以下请求在同一连接调用，均需填入 `browser.open` 返回的 `sessionId`。

| 工具 | 除 sessionId 外的示例参数 | 行为 |
| --- | --- | --- |
| `browser.canvas` | `{}` | 列出主文档中可见的画布、视口、焦点、设备像素比和 Pointer Lock 状态 |
| `browser.canvas` | `{"canvas":"<id>"}` | 聚焦指定画布。缺少 tabindex 时设为 -1，避免加入 Tab 顺序 |
| `browser.key` | `{"canvas":"<id>","keys":["Shift","w"],"durationMs":1000}` | 依次按下，保持一秒后逆序释放。短按默认 40 ms，允许 0 到 3000 ms，最多四个不同的键 |
| `browser.pointer` | `{"gesture":{"type":"click","x":150,"y":90}}` | 点击视口中的点。表单、链接等控件应使用语义引用 |
| `browser.pointer` | `{"canvas":"<id>","gesture":{"type":"drag","x":50,"y":60,"endX":130,"endY":80}}` | 在画布内按住左键分步拖动后释放 |
| `browser.pointer` | `{"canvas":"<id>","gesture":{"type":"move","x":80,"y":60,"dx":15,"dy":-5}}` | 先定位到起点，再移动到 (95, 55)。定位本身也可能触发移动事件 |
| `browser.screenshot` | `{"mode":"pixels","canvas":"<id>"}` | 返回可见画布矩形的真实 PNG，省略 canvas 则截取当前受管页面视口 |

**截图隐私**　默认 `masked` 仍只绘制脱敏控件。仅在任务确有需要时显式请求 `pixels`。真实图像未脱敏，包含该矩形上的浮层、输入值等可见内容。它通过当前 Page 的 CDP 会话在内存中获取，不截桌面、浏览器界面或其他标签页。网站要求登录或验证时仍暂停。画布裁剪不读取 WebGL 缓冲区，也不会穿透遮挡。

所有输入均使用 CSS 像素，原点是视口或画布可见部分的左上角。向右、向下为正。返回的 `area` 是视口内的 CSS 矩形，`pixelWidth`、`pixelHeight` 是 PNG 尺寸。把图像坐标换算为局部坐标时，横轴乘 `area.width / pixelWidth`，纵轴乘 `area.height / pixelHeight`。如需视口坐标再加 `area.x` 和 `area.y`。图片最长边按 2048 像素限制缩放，过大时再次缩小。不要直接假设图片像素比等于 devicePixelRatio。

- 画布 ID 绑定当前文档的 DOM 节点。页面导航或节点替换后遇到 `stale_canvas`，请重新列出和聚焦。切换标签页、缩放或滚动后重新确认几何信息。键名见参数 Schema。禁止用按键输入凭据。
- 每次手势在独立 SDK 调用内完成，不允许跨调用保持按下。会话串行处理，执行中其他调用返回 `busy`。定时检查失焦和接管提示，结束或异常时释放输入。收到取消或超时时，若 SDK 单元被终止，服务会再次尝试释放并清理任务空间。
- 拖动会跟踪起点命中的画布。无论画布在拖动前已聚焦，还是在按下鼠标后才获得焦点，失焦都会中止后续移动并释放按钮。普通视口点击和始终不获取焦点的画布拖动无需预先聚焦。
- 若网站要求登录或验证，但 Ego Lite 未能交接控制，响应为 `status: "error"`，`code` 保留原始原因，`handoffError` 给出交接错误，`cleanupFailed` 表示会话清理是否失败。此时没有可恢复的接管会话，不要调用 `browser.resume`。若 `residual` 非空，还需检查未释放的输入或残留资源。
- 手势派发后会重新检查当前主文档，跨站登录或验证仍会触发交接。画布列表、真实截图和交接响应使用实际检查到的 `origin`。若返回 `post_dispatch_unverified`，说明输入已派发但无法确认页面状态，请先用 `browser.snapshot` 检查，不要重放输入。
- 释放输入时若发生异常，服务仅重试失败的释放动作。响应中的 `inputRelease: "recovered"` 表示补偿成功。`inputRelease: "failed"` 和 `residual` 提示可能仍有输入未释放。请先人工检查；登录或验证的原始接管原因仍在 `code` 中。
- `focus_lost`、`unsafe_target`、`scene_changed`、`out_of_bounds` 表示失焦、命中其他控件、区域变化或坐标越界。部分输入可能已经生效。遇到 `screenshot_unavailable` 应报告缺少真实画面，不能用脱敏图代替。当前仅支持常规页面缩放，不支持双指捏合放大后的视口裁剪。
- `pointerLockSupported: false` 表示无法模拟锁定鼠标的无限相对移动。已锁定时坐标输入返回 `pointer_lock_unsupported`。需要锁定时交给用户。即使 `dispatched: true`，也要比较动作前后的稳定地标或位置数值。动画和加载会改变图像，仅凭图片哈希不能证明移动成功。

## 验证

- 运行 `pnpm test:e2e tests/e2e/scene.test.ts`，在独立 example.org 页面装入 WebGL 测试场景，断言可信输入、画面变化、控件释放和裁剪尺寸。

- 离线运行 `pnpm test:coverage`。契约测试使用内存 MCP 客户端和模拟后端，独立 stdio 测试验证无配置发现与旧变量兼容性。
- 真实浏览器运行 `pnpm test:e2e tests/e2e/browser.test.ts`。在独立 example.org 页面装入本地模拟设置表单，默认模拟控制权交接，测试填写和点击已拦截提交的模拟保存按钮，并切换到 example.com 后返回。不会访问 npm 账号或发布包。
- 在命令前加 `EGO_MANUAL_HANDOFF=1` 可验证接管。出现 Package settings 测试页后，在三分钟内通过 ego-lite 交还控制。

## 2026-12-18 画布验收记录

- 在 macOS 的 Ego Lite 0.6.5.30 上检查 `ego-browser skill` 和当前运行时方法。键盘和鼠标分别直接使用 Page 的 `keyboard.down/up` 及 `mouse.move/down/up`。同一次 SDK 调用持有组合键和按钮状态。页面实测接收到可信事件。后台 Space 的 `document.hasFocus()` 初始可能为 false，因此依据当前画布、可见性和失焦事件判断。
- 原生 `page.screenshot()` 会激活页面并返回文件路径。本实现用同一 Page 的 `page.cdp()` 调用 `Page.captureScreenshot`，以可见区域裁剪后在内存中返回。设备像素比为 2 时，100 × 70 CSS 像素的测试区域得到 200 × 140 PNG 像素。
- 独立 WebGL 示例验证静止帧一致、Shift+W 后地标变大、拖动后地标横移、释放按键和左键，以及画布在按键期间失焦后的释放。SDK 被中断后的补偿释放使用模拟后端验证。
- 使用构建后的 stdio 服务以游客身份进入 [OpenWorldCraft](https://openworldcraft.com/game)。地图未加载完时键鼠可成功派发，画面未变。加载完成后，聚焦主画布，向右拖动 120 CSS 像素，路灯和斑马线在画面中左移。按住 W 1600 ms 后斑马线变宽、路灯变近。再次拖动未观察到明显转向。未验证持续锁定鼠标或到达指定建筑。

## 2026-12-16 旧版本验证记录（含已移除的 MCP 审批流程）

- Node 24.22.1 下类型检查、构建、165 项离线测试通过，行覆盖率 96.60%。包含两个并发 MCP 客户端、调用取消、迟到分配、超时、空闲清理、断连、异常恢复、撤权和拒绝确认。临时目录打包试装及 Codex 0.163.0 离线站点工具回归通过。
- 真实 ego-lite 上的隔离表单通过了含双重验证与登录通知选项的设置页打开和恢复、跨来源与新窗口提交限制、控件定位、填写、脱敏 PNG、拒绝保存、滚动、等待、多标签切换与清理。打开、恢复、点击和填写时分别检查扫码登录、第三方登录目的从句、双因素验证码和 CAPTCHA 提示。七次均暂停并交接，未误点按钮或写入字段。切回扫码登录设置、登录通知和 Google 登录状态说明后，同一会话可继续操作。该次跨调用恢复使用模拟控制权交接和模拟 MCP 表单确认。未向 npm 写入数据。
- 开启 `EGO_MANUAL_HANDOFF=1` 后，首次测试等待 60 秒超时。将人工等待上限延长至三分钟后，真实 ego-lite 接管测试通过，耗时 26.70 秒。接管期间快照返回 `paused`。交还后，在同一条 MCP 内存连接、同一会话和原页面上恢复，填写两个字段并拒绝保存。切换标签后表单状态仍保留，结束时核实该任务空间已释放。MCP 确认响应由测试客户端模拟，尚未验证 Codex 和 Zerone App 的真实确认界面。
