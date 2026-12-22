import { missingConfig, type Env, type User } from "./env.ts";
import { exchangeCode, getUser, hasInstallation } from "./github.ts";
import { handleReport, preflight, submit } from "./ingest.ts";
import { parseReport, ReportError } from "./report.ts";
import { getCookie, hashId, isAllowed, randomId, seal, setCookie, unseal } from "./session.ts";
import { confirmPage, homePage, message, scanPage, setupPage, type GroupRow } from "./ui.ts";

const SESSION = "gi_session";
const BROWSER = "gi_browser";
const SCAN_SECONDS = 600;
const SESSION_SECONDS = 30 * 86_400;

function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(null, { status: 303, headers });
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    try {
      const report = url.pathname.match(/^\/r\/([a-z0-9_]{10,80})$/);
      if (report) {
        if (req.method === "OPTIONS") return preflight();
        if (req.method !== "POST") return Response.json({ error: "use POST" }, { status: 405, headers: { allow: "POST" } });
        return await handleReport(req, env, report[1]!);
      }
      if (url.pathname === "/healthz") return Response.json({ ok: true });
      const missing = missingConfig(env);
      if (missing.length) return setupPage(missing);
      return await site(req, env, url);
    } catch (e) {
      console.error(req.method, url.pathname, e instanceof Error ? e.stack : e);
      return message("出错了", "服务器处理请求时出错，请稍后再试。", 500);
    }
  },
} satisfies ExportedHandler<Env>;

async function site(req: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname;
  const scan = path.match(/^\/s\/([a-f0-9]{32})(\/go)?$/);
  if (req.method === "GET" && scan) {
    if (!scan[2]) return confirmPage(scan[1]!, matchNumber(scan[1]!));
    const query = new URLSearchParams({ client_id: env.GH_CLIENT_ID, redirect_uri: `${url.origin}/callback`, state: await seal(env, "state", scan[1]!, SCAN_SECONDS) });
    return redirect(`${env.GITHUB_WEB_URL}/login/oauth/authorize?${query}`);
  }
  if (req.method === "GET" && path === "/callback") return callback(req, env, url);

  if (req.method === "POST" && req.headers.get("origin") !== url.origin) return message("请求被拒绝", "请求来源不正确。", 403);
  if (req.method === "POST" && path === "/poll") {
    const cookies = await pickUpLogin(req, env);
    const headers = new Headers({ "cache-control": "no-store" });
    for (const c of cookies ?? []) headers.append("set-cookie", c);
    return Response.json({ ok: cookies !== null }, { headers });
  }
  if (req.method === "POST" && path === "/logout") return redirect("/", [setCookie(req, SESSION, "", 0)]);

  const uid = await unseal<number>(env, "session", getCookie(req, SESSION));
  const user = uid === null ? null : await env.DB.prepare("SELECT id, login, public_key FROM users WHERE id = ?").bind(uid).first<User>();
  if (!user || !isAllowed(env, user.login)) {
    if (req.method !== "GET" || path !== "/") return redirect("/");
    // Authorized in this same browser: no scan needed.
    const cookies = await pickUpLogin(req, env);
    return cookies ? redirect("/", cookies) : startScan(req, url);
  }
  if (path === "/" && req.method === "GET") return home(env, user, url);
  if (path === "/test" && req.method === "POST") return sendTest(req, env, user, url);
  if (path === "/rotate" && req.method === "POST") {
    await env.DB.prepare("UPDATE users SET public_key = ? WHERE id = ?").bind(newKey(), user.id).run();
    return redirect("/?notice=rotated");
  }
  return message("没有找到", "页面不存在。", 404, user.login);
}

const newKey = () => `u_${randomId(16)}`;
// Shown on both screens, so people notice a QR code that is not from their own computer.
const matchNumber = (id: string) => (parseInt(id.slice(0, 8), 16) % 90) + 10;

async function startScan(req: Request, url: URL): Promise<Response> {
  // Only this browser knows the secret; the QR code carries its hash.
  const secret = randomId(24);
  const id = await hashId(secret);
  return scanPage(`${url.origin}/s/${id}`, matchNumber(id), SCAN_SECONDS, setCookie(req, BROWSER, secret, SCAN_SECONDS));
}

