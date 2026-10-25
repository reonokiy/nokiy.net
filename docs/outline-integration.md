# Outline 与仓库统一 Blog

实现状态：服务端 API Key、双来源 Blog、动态文章接口和缓存失效链路已加入代码。
上线还需独立 D1 和生产 API Key；Webhook 可选，未配置时使用 24 小时缓存更新。

## 发布范围

- Outline 实例：`https://docs.nokiy.net`。
- 文档集：[Blog](https://docs.nokiy.net/collection/blog-8L8kxris6V/recent)。
- 所有层级的已发布文档都作为公开网站内容；草稿、归档、删除及移出文档集的内容不展示。
- 仓库来源沿用 `content/posts/`、Nuxt Content 和现有文章路径，随部署更新。
- `/posts` 把两种来源合并到同一个 Blog 列表，按发布日期排序、按年份分组，沿用语言筛选。
- Outline 子文档也作为文章展示，稳定地址为 `/posts/<UUID>`；仓库文章保留已有地址。
- 旧 `/posts/outline/<UUID>` 和 `/docs/<UUID>` 地址永久跳转至 `/posts/<UUID>`，保留查询参数。
- RSS、Atom、JSON feed 和 sitemap 都在运行时合并两种来源；旧 `/docs` 入口重定向到 Blog。

## 运行时链路

Outline 正文通过 API 在运行时读取，再以受限 Markdown 渲染；不抓取 Outline 的 HTML，不需要重建网站。
每份内容缓存 24 小时，Blog 列表和正文页在浏览器可见时每 30 秒重新请求。
Webhook 只变更持久化缓存版本，下一次读取直接重新获取最新 API 状态；不从事件载荷发布正文。
因此无需引入同步队列，事件重复或乱序也不会把旧正文覆盖回来。

缓存 TTL 从 API 拉取完成计算，受请求耗时影响；这些时间是配置策略，并非端到端 SLA。
Webhook 到达后，下一次请求会重新核对发布状态；24 小时 TTL 作为漏收事件时的兜底。Webhook 漏收时，撤下内容可能在缓存窗口内继续可见。
API 故障时正文返回错误，不无限期提供旧正文；Blog 仍允许浏览仓库文章并提示部分文章不可用。
仓库文章的 RSS 正文在构建时打包为 Nitro server asset；运行时与 Outline API 返回的正文合并生成 feed。

## API Key

使用专用账号创建 API Key。账号只对目标 Blog 文档集拥有只读权限，其他文档集应设为私有，且不向该账号或它所在的组开放。
如果创建 Key 时支持限制 scopes，只启用 `documents.info documents.list collections.info collections.documents attachments.redirect`。
服务端仍校验文档所属 Collection 和发布状态。

Key 仅配置在服务端 `NUXT_OUTLINE_API_KEY` 中，通过 Bearer 头访问 Outline。
不需要 OAuth 应用、回调地址、管理令牌、加密密钥或 Refresh Token。
Key 过期或撤销后更新环境变量并重启或重新部署；错误响应不包含 Key 或上游错误正文。
缓存命名空间包含 Key 的 SHA-256 摘要，因此更换账号或 Key 后不会复用旧凭据的缓存。

## 本地测试

1. 参照根目录 `.env.example` 配置 `.env`。实际 Key 只保存在被 Git 忽略的文件中。
2. 设置 `NUXT_OUTLINE_BASE_URL`、`NUXT_OUTLINE_COLLECTION` 和 `NUXT_OUTLINE_API_KEY`。
3. 运行 `pnpm dev`，打开 `http://localhost:3333/posts`。
4. 检查 `/api/documents` 的 `outline` 为 `connected`，再打开一篇 Outline 文章及其 Markdown 链接。

本地内容缓存保存到 `.data/outline/`；API Key 从环境变量读取，不写入缓存。
本地没有公网 Webhook 时，依然可以通过 24 小时缓存验证更新。

## Cloudflare 上线

先在本机完成 Wrangler 登录并创建独立 D1，以下命令不会发布网站：

```sh
pnpm wrangler login
pnpm exec wrangler d1 create nokiy-net-outline
```

Wrangler 已包含在项目开发依赖中；首次使用先运行 `pnpm install`。
使用 mise 时可以运行 `mise exec -- pnpm wrangler login`。

当前生产数据库 ID 已声明在 `config/deployment.ts`。部署到其他环境时，
把新建数据库返回的 ID 填入被 Git 忽略的 `.env` 的 `NUXT_OUTLINE_D1_ID`，
并在 Cloudflare Workers Builds 的构建环境中配置同名覆盖变量。
资源 ID 不是凭据；API Key 和 Webhook Secret 不要写入仓库或 Wrangler 的 `vars`。
运行部署检查，再生成生产构建：

```sh
pnpm run deploy:check
pnpm build
```

`deploy:check` 会读取本地 `.env`，拒绝缺少数据库 ID、使用 CI 占位 ID 或复用内容数据库的部署。
必须取消 `NUXT_CONTENT_LOCAL_PREVIEW=1` 才能生成并发布生产配置。
构建产物的 Wrangler 配置会包含公开的 Outline 实例地址和 Blog 文档集 ID。

Nitro 生成 `OUTLINE_DB` 绑定；部署时运行 `pnpm run outline:db`，创建 `outline_state` 表并清理过期记录。
`pnpm run deploy` 已包含该步骤；Cloudflare Workers Builds 的部署命令使用
`pnpm run outline:db && pnpm exec wrangler deploy --config .output/server/wrangler.json`。
该数据库仅保存缓存版本和内容缓存，绝不能复用 Nuxt Content 管理的 `DB`。
请求只读取未过期记录，不执行建表或清理；需要单独维护时也可运行 `pnpm run outline:db`。
未配置持久化绑定时，生产集成返回 503，避免误用进程内临时存储。

同一次请求只读取一次缓存版本，文档集、已发布列表、正文和渲染缓存批量查询，重复调用共享结果。
全部命中时，正文请求对 Outline D1 仅执行两次只读查询。
原始文档和发布状态缓存为 24 小时；HTML、目录和附件引用最多保存 24 小时，
但每次使用前先校验当前发布状态，再比对正文、更新时间和已发布文档链接映射。
内容或链接变化时重建渲染缓存，Webhook 失效也适用于渲染结果；修改渲染器或主题时递增 `article.ts` 的 `renderVersion`。

准备发布时，通过交互提示为现有 `nokiy-net` Worker 设置生产 API Key，再部署：

```sh
pnpm exec wrangler secret put NUXT_OUTLINE_API_KEY --config .output/server/wrangler.json
pnpm run deploy
```

`secret put` 会修改远端 Worker 的配置，`deploy` 会正式发布网站；仅准备部署时不要执行。
生产 Key 需要通过 Outline 账号的权限限制为仅可读取目标文档库。
API Key 和 Webhook Secret 属于私密配置，不能放到 `runtimeConfig.public`。
生产 API Key 通过 Worker Secret 单独配置，本地 `.env` 不会自动发布。
构建测试不需要连接真实 Outline；部署后再做真实 API 读取、正文、附件和更新检查。

可选：在 Outline 设置中手动创建 Webhook：

- URL：`https://nokiy.net/api/integrations/outline/webhook`。
- 订阅文档和文档集事件，包含发布、更新、取消发布、移动、归档、删除、恢复及权限变更。
- 把签名密钥保存到 `NUXT_OUTLINE_WEBHOOK_SECRET`。

生产端使用 `wrangler secret put NUXT_OUTLINE_WEBHOOK_SECRET --config .output/server/wrangler.json` 设置相同密钥。

接收端校验原始请求体、HMAC-SHA256 和毫秒签名时间戳（允许 5 分钟偏差），完成缓存失效后返回成功。
只改变一个缓存版本记录，不执行大批量内容拉取，保持响应在 Outline 的 5 秒时限内。
本地没有公网 Webhook 时，依然可用 24 小时缓存验证更新。

## 发布前本地 Workers 验证

无 Cloudflare 登录也可以构建并使用两份独立的本地 D1：

```sh
NUXT_CONTENT_LOCAL_PREVIEW=1 pnpm build
pnpm preview --env-file "$PWD/.env"
```

这里显式使用绝对路径，避免 Wrangler 相对 `.output/server/` 查找环境文件。
`pnpm preview` 会先初始化本地 Outline D1 表并清理过期记录；直接运行 `wrangler dev` 前需执行 `pnpm run outline:db:local`。
Wrangler 本地开发读取 `.env` 中的 API Key；它不会写进构建产物。
检查 `/api/documents` 的 `outline` 为 `connected`、真实文章正文、三种 feed 和 sitemap。
本地 D1 使用独立的模拟数据库 ID，不能用于生产；验证后按前述步骤重新生成生产构建。
生产部署后还需在真实域名复查这些接口及浏览器 hydration。

## 渲染与接口

| 路径                                             | 用途                                      |
| ------------------------------------------------ | ----------------------------------------- |
| `GET /api/documents`                             | 合并文档目录，仅返回公开字段              |
| `GET /api/documents/:id`                         | 读取已发布的 Outline 文档并渲染           |
| `GET /api/documents/:id/raw`                     | 直接返回来源 Markdown，包含标题           |
| `GET /api/documents/:id/attachments/:attachment` | 校验正文引用后跳转到 Outline 签名附件地址 |
| `POST /api/integrations/outline/webhook`         | 签名保护的缓存失效入口                    |

Outline 和仓库文章共用标题、日期、正文宽度、入场样式及底部导航组件，不展示来源专属的工具栏。
运行时 Markdown 禁用原始 HTML，不执行 Vue/MDC 组件；支持普通 Markdown、表格和 KaTeX 数学公式。
代码块采用与仓库文章一致的 Shiki Vitesse 明暗主题，Mermaid 复用现有 Pele 渲染器和样式。
只将当前文档集内的链接重写为本站链接；附件必须出现在当前公开文档的 Markdown 链接或图片中。
鉴权头只发送给已配置的 Outline origin，不跟随携带凭据的重定向。
Outline 专有嵌入和提示块暂按导出的 Markdown 文本显示。
仓库文章继续使用原来的 Nuxt Content 渲染，原有 Vue 组件和构建期图表保持可用。

## 验收

- 请求只向配置的 Outline origin 发送 API Key，不跟随携带凭据的重定向。
- Key 缺失、过期或撤销时安全失败；401 不触发 OAuth 刷新，错误信息不泄露 Key 或上游错误正文。
- 文档集外文档、草稿、归档及已删除内容不能读取；撤下事件失效目录、正文和附件入口。
- Outline 改正文或标题后无需部署，缓存过期或 Webhook 后可以看到变化；UUID 地址保持稳定。
- 仓库文章与 Outline 文章在同一个 Blog 列表中按日期展示，原有仓库链接和文章样式正常。
- 内部链接、附件、Markdown 原文、动态 sitemap 及合并 RSS/Atom/JSON feed 可用。
- 回归检查仓库文章、图片、原有 Markdown 内容协商及浏览器 hydration。

## 官方依据

- [Outline API 与 scopes](https://www.getoutline.com/developers)
- [Outline Webhook 接收与签名](https://docs.getoutline.com/s/guide/doc/webhooks-gB7HYhS6yq)
- [签名时间戳的源码实现](https://github.com/outline/outline/blob/main/server/models/WebhookSubscription.ts)
