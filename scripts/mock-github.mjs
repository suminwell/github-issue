// A tiny stand-in for the parts of GitHub this project uses. For local development and tests only.
import http from "node:http";
import crypto from "node:crypto";

export function startMockGitHub({ port, login = "dev", publicKey }) {
  const state = { repos: { "dev/app": [], "dev/site": [], "dev/readonly": [], "other/app": [] }, get issues() { return this.repos["dev/app"]; }, installed: false, redirectUri: null, failNext: 0, loseNext: 0, user: login, creates: 0, updates: 0, badTokenRequests: 0 };
  // The app is installed on all of these, but "dev" can only write to two of them.
  const permissions = { "dev/app": "admin", "dev/site": "write", "dev/readonly": "read" };
  const userIds = { dev: 1, mate: 2 };
  const installations = { dev: 7, other: 8 }; // one per account, as on GitHub
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
    const send = (status, data) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
    const token = (req.headers.authorization ?? "").replace("Bearer ", "");
    const route = `${req.method} ${url.pathname}`;

    const back = (value, extra = {}) => {
      const to = new URL(state.redirectUri);
      for (const [k, v] of Object.entries({ code: "code", ...(value ? { state: value } : {}), ...extra })) to.searchParams.set(k, v);
      res.writeHead(302, { location: to.href }); res.end();
    };

    if (route === "GET /login/oauth/authorize") {
      state.redirectUri = url.searchParams.get("redirect_uri");
      return back(url.searchParams.get("state"));
    }
    if (route === "GET /apps/dev-app/installations/new") {
      state.installed = true;
      return back(url.searchParams.get("state"), { installation_id: "7", setup_action: "install" });
    }
    if (route === "POST /login/oauth/access_token") return send(200, body.code === "code" ? { access_token: "user-token", expires_in: 28800 } : { error: "bad_verification_code" });
    if (url.pathname.startsWith("/user")) {
      if (token !== "user-token") return send(401, { message: "Bad credentials" });
      if (url.pathname === "/user") return send(200, { id: userIds[state.user], login: state.user });
      if (url.pathname === "/user/installations") return send(200, { total_count: state.installed ? 1 : 0 });
    }
    const appToken = () => {
      const [h, p, sig] = token.split(".");
      const ok = sig && crypto.verify("RSA-SHA256", Buffer.from(`${h}.${p}`), publicKey, Buffer.from(sig, "base64url"));
      if (!ok) state.badTokenRequests++;
      return ok;
    };
    const lookup = url.pathname.match(/^\/repos\/([^/]+\/[^/]+)\/(installation|collaborators\/([^/]+)\/permission)$/);
    if (lookup?.[2] === "installation") {
      if (!appToken()) return send(401, { message: "bad app token" });
      return state.repos[lookup[1]] ? send(200, { id: installations[lookup[1].split("/")[0]], suspended_at: null }) : send(404, { message: "Not Found" });
    }
    if (lookup) {
      if (token !== `installation-token:${lookup[1]}`) return send(401, { message: "Bad credentials" });
      return send(200, { permission: permissions[lookup[1]] ?? "none", user: { id: userIds[lookup[3]], login: lookup[3] } });
    }
    const mint = url.pathname.match(/^\/app\/installations\/(\d+)\/access_tokens$/);
    if (mint) {
      const scoped = body.permissions?.issues === "write" && body.repositories?.length === 1;
      if (!appToken() || !scoped) return send(401, { message: "bad app token" });
      const repo = Object.keys(state.repos).find((r) => installations[r.split("/")[0]] === Number(mint[1]) && r.split("/")[1] === body.repositories[0]);
      return send(201, { token: `installation-token:${repo}` });
    }
    const m = url.pathname.match(/^\/repos\/(dev\/(?:app|site))\/issues(?:\/(\d+))?$/);
    if (m) {
      const issues = state.repos[m[1]];
      if (token !== `installation-token:${m[1]}`) return send(401, { message: "Bad credentials" });
      if (state.failNext > 0) { state.failNext--; return send(503, { message: "unavailable" }); }
      if (!m[2] && req.method === "POST") {
        await new Promise((r) => setTimeout(r, 150)); // widen the race window
        state.creates++;
        const issue = { number: issues.length + 1, state: "open", state_reason: null, title: body.title, body: body.body, labels: body.labels.map((name) => ({ name })), updated_at: new Date().toISOString() };
        issues.push(issue);
        // The issue exists, but the answer is lost on the way.
        if (state.loseNext > 0) { state.loseNext--; return res.destroy(); }
        return send(201, issue);
      }
      if (!m[2]) {
        const page = Number(url.searchParams.get("page"));
        return send(200, issues.filter((i) => i.updated_at >= url.searchParams.get("since")).reverse().slice((page - 1) * 100, page * 100));
      }
      const issue = issues[Number(m[2]) - 1];
      if (!issue) return send(404, { message: "Not Found" });
      if (req.method === "PATCH") { state.updates++; Object.assign(issue, body, body.labels ? { labels: body.labels.map((name) => ({ name })) } : {}); }
      return send(200, issue);
    }
    // Issue pages, so that links on the website work during development.
    const list = url.pathname.match(/^\/(dev\/(?:app|site))\/issues(?:\/(\d+))?$/);
    if (list) {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      return res.end(state.repos[list[1]].filter((i) => !list[2] || i.number === Number(list[2])).map((i) => `#${i.number} [${i.state}] ${i.title}\n${i.labels.map((l) => l.name).join(", ")}\n\n${i.body}`).join("\n\n==========\n\n") || "no issues");
    }
    send(404, { message: "Not Found" });
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ state, close: () => server.close() })));
}
