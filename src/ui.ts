import type { Project } from "./env.ts";
import type { Repo } from "./github.ts";

class Html { readonly value: string; constructor(value: string) { this.value = value; } }
const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Everything interpolated is escaped unless it is itself html`...`.
export function html(parts: TemplateStringsArray, ...values: unknown[]): Html {
  const show = (v: unknown): string =>
    v instanceof Html ? v.value : Array.isArray(v) ? v.map(show).join("") : v === null || v === undefined || v === false ? "" : escape(String(v));
  return new Html(parts.reduce((out, part, i) => out + show(values[i - 1]) + part));
}

const CSS = `
:root{color-scheme:light dark;--bg:#f6f7f9;--card:#fff;--fg:#1c2128;--mute:#667080;--line:#dde1e7;--accent:#0a66d0;--bad:#c02a37;--code:#f0f2f5}
@media(prefers-color-scheme:dark){:root{--bg:#111418;--card:#1a1e24;--fg:#e4e7eb;--mute:#96a0ae;--line:#2e343d;--accent:#5aa5ff;--bad:#ff7b86;--code:#12161b}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.65 system-ui,"PingFang SC","Microsoft YaHei",sans-serif}
main{max-width:820px;margin:0 auto;padding:28px 18px 60px}header{display:flex;justify-content:space-between;align-items:center;margin-bottom:22px}
header a{color:inherit;text-decoration:none;font-weight:650}h1{font-size:23px;margin:0 0 14px}h2{font-size:16px;margin:0 0 10px}a{color:var(--accent)}
section{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:18px 20px;margin-bottom:16px}.mute{color:var(--mute);font-size:13.5px}
label{display:block;margin:12px 0 4px;font-weight:550}input,select{width:100%;padding:9px 11px;font:inherit;color:inherit;background:var(--bg);border:1px solid var(--line);border-radius:7px}
button,.button{display:inline-block;margin-top:14px;padding:8px 15px;font:inherit;font-weight:550;color:#fff;background:#0a66d0;border:0;border-radius:7px;cursor:pointer;text-decoration:none}
button.plain{background:none;color:var(--accent);padding:0;margin:0;font-weight:400}button.second{background:none;color:var(--fg);border:1px solid var(--line)}button.bad{background:none;color:var(--bad);border:1px solid var(--bad)}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}pre{overflow-x:auto;background:var(--code);border:1px solid var(--line);border-radius:7px;padding:12px;margin:8px 0;font:13px/1.55 ui-monospace,Menlo,monospace}
code{font-family:ui-monospace,Menlo,monospace;font-size:.92em;overflow-wrap:anywhere}table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:8px 6px;border-top:1px solid var(--line);vertical-align:top}th{border:0;color:var(--mute);font-weight:500}
.row{display:flex;gap:10px;flex-wrap:wrap}.row form{margin:0}.scroll{overflow-x:auto}.notice{border-color:var(--accent)}`;

