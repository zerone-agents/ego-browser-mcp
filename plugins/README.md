# 外部站点插件

每个站点一个目录，每条命令一个 ESM 文件。目录名和文件名决定 MCP 工具名，例如 [watcha/products.js](watcha/products.js) 注册为 `watcha.products`。完整示例见 [Watcha](watcha/README.md)。

## 启用

在本分支仓库根目录安装依赖并构建后运行：

```sh
EGO_ADAPTER_DIR="$PWD/plugins" pnpm doctor --verbose
EGO_ADAPTER_DIR="$PWD/plugins" node dist/main.js
```

在 MCP 客户端中将同一绝对路径设为服务进程的环境变量。路径指向包含各站点目录的父目录。默认不扫描用户目录，移除环境变量即可停用。增删或修改插件后重启服务。本功能需要包含此改动的构建，已发布的 0.4.0 不支持。

插件不打入 MCP 的 npm 包。可单独复制整个 `watcha/` 到自己的插件根目录，在副本中执行 `cp package.json.example package.json`，再运行 `npm install --ignore-scripts`，让 Node 从插件所在路径解析 SDK。仓库内开发可直接复用根目录依赖。

## 新增站点

例如创建 `example/title.js`，在站点的 package.json 中设置 `"type": "module"` 并声明 SDK 依赖，参照 [watcha/package.json.example](watcha/package.json.example)。

```js
import { defineAdapter } from '@jackwener/browsermcp/adapter-sdk'

export default defineAdapter({
  description: '读取示例页面标题',
  access: 'read',
  domain: 'example.org',
  async run({ tab }) {
    await tab.goto('https://example.org/')
    const title = await tab.evaluate(() => document.title)
    return [{ title, url: 'https://example.org/' }]
  },
})
```

- 使用 BrowserMCP 0.0.44 的 user Adapter 格式。参数通过 `args` 声明，由上游校验。无需改动核心源码或内置清单。
- 站点和命令名匹配 `^[a-z][a-z0-9_-]*$`。以下划线开头的辅助文件不注册。跳过符号链接、node_modules、browser 和内置站点目录。
- 仅暴露通过能力预检的只读命令。插件目录无效或模块导入失败可能阻止启动，可移除配置后重启排查。
- 只安装可信代码。模块导入时即可使用服务进程的系统权限，只读声明和能力预检不提供沙箱隔离。避免记录凭据或向页面注入用户输入。