async function pickUpLogin(req: Request, env: Env): Promise<string[] | null> {
  const secret = getCookie(req, BROWSER);
  if (!secret) return null;
  const row = await env.DB.prepare("DELETE FROM logins WHERE id = ? AND expires_at > ? RETURNING user_id").bind(await hashId(secret), Date.now()).first<{ user_id: number }>();
  return row && [setCookie(req, SESSION, await seal(env, "session", row.user_id, SESSION_SECONDS), SESSION_SECONDS), setCookie(req, BROWSER, "", 0)];
}

async function callback(req: Request, env: Env, url: URL): Promise<Response> {
  const state = url.searchParams.get("state");
  const id = await unseal<string>(env, "state", state);
  const code = url.searchParams.get("code");
  if (url.searchParams.get("setup_action") === "request") return message("等待管理员同意", "已向组织管理员申请安装。同意后，请重新扫码。");
  // Changing repositories later from GitHub also ends here, without a state.
  if (!id && url.searchParams.has("installation_id")) return message("已更新", "可以上报的仓库已更新。");
  if (!id || !code) return message("授权没有完成", "授权已取消或过期，请在电脑上刷新页面后重新扫码。", 400);

  const token = await exchangeCode(env, code, `${url.origin}/callback`);
  const user = await getUser(env, token);
  if (!isAllowed(env, user.login)) return message("没有权限", `${user.login} 不在允许使用的名单里。`, 403);
  // First visit: choose repositories. GitHub comes back here with a new code and the same state.
  if (!url.searchParams.has("installation_id") && !(await hasInstallation(env, token))) {
    return redirect(`${env.GITHUB_WEB_URL}/apps/${env.GH_APP_SLUG}/installations/new?state=${encodeURIComponent(state!)}`);
  }
  const now = Date.now();
  await env.DB.batch([
    // An existing user keeps the same endpoint.
    env.DB.prepare("INSERT INTO users (id, login, public_key, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET login = excluded.login").bind(user.id, user.login, newKey(), now),
    env.DB.prepare("DELETE FROM logins WHERE expires_at < ?").bind(now),
    env.DB.prepare("INSERT OR REPLACE INTO logins (id, user_id, expires_at) VALUES (?, ?, ?)").bind(id, user.id, now + SCAN_SECONDS * 1000),
  ]);
  const secret = getCookie(req, BROWSER);
  if (secret && (await hashId(secret)) === id) return redirect("/");
  return message("授权成功", "可以关闭这个页面，回到电脑上查看接口地址。");
}

async function home(env: Env, user: User, url: URL): Promise<Response> {
  const groups = await env.DB.prepare("SELECT repo, issue_number, title, count, last_seen FROM report_groups WHERE owner_id = ? ORDER BY last_seen DESC LIMIT 50").bind(user.id).all<GroupRow>();
  const notices: Record<string, string> = {
    rotated: "已更换，旧地址已失效。", created: "测试成功，issue 已创建。", counted: "测试成功，已合并到之前的测试 issue。",
    denied: "测试失败：这个仓库还没有授权，或者你没有它的写权限。", repo: "仓库格式应为：所有者/仓库名。",
    failed: "测试失败：暂时连不上 GitHub，请稍后再试。", limited: "这个仓库 24 小时内新建的 issue 已达到上限。",
  };
  return homePage(user.login, `${env.REPORT_ORIGIN || url.origin}/r/${user.public_key}`, groups.results, env.GITHUB_WEB_URL, `${env.GITHUB_WEB_URL}/apps/${env.GH_APP_SLUG}/installations/new`, notices[url.searchParams.get("notice") ?? ""]);
}

async function sendTest(req: Request, env: Env, user: User, url: URL): Promise<Response> {
  const repo = String((await req.formData()).get("repo") ?? "").trim();
  try {
    const { outcome } = await submit(env, user, parseReport({
      repo, title: "github-issue 测试上报", type: "test", message: "这是从网页发送的测试，可以直接关闭。", version: "test",
      fingerprint: "github-issue-test", environment: { source: url.host },
    }));
    return redirect(`/?notice=${["created", "limited", "denied"].includes(outcome) ? outcome : "counted"}`);
  } catch (e) {
    if (e instanceof ReportError) return redirect("/?notice=repo");
    console.error("test report failed", user.id, repo, e instanceof Error ? e.message : e);
    return redirect("/?notice=failed");
  }
}
