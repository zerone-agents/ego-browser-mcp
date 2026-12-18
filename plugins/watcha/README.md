# Watcha 观猹

按[插件说明](../README.md)配置插件根目录并重启 MCP。以下命令只读，不会执行签到或互动。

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
