import { missingConfig, type Env, type Project } from "./env.ts";
import { exchangeCode, getUser, GitHubError, listRepos } from "./github.ts";
import { handleReport, preflight, submit } from "./ingest.ts";
import { getCookie, isAllowed, open, seal, setCookie, type Session } from "./session.ts";
import { homePage, loginPage, message, projectPage, setupPage, type GroupRow } from "./ui.ts";

const SESSION = "gi_session";
const STATE = "gi_state";

const randomId = (bytes: number) =>
  [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");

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
  if (req.method === "GET" && path === "/login") {
    const state = randomId(16);
    const query = new URLSearchParams({ client_id: env.GH_CLIENT_ID, redirect_uri: `${url.origin}/callback`, state });
    return redirect(`${env.GITHUB_WEB_URL}/login/oauth/authorize?${query}`, [setCookie(req, STATE, state, 600)]);
  }
  if (req.method === "GET" && path === "/callback") return callback(req, env, url);

  // Cookies are SameSite=Lax; this also stops forged posts from sibling subdomains.
  if (req.method === "POST" && req.headers.get("origin") !== url.origin) return message("请求被拒绝", "请求来源不正确。", 403);
  if (req.method === "POST" && path === "/logout") return redirect("/", [setCookie(req, SESSION, "", 0)]);

  const session = await open(env, getCookie(req, SESSION));
  if (!session) return req.method === "GET" && path === "/" ? loginPage() : redirect("/");
  if (path === "/" && req.method === "GET") return home(req, env, session);
  if (path === "/projects" && req.method === "POST") return createProject(req, env, session);

  const match = path.match(/^\/projects\/([a-f0-9]{16})(?:\/(test|rotate|delete))?$/);
  const project = match && (await env.DB.prepare("SELECT * FROM projects WHERE id = ? AND owner_id = ?").bind(match[1], session.uid).first<Project>());
  if (!project) return message("没有找到", "页面或项目不存在。", 404, session.login);
  const action = match![2];
  if (req.method === "GET" && !action) return showProject(env, session, project, url);
  if (req.method !== "POST") return message("没有找到", "页面不存在。", 404, session.login);
  return changeProject(req, env, session, project, url, action);
}

async function callback(req: Request, env: Env, url: URL): Promise<Response> {
  const code = url.searchParams.get("code");
  const state = getCookie(req, STATE);
  if (!code || !state || state !== url.searchParams.get("state")) return message("登录失败", "登录已过期，请重新登录。", 400);
  const { token, expiresIn } = await exchangeCode(env, code, `${url.origin}/callback`);
  const user = await getUser(env, token);
  if (!isAllowed(env, user.login)) return message("没有权限", `${user.login} 不在允许登录的名单里。`, 403);
  const seconds = Math.min(expiresIn, 8 * 3600);
  const value = await seal(env, { uid: user.id, login: user.login, token, exp: Date.now() + seconds * 1000 });
  return redirect("/", [setCookie(req, SESSION, value, seconds), setCookie(req, STATE, "", 0)]);
}

async function home(req: Request, env: Env, session: Session): Promise<Response> {
  const [projects, repos] = await Promise.all([
    env.DB.prepare("SELECT p.*, COUNT(g.fingerprint) AS groups, COALESCE(SUM(g.count), 0) AS reports FROM projects p LEFT JOIN report_groups g ON g.project_id = p.id WHERE p.owner_id = ? GROUP BY p.id ORDER BY p.created_at DESC")
      .bind(session.uid).all<Project & { groups: number; reports: number }>(),
    listRepos(env, session.token).catch((e) => {
      if (e instanceof GitHubError && e.status === 401) return null;
      throw e;
    }),
  ]);
  // The GitHub authorization was revoked or expired.
  if (!repos) return redirect("/login", [setCookie(req, SESSION, "", 0)]);
  return homePage(session.login, projects.results, repos, `${env.GITHUB_WEB_URL}/apps/${env.GH_APP_SLUG}/installations/new`);
}

