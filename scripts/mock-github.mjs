// A tiny stand-in for the parts of GitHub this project uses. For local development and tests only.
import http from "node:http";
import crypto from "node:crypto";

export function startMockGitHub({ port, login = "dev", publicKey }) {
  const state = { issues: [], failNext: 0, creates: 0, updates: 0, badTokenRequests: 0 };
  const repos = [
    { full_name: "dev/app", private: true, permissions: { push: true } },
    { full_name: "dev/readonly", private: false, permissions: { push: false } },
  ];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
    const send = (status, data) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
    const token = (req.headers.authorization ?? "").replace("Bearer ", "");
    const route = `${req.method} ${url.pathname}`;

    if (route === "GET /login/oauth/authorize") {
      const to = new URL(url.searchParams.get("redirect_uri"));
      to.searchParams.set("code", "code"); to.searchParams.set("state", url.searchParams.get("state"));
      res.writeHead(302, { location: to.href }); return res.end();
    }
    if (route === "POST /login/oauth/access_token") return send(200, body.code === "code" ? { access_token: "user-token", expires_in: 28800 } : { error: "bad_verification_code" });
    if (url.pathname.startsWith("/user")) {
      if (token !== "user-token") return send(401, { message: "Bad credentials" });
      if (url.pathname === "/user") return send(200, { id: 1, login });
      if (url.pathname === "/user/installations") return send(200, { installations: [{ id: 7 }] });
      return send(200, { repositories: repos });
    }
    if (route === "POST /app/installations/7/access_tokens") {
      const [h, p, s] = token.split(".");
      const ok = s && crypto.verify("RSA-SHA256", Buffer.from(`${h}.${p}`), publicKey, Buffer.from(s, "base64url"));
      const scoped = body.permissions?.issues === "write" && body.repositories?.length === 1;
      if (!ok || !scoped) { state.badTokenRequests++; return send(401, { message: "bad app token" }); }
      return send(201, { token: "installation-token" });
    }
    const m = url.pathname.match(/^\/repos\/dev\/app\/issues(?:\/(\d+))?$/);
    if (m) {
      if (token !== "installation-token") return send(401, { message: "Bad credentials" });
      if (state.failNext > 0) { state.failNext--; return send(503, { message: "unavailable" }); }
      if (!m[1] && req.method === "POST") {
        await new Promise((r) => setTimeout(r, 150)); // widen the race window
        state.creates++;
        const issue = { number: state.issues.length + 1, state: "open", state_reason: null, title: body.title, body: body.body, labels: body.labels.map((name) => ({ name })) };
        state.issues.push(issue);
        return send(201, issue);
      }
      const issue = state.issues[Number(m[1]) - 1];
      if (!issue) return send(404, { message: "Not Found" });
      if (req.method === "PATCH") { state.updates++; Object.assign(issue, body, body.labels ? { labels: body.labels.map((name) => ({ name })) } : {}); }
      return send(200, issue);
    }
    // Issue pages, so that links on the website work during development.
    const list = url.pathname.match(/^\/dev\/app\/issues(?:\/(\d+))?$/);
    if (list) {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      return res.end(state.issues.filter((i) => !list[1] || i.number === Number(list[1])).map((i) => `#${i.number} [${i.state}] ${i.title}\n${i.labels.map((l) => l.name).join(", ")}\n\n${i.body}`).join("\n\n==========\n\n") || "no issues");
    }
    send(404, { message: "Not Found" });
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ state, close: () => server.close() })));
}