export function page(title: string, body: Html, options: { login?: string; status?: number; headers?: HeadersInit } = {}): Response {
  const doc = html`<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · github-issue</title><style>${new Html(CSS)}</style></head><body><main><header><a href="/">github-issue</a>${options.login ? html`<form method="post" action="/logout"><span class="mute">${options.login}</span> <button class="plain">退出</button></form>` : ""}</header>${body}</main></body></html>`;
  const headers = new Headers(options.headers);
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("cache-control", "no-store");
  headers.set("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  headers.set("referrer-policy", "same-origin");
  headers.set("x-content-type-options", "nosniff");
  return new Response(doc.value, { status: options.status ?? 200, headers });
}

export const message = (title: string, text: string, status = 200, login?: string) =>
  page(title, html`<section><h1>${title}</h1><p>${text}</p><a href="/">返回首页</a></section>`, { status, login });

export const loginPage = () => page("登录", html`<section><h1>把错误上报变成 GitHub issue</h1>
<p>登录后选择一个仓库，得到专用的上报地址。相同的问题会合并到同一个 issue。</p><a class="button" href="/login">用 GitHub 登录</a></section>`);

export const setupPage = (missing: string[]) => page("还没配置好", html`<section><h1>还没配置好</h1><p>缺少这些配置，设置方法见仓库的 README：</p>
<ul>${missing.map((m) => html`<li><code>${m}</code></li>`)}</ul></section>`, { status: 503 });

export function homePage(login: string, projects: (Project & { groups: number; reports: number })[], repos: Repo[], installUrl: string): Response {
  return page("项目", html`<h1>项目</h1>
<section>${projects.length ? html`<div class="scroll"><table><tr><th>名称</th><th>仓库</th><th>问题</th><th>上报</th><th>状态</th></tr>${projects.map((p) => html`<tr><td><a href="/projects/${p.id}">${p.name}</a></td><td>${p.repo}</td><td>${p.groups}</td><td>${p.reports}</td><td>${p.enabled ? "接收中" : "已停用"}</td></tr>`)}</table></div>` : html`<p class="mute">还没有项目，先在下面添加一个。</p>`}</section>
<section><h2>添加项目</h2>${repos.length ? html`<form method="post" action="/projects">
<label for="repo">仓库</label><select id="repo" name="repo" required>${repos.map((r) => html`<option value="${r.full_name}">${r.full_name}${r.private ? "" : "（公开）"}</option>`)}</select>
<label for="name">名称</label><input id="name" name="name" maxlength="60" placeholder="默认用仓库名">
<p class="mute">公开仓库的 issue 所有人都能看到。邮箱、手机号和密钥会自动打码，但不能保证没有遗漏。</p><button>生成上报地址</button></form>` : html`<p>没有可选的仓库。先把 GitHub App 安装到仓库上，再回到这里刷新。</p>`}
<p><a href="${installUrl}">安装到更多仓库</a></p></section>`, { login });
}

export interface GroupRow { fingerprint: string; issue_number: number | null; title: string; count: number; last_seen: number }

export function projectPage(login: string, p: Project, groups: GroupRow[], endpoint: string, webUrl: string, notice?: string): Response {
  const sample = JSON.stringify({
    title: "打开首页崩溃", type: "java_crash", message: "java.lang.IllegalStateException: not ready", version: "1.0.0",
    stack: ["at com.example.Home.onCreate(Home.java:42)"], environment: { brand: "Redmi", model: "Note 13", os: "Android 15", abi: "arm64-v8a" },
    context: { screen: "home" }, log: "最近的日志",
  }, null, 2);
  return page(p.name, html`<h1>${p.name}</h1>${notice ? html`<section class="notice">${notice}</section>` : ""}
<section><h2>上报地址</h2><pre>POST ${endpoint}</pre><p class="mute">仓库：<a href="${webUrl}/${p.repo}/issues">${p.repo}</a>。这个地址会随客户端公开，只能提交上报，不能读取数据。被滥用时可以更换。</p>
<div class="row"><form method="post" action="/projects/${p.id}/test"><button>发送测试上报</button></form><form method="post" action="/projects/${p.id}/rotate"><button class="second">更换地址（旧地址立即失效）</button></form></div></section>
<section><h2>模板格式</h2><pre>${sample}</pre><p class="mute"><code>title</code>、<code>type</code>、<code>message</code>、<code>version</code> 必填，其余可选。另可传 <code>fingerprint</code> 自己决定哪些上报算同一个问题，以及 <code>occurred_at</code>。整个请求最大 64 KB。</p></section>
<section><h2>最近的问题</h2>${groups.length ? html`<div class="scroll"><table><tr><th>标题</th><th>次数</th><th>最近一次</th><th>issue</th></tr>${groups.map((g) => html`<tr><td>${g.title}</td><td>${g.count}</td><td>${new Date(g.last_seen).toISOString().slice(0, 16).replace("T", " ")} UTC</td><td>${g.issue_number ? html`<a href="${webUrl}/${p.repo}/issues/${g.issue_number}">#${g.issue_number}</a>` : "创建中"}</td></tr>`)}</table></div>` : html`<p class="mute">还没有收到上报。</p>`}</section>
<section><h2>设置</h2><form method="post" action="/projects/${p.id}">
<label for="name">名称</label><input id="name" name="name" maxlength="60" required value="${p.name}">
<label for="title_template">issue 标题</label><input id="title_template" name="title_template" maxlength="200" required value="${p.title_template}"><p class="mute">可用：{title} {type} {version} {message}</p>
<label for="labels">标签（逗号分隔）</label><input id="labels" name="labels" maxlength="300" value="${(JSON.parse(p.labels) as string[]).join(", ")}">
<label for="daily_limit">24 小时内最多新建几个 issue</label><input id="daily_limit" name="daily_limit" type="number" min="1" max="500" required value="${p.daily_limit}">
<label for="enabled">状态</label><select id="enabled" name="enabled"><option value="1" ${p.enabled ? html`selected` : ""}>接收上报</option><option value="0" ${p.enabled ? "" : html`selected`}>停用</option></select><button>保存</button></form></section>
<section><h2>删除项目</h2><p class="mute">上报地址失效，统计记录会删除。GitHub 上已有的 issue 不受影响。</p><form method="post" action="/projects/${p.id}/delete"><label for="confirm">输入项目名称确认</label><input id="confirm" name="confirm" required autocomplete="off"><button class="bad">删除</button></form></section>`, { login });
}