const field = (form: FormData, key: string) => String(form.get(key) ?? "").trim();

async function createProject(req: Request, env: Env, session: Session): Promise<Response> {
  const form = await req.formData();
  // Never trust the submitted repository: it must be one this user can push to.
  const repo = (await listRepos(env, session.token)).find((r) => r.full_name === field(form, "repo"));
  if (!repo) return message("不能添加", "你没有这个仓库的写权限，或者还没有安装 GitHub App。", 403, session.login);
  const id = randomId(8);
  await env.DB.prepare("INSERT INTO projects (id, public_key, owner_id, name, repo, installation_id, title_template, labels, daily_limit, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, `pk_${randomId(16)}`, session.uid, field(form, "name").slice(0, 60) || repo.full_name.split("/")[1], repo.full_name, repo.installationId, "[{type}] {title}", '["auto-report"]', 50, Date.now()).run();
  return redirect(`/projects/${id}`);
}

async function showProject(env: Env, session: Session, project: Project, url: URL): Promise<Response> {
  const groups = await env.DB.prepare("SELECT fingerprint, issue_number, title, count, last_seen FROM report_groups WHERE project_id = ? ORDER BY last_seen DESC LIMIT 50").bind(project.id).all<GroupRow>();
  const notices: Record<string, string> = {
    saved: "已保存。", rotated: "已更换，旧地址已失效。", created: "测试成功，issue 已创建。", counted: "测试成功，已合并到之前的测试 issue。",
    failed: "测试失败：GitHub 没有接受请求。检查 GitHub App 是否仍安装在这个仓库上。", limited: "已达到 24 小时内新建 issue 的上限。",
  };
  return projectPage(session.login, project, groups.results, `${url.origin}/r/${project.public_key}`, env.GITHUB_WEB_URL, notices[url.searchParams.get("notice") ?? ""]);
}

async function changeProject(req: Request, env: Env, session: Session, project: Project, url: URL, action?: string): Promise<Response> {
  const back = (notice: string) => redirect(`/projects/${project.id}?notice=${notice}`);
  if (action === "rotate") {
    await env.DB.prepare("UPDATE projects SET public_key = ? WHERE id = ?").bind(`pk_${randomId(16)}`, project.id).run();
    return back("rotated");
  }
  if (action === "test") {
    try {
      const { outcome } = await submit(env, project, {
        title: "github-issue 测试上报", type: "test", message: "这是从配置页面发送的测试，可以直接关闭。", version: "test",
        fingerprint: "github-issue-test", stack: "", environment: { source: url.host }, context: {}, log: "",
      });
      return back(outcome === "limited" || outcome === "created" ? outcome : "counted");
    } catch (e) {
      console.error("test report failed", project.id, e instanceof Error ? e.message : e);
      return back("failed");
    }
  }
  const form = await req.formData();
  if (action === "delete") {
    if (field(form, "confirm") !== project.name) return message("没有删除", "输入的名称和项目名称不一致。", 400, session.login);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM report_groups WHERE project_id = ?").bind(project.id),
      env.DB.prepare("DELETE FROM projects WHERE id = ?").bind(project.id),
    ]);
    return redirect("/");
  }
  const name = field(form, "name").slice(0, 60);
  const template = field(form, "title_template").slice(0, 200);
  const limit = Number(field(form, "daily_limit"));
  if (!name || !template || !Number.isInteger(limit) || limit < 1 || limit > 500) return message("没有保存", "名称、标题或数量上限不正确。", 400, session.login);
  const labels = [...new Set(field(form, "labels").split(/[,，]/).map((s) => s.trim().slice(0, 50)).filter(Boolean))].slice(0, 10);
  await env.DB.prepare("UPDATE projects SET name = ?, title_template = ?, labels = ?, daily_limit = ?, enabled = ? WHERE id = ?")
    .bind(name, template, JSON.stringify(labels), limit, field(form, "enabled") === "0" ? 0 : 1, project.id).run();
  return back("saved");
}
