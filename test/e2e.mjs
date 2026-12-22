// The real Worker and a real local D1, with GitHub replaced by the mock.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { login, startDev } from "../scripts/dev-mock.mjs";

let dev, cookie, endpoint, projectPath;
const base = { title: "Crash", type: "java_crash", message: "boom", version: "1.0", stack: ["at a.B.c(B.java:1)"], environment: { model: "A" } };
const get = (path, headers = {}) => fetch(dev.origin + path, { redirect: "manual", headers: { cookie, ...headers } });
const post = (path, form = {}, headers = {}) => fetch(dev.origin + path, { method: "POST", redirect: "manual", headers: { cookie, origin: dev.origin, ...headers }, body: new URLSearchParams(form) });
// Each caller gets its own address so tests do not share one rate limit.
let ip = 0;
const report = (body, from = `10.0.0.${++ip}`) => fetch(endpoint, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": from }, body: typeof body === "string" ? body : JSON.stringify({ ...base, ...body }) });
const readEndpoint = async () => (await (await get(projectPath)).text()).match(/POST (http\S+?)</)[1];

before(async () => { dev = await startDev({ port: 18787, githubPort: 18788, quiet: true }); });
after(async () => { await dev?.close(); });

test("sign in, add a project, get an endpoint", async () => {
  cookie = "";
  assert.match(await (await get("/")).text(), /用 GitHub 登录/);
  assert.equal((await fetch(`${dev.origin}/callback?code=code&state=forged`, { redirect: "manual" })).status, 400);
  const res = await login(dev.origin);
  assert.equal(res.status, 303);
  cookie = res.headers.getSetCookie().find((c) => c.startsWith("gi_session=")).split(";")[0];
  assert.ok(!cookie.includes("user-token"));
  const home = await (await get("/")).text();
  assert.ok(home.includes("dev/app") && !home.includes("dev/readonly"));
  assert.equal((await post("/projects", { repo: "dev/readonly" })).status, 403);
  assert.equal((await post("/projects", { repo: "dev/app" }, { origin: "https://evil.example" })).status, 403);
  const created = await post("/projects", { repo: "dev/app", name: "<b>App</b>" });
  assert.equal(created.status, 303);
  projectPath = created.headers.get("location");
  const page = await (await get(projectPath)).text();
  assert.ok(!page.includes("<b>App</b>"), "names are escaped");
  endpoint = await readEndpoint();
});

test("simultaneous identical reports open one issue", async () => {
  const results = await Promise.all(Array.from({ length: 8 }, () => report({})));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 200, 200, 200, 200, 200, 200, 201]);
  assert.equal(dev.github.creates, 1);
  assert.deepEqual(dev.github.issues[0].labels, [{ name: "auto-report" }]);
  assert.equal(dev.github.badTokenRequests, 0);
});

test("repeats update the count, a new device is added", async () => {
  await report({}); await report({}); // 9, 10
  assert.match(dev.github.issues[0].body, /\*\*10\*\*/);
  await report({ environment: { model: "B" } });
  assert.match(dev.github.issues[0].body, /- B/);
  assert.equal(dev.github.creates, 1);
});

test("only a new version reopens a closed issue", async () => {
  const issue = dev.github.issues[0];
  Object.assign(issue, { state: "closed", state_reason: "completed" });
  await report({});
  assert.equal(issue.state, "closed");
  assert.equal((await (await report({ version: "1.1" })).json()).status, "reopened");
  assert.equal(issue.state, "open");
  assert.ok(issue.labels.some((l) => l.name === "regression"));
  Object.assign(issue, { state: "closed", state_reason: "not_planned" });
  await report({ version: "1.2" });
  assert.equal(issue.state, "closed");
});

test("a GitHub outage is reported and the retry creates the issue", async () => {
  dev.github.failNext = 1;
  const other = { type: "anr", stack: ["at x.Y.z(Y.java:1)"] };
  assert.equal((await report(other)).status, 502);
  assert.equal((await report(other)).status, 201);
});

test("bad input is rejected", async () => {
  assert.equal((await report("{")).status, 400);
  assert.equal((await report({ title: "" })).status, 400);
  assert.equal((await report({ log: "x".repeat(70000) })).status, 413);
  assert.equal((await fetch(endpoint)).status, 405);
  assert.equal((await fetch(`${dev.origin}/r/pk_unknown_key_000`, { method: "POST", body: "{}" })).status, 404);
});

test("limits: per address and new issues per day", async () => {
  const codes = await Promise.all(Array.from({ length: 40 }, () => report("{", "10.9.9.9").then((r) => r.status)));
  assert.ok(codes.includes(429), `got ${codes}`);
  await post(projectPath, { name: "App", title_template: "{title}", labels: "a, b", daily_limit: "2", enabled: "1" });
  const creates = dev.github.creates;
  assert.equal((await report({ type: "third" })).status, 429);
  assert.equal(dev.github.creates, creates);
  assert.equal((await report({})).status, 200, "known problems still count");
});

test("test button, rotate, disable, delete", async () => {
  await post(projectPath, { name: "App", title_template: "{title}", labels: "a", daily_limit: "50", enabled: "1" });
  assert.match((await post(`${projectPath}/test`)).headers.get("location"), /created/);
  assert.match((await post(`${projectPath}/test`)).headers.get("location"), /counted/);
  await post(`${projectPath}/rotate`);
  assert.equal((await report({})).status, 404);
  endpoint = await readEndpoint();
  assert.equal((await report({})).status, 200);
  await post(projectPath, { name: "App", title_template: "{title}", labels: "a", daily_limit: "50", enabled: "0" });
  assert.equal((await report({})).status, 403);
  assert.equal((await post(`${projectPath}/delete`, { confirm: "no" })).status, 400);
  assert.equal((await post(`${projectPath}/delete`, { confirm: "App" })).status, 303);
  assert.equal((await get(projectPath)).status, 404);
});
