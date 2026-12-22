import qrcode from "qrcode-generator";
import { randomId } from "./session.ts";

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
.row{display:flex;gap:10px;flex-wrap:wrap}.row form{margin:0}.scroll{overflow-x:auto}.notice{border-color:var(--accent)}
.scan{text-align:center}.qr{display:block;width:240px;max-width:100%;margin:18px auto;padding:14px;background:#fff;border-radius:10px}.number{font:650 30px/1.2 ui-monospace,Menlo,monospace;letter-spacing:3px}`;

export function page(title: string, body: Html, options: { login?: string; status?: number; headers?: HeadersInit; script?: string } = {}): Response {
  const nonce = randomId(16);
  const doc = html`<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · github-issue</title><style>${new Html(CSS)}</style></head><body><main><header><a href="/">github-issue</a>${options.login ? html`<form method="post" action="/logout"><span class="mute">${options.login}</span> <button class="plain">退出</button></form>` : ""}</header>${body}</main>${options.script ? html`<script nonce="${nonce}">${new Html(options.script)}</script>` : ""}</body></html>`;
  const headers = new Headers(options.headers);
  headers.set("content-type", "text/html; charset=utf-8");
  headers.set("cache-control", "no-store");
  headers.set("content-security-policy", `default-src 'none'; style-src 'unsafe-inline'; ${options.script ? `script-src 'nonce-${nonce}'; connect-src 'self'; ` : ""}form-action 'self'; base-uri 'none'; frame-ancestors 'none'`);
  headers.set("referrer-policy", "same-origin");
  headers.set("x-content-type-options", "nosniff");
  return new Response(doc.value, { status: options.status ?? 200, headers });
}

export const message = (title: string, text: string, status = 200, login?: string) =>
  page(title, html`<section><h1>${title}</h1><p>${text}</p><a href="/">返回首页</a></section>`, { status, login });

export const setupPage = (missing: string[]) => page("还没配置好", html`<section><h1>还没配置好</h1><p>缺少这些配置，设置方法见仓库的 README：</p>
<ul>${missing.map((m) => html`<li><code>${m}</code></li>`)}</ul></section>`, { status: 503 });

export function qrSvg(text: string): string {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  let path = "";
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`;
  return `<svg class="qr" viewBox="-2 -2 ${n + 4} ${n + 4}" shape-rendering="crispEdges" role="img" aria-label="授权二维码"><path fill="#000" d="${path}"/></svg>`;
}

export function scanPage(link: string, number: number, seconds: number, cookie: string): Response {
  const script = `const end=Date.now()+${seconds * 1000};(async function poll(){
if(Date.now()>end){document.getElementById("state").textContent="二维码已过期，请刷新页面。";document.querySelector(".qr").style.opacity=.15;return}
try{const r=await fetch("/poll",{method:"POST"});if((await r.json()).ok){location.replace("/");return}}catch{}
setTimeout(poll,document.hidden?6000:2000)})();`;
  return page("扫码授权", html`<section class="scan"><h1>扫码获取你的上报接口</h1><p>用手机相机扫码，在 GitHub 上授权。</p>${new Html(qrSvg(link))}
<p class="mute">手机上显示的数字应该是</p><p class="number">${number}</p><p id="state" class="mute" role="status">等待扫码…</p><p><a href="${link}/go">不用手机，直接在这台设备上授权</a></p></section>`, { headers: { "set-cookie": cookie }, script });
}

export const confirmPage = (id: string, number: number) => page("确认授权", html`<section class="scan"><h1>确认是你自己的电脑</h1><p>电脑屏幕上的数字应该是</p><p class="number">${number}</p>
<p>如果二维码是别人发给你的，或者数字不一样，请关闭这个页面。</p><a class="button" href="/s/${id}/go">数字一致，去 GitHub 授权</a></section>`);

export interface GroupRow { repo: string; issue_number: number | null; title: string; count: number; last_seen: number }

export function homePage(login: string, endpoint: string, groups: GroupRow[], webUrl: string, installUrl: string, notice?: string): Response {
  const sample = JSON.stringify({
    repo: `${login}/仓库名`, title: "打开首页崩溃", type: "java_crash", message: "java.lang.IllegalStateException: not ready", version: "1.0.0",
    stack: ["at com.example.Home.onCreate(Home.java:42)"], environment: { model: "Note 13", os: "Android 15" }, context: { screen: "home" }, log: "最近的日志",
  }, null, 2);
  return page("我的接口", html`${notice ? html`<section class="notice" role="status">${notice}</section>` : ""}
<section><h1>你的上报接口</h1><pre>POST ${endpoint}</pre><p class="mute">所有仓库都用这一个地址，issue 建到哪个仓库由参数 <code>repo</code> 决定。地址会随客户端公开：拿到它的人可以往你授权的仓库提交 issue，但不能读取数据。</p>
<div class="row"><a class="button" href="${installUrl}">选择可以上报的仓库</a><form method="post" action="/rotate"><button class="second">更换地址（旧地址立即失效）</button></form></div></section>
<section><h2>请求格式</h2><pre>${sample}</pre><p class="mute"><code>repo</code>、<code>title</code>、<code>type</code>、<code>message</code>、<code>version</code> 必填，其余可选。建议每条记录带一个固定的 <code>report_id</code>（如 UUID），断网重试时不变，就不会重复。另可传 <code>count</code>（合并的次数）、<code>labels</code>（标签数组）、<code>fingerprint</code>（自己决定哪些算同一个问题）和 <code>occurred_at</code>。整个请求最大 64 KB。</p></section>
<section><h2>发送测试</h2><form method="post" action="/test"><label for="repo">仓库</label><input id="repo" name="repo" required placeholder="${login}/仓库名" autocapitalize="off" spellcheck="false"><button>创建测试 issue</button></form></section>
<section><h2>最近的问题</h2>${groups.length ? html`<div class="scroll"><table><tr><th>标题</th><th>仓库</th><th>次数</th><th>最近一次</th><th>issue</th></tr>${groups.map((g) => html`<tr><td>${g.title}</td><td>${g.repo}</td><td>${g.count}</td><td>${new Date(g.last_seen).toISOString().slice(0, 16).replace("T", " ")} UTC</td><td>${g.issue_number ? html`<a href="${webUrl}/${g.repo}/issues/${g.issue_number}">#${g.issue_number}</a>` : "创建中"}</td></tr>`)}</table></div>` : html`<p class="mute">还没有收到上报。</p>`}
<p class="mute">公开仓库的 issue 所有人都能看到。邮箱、手机号和密钥会自动打码，但不能保证没有遗漏。</p></section>`, { login });
}
