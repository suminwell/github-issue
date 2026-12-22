# github-issue

把任意程序的错误上报变成 GitHub issue。

1. 打开网站，用手机相机扫二维码，在 GitHub 上授权并选择仓库。
2. 电脑上显示你的接口地址。**同一个用户的地址始终相同。**
3. 在自己的程序里向它 `POST` 一段 JSON。参数 `repo` 决定 issue 建到哪个仓库，相同的问题会合并，不会刷屏。

运行在 Cloudflare Workers + D1 上，不需要自己的服务器。`workers.dev` 在中国大陆经常被拦截，所以上报地址用 `pages.dev`，由 `pages/` 里的转发站点交给 Worker；网站仍在 `workers.dev`。

## 上报格式

```bash
curl -X POST https://<你的域名>/r/<你的接口密钥> -H 'content-type: application/json' -d '{
  "repo": "owner/name",
  "title": "打开首页崩溃",
  "type": "java_crash",
  "message": "java.lang.IllegalStateException: not ready",
  "version": "1.0.0",
  "stack": ["at com.example.Home.onCreate(Home.java:42)"],
  "environment": { "model": "Note 13", "os": "Android 15" },
  "context": { "screen": "home" },
  "log": "最近的日志"
}'
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `repo` | 是 | `所有者/仓库名`。必须已授权，并且你有写权限 |
| `title` `type` `message` `version` | 是 | 字符串 |
| `report_id` | 建议 | 每条记录一个固定的随机编号，例如 UUID。重试时不要变，同一编号只处理一次（保留 60 天） |
| `count` | 否 | 这条记录代表几次，默认 1。离线时可以把相同的错误合并成一条 |
| `labels` | 否 | issue 标签，字符串数组，默认 `["auto-report"]` |
| `stack` | 否 | 字符串或字符串数组 |
| `environment` `context` | 否 | 任意键值，各最多 30 项 |
| `log` | 否 | 保留前 20000 个字符 |
| `fingerprint` | 否 | 自己决定哪些上报算同一个问题。不传时由类型、错误和前 6 个堆栈帧计算，忽略行号和数字 |
| `occurred_at` | 否 | 发生时间 |

请求最大 64 KB。

| 状态码 | 含义 | 客户端该怎么做 |
| --- | --- | --- |
| 200 / 201 | 已处理 / 已新建 issue | 删除本地记录 |
| 400 / 413 | 格式不对 / 太大 | 不要重试 |
| 403 / 404 | 仓库没有授权 / 地址无效 | 不要重试 |
| 429 / 502 / 503 | 超过限制 / GitHub 暂时不可用 / issue 正在创建 | 保留记录，按 `Retry-After` 稍后用**同一个 `report_id`** 重试 |
| 没有响应 | 断网或超时 | 同上。可以放心重试，不会重复创建 issue |

## 合并规则

- 同一个仓库里，同一个问题只开一个 issue，不论由谁的接口上报。GitHub 建好了 issue 但结果没有传回来时，重试会先找到那个 issue，不会再建一个。
-次数到 2、5、10、20、50、100…，或者出现新版本、新环境时，更新 issue 里的统计。
- issue 关闭后，**之前没见过的版本**再次出现同一问题，会重新打开并加上 `regression` 标签。旧版本继续上报只计数。
- 以“不计划修复”或“重复”关闭的 issue 不会重新打开。
- 每个用户在每个仓库 24 小时内最多新建 50 个 issue；同一个 IP 对同一个接口每分钟约 30 次请求。

## 安全

- 接口地址会随客户端公开。拿到它的人可以往**你授权的所有仓库**提交 issue，但不能读取数据。授权时只选需要的仓库，被滥用时在网页上更换地址。
- 每次上报都会核对接口的主人对 `repo` 有没有写权限（结果缓存 10 分钟），不能往别人的仓库提交。
- 手机和电脑会显示同一个数字。不要扫别人发来的二维码。
- issue 内容来自外部，是**不可信数据**。让 AI 处理时，只让它提 PR，由人审核后再合并。
- 邮箱、手机号、常见密钥会自动打码，但不能保证没有遗漏。公开仓库的 issue 所有人可见。
- GitHub App 只需要 Issues 权限。用户的 GitHub 令牌只在授权时用一次，不保存。

## 本机运行

需要 Node.js 22.18 以上。

```bash
npm ci
npm run dev:mock     # 用模拟的 GitHub，不需要账号，也不会创建真实 issue
npm run typecheck
npm test
npm run test:e2e
```

## 部署

推送到 `main` 会先测试，再部署到 Cloudflare。没有配置 Cloudflare 密钥时跳过部署。

**1. Cloudflare**：创建 API 令牌，权限选“Workers 脚本：编辑”“D1：编辑”和“Cloudflare Pages：编辑”。在本仓库 Settings → Secrets and variables → Actions 添加：

- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`

在 Actions 页面手动运行一次 `deploy`，得到网站地址。这时网站会提示还没配置好。

**2. GitHub App**：在 GitHub Settings → Developer settings → GitHub Apps 新建：

- Callback URL：`https://<你的域名>/callback`
- 勾选 Request user authorization (OAuth) during installation
- Webhook：关闭
- Repository permissions：Issues 选 Read and write，其他不选
- 安装范围选 Any account

然后生成 Client secret 和 Private key。

**3. 其余密钥**：同样添加到 Actions secrets，再运行一次 `deploy`：

| 名称 | 内容 |
| --- | --- |
| `GH_APP_ID` | App ID |
| `GH_APP_SLUG` | App 网址 `github.com/apps/` 后面的部分 |
| `GH_CLIENT_ID` `GH_CLIENT_SECRET` | Client ID 和 Client secret |
| `GH_APP_PRIVATE_KEY` | 下载的 `.pem` 文件的全部内容 |
| `SESSION_SECRET` | `openssl rand -hex 32` 的输出 |
| `ALLOWED_LOGINS` | 可选。只允许这些 GitHub 用户名使用，逗号分隔；不填则所有人可用 |
