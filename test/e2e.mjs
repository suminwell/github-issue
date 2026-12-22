// The real Worker and a real local D1, with GitHub replaced by the mock.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { approve, openSite, poll, startDev } from "../scripts/dev-mock.mjs";

let dev, cookie, endpoint;
const base = { repo: "dev/app", title: "Crash", type: "java_crash", message: "boom", version: "1.0", stack: ["at a.B.c(B.java:1)"], environment: { model: "A" } };
const get = (path) => fetch(dev.origin + path, { redirect: "manual", headers: { cookie } });
const post = (path, form = {}, headers = {}) => fetch(dev.origin + path, { method: "POST", redirect: "manual", headers: { cookie, origin: dev.origin, ...headers }, body: new URLSearchParams(form) });
// Each caller gets its own address so tests do not share one rate limit.
let ip = 0;
const report = (body, from = `10.0.0.${++ip}`) => fetch(endpoint, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": from }, body: typeof body === "string" ? body : JSON.stringify({ ...base, ...body }) });
const readEndpoint = async () => (await (await get("/")).text()).match(/POST (http\S+?)</)[1];

async function signIn() {
  const { browser, link } = await openSite(dev.origin);
  assert.equal((await approve(dev.origin, link)).status, 200);
  return (await poll(dev.origin, browser)).session;
}

before(async () => { dev = await startDev({ port: 18787, githubPort: 18788, quiet: true }); });
after(async () => { await dev?.close(); });

test("scan, authorize on the phone, get an endpoint on the computer", async () => {
  const { html, browser, link } = await openSite(dev.origin);
  assert.match(html, /class="qr"/);
  assert.equal((await poll(dev.origin, browser)).ok, false);
  const number = html.match(/class="number">(\d+)/)[1];
  assert.ok((await (await fetch(link)).text()).includes(`class="number">${number}<`), "both screens show the same number");
  const done = await approve(dev.origin, link);
  assert.match(await done.text(), /授权成功/);
  assert.ok(dev.github.installed, "first visit goes through choosing repositories");
  assert.equal(done.headers.getSetCookie().length, 0, "the phone is not signed in");
  assert.equal((await poll(dev.origin, "gi_browser=someone-else")).ok, false);
  const picked = await poll(dev.origin, browser);
  assert.ok(picked.ok && picked.session);
  assert.equal((await poll(dev.origin, browser)).ok, false, "works once");
  cookie = picked.session;
  endpoint = await readEndpoint();
});

test("the same user always gets the same endpoint", async () => {
  cookie = await signIn();
  assert.equal(await readEndpoint(), endpoint);
});

test("authorizing on the same device needs no scan", async () => {
  const { browser, link } = await openSite(dev.origin);
  await approve(dev.origin, link);
  const res = await fetch(dev.origin, { redirect: "manual", headers: { cookie: browser } });
  assert.equal(res.status, 303);
  assert.ok(res.headers.getSetCookie().some((c) => c.startsWith("gi_session=")));
});

test("forged and foreign requests are refused", async () => {
  assert.equal((await fetch(`${dev.origin}/callback?code=code&state=forged`)).status, 400);
  // A state value is not a session, although both are sealed with the same key.
  const { link } = await openSite(dev.origin);
  const state = new URL((await fetch(`${link}/go`, { redirect: "manual" })).headers.get("location")).searchParams.get("state");
  assert.match(await (await fetch(dev.origin, { headers: { cookie: `gi_session=${state}` } })).text(), /class="qr"/);
  assert.equal((await post("/rotate", {}, { origin: "https://evil.example" })).status, 403);
  assert.equal((await fetch(`${dev.origin}/rotate`, { method: "POST", redirect: "manual", headers: { origin: dev.origin } })).headers.get("location"), "/");
  assert.equal(await readEndpoint(), endpoint);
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const issuesOf = (type) => dev.github.issues.filter((i) => i.title.startsWith(`[${type}]`));

test("a GitHub outage is reported and the retry creates the issue", async () => {
  dev.github.failNext = 1;
  const other = { type: "outage", report_id: "outage-0001" };
  assert.equal((await report(other)).status, 502);
  await sleep(1100);
  assert.equal((await report(other)).status, 201);
  assert.equal(issuesOf("outage").length, 1);
});

test("GitHub created the issue but its answer was lost: the retry finds it", async () => {
  dev.github.loseNext = 1;
  const other = { type: "lost", report_id: "lost-000001" };
  assert.equal((await report(other)).status, 502);
  // Too early to know: the phone is told to keep the report, not that it was handled.
  const early = await report(other);
  assert.ok(early.status === 503 && early.headers.get("retry-after"));
  await sleep(1100);
  assert.equal((await report(other)).status, 200);
  assert.equal(issuesOf("lost").length, 1);
  assert.match(issuesOf("lost")[0].body, /次数：\*\*1\*\*/);
});

test("the same report sent many times is handled once", async () => {
  const same = { type: "resent", report_id: "resent-0001" };
  const first = await Promise.all(Array.from({ length: 6 }, () => report(same)));
  assert.equal(first.filter((r) => r.status === 201).length, 1);
  assert.ok(first.every((r) => r.ok));
  for (let i = 0; i < 4; i++) assert.equal((await (await report(same)).json()).status, "duplicate");
  // The next real report is number 2, so none of the repeats were counted.
  await report({ type: "resent", report_id: "resent-0002" });
  assert.equal(issuesOf("resent").length, 1);
  assert.match(issuesOf("resent")[0].body, /次数：\*\*2\*\*/);
});

test("reports merged while offline are counted together", async () => {
  await report({ type: "resent", report_id: "resent-0003", count: 40 });
  assert.match(issuesOf("resent")[0].body, /次数：\*\*42\*\*/);
});

test("two users reporting the same bug share one issue", async () => {
  dev.github.user = "mate";
  const mine = [cookie, endpoint];
  try {
    cookie = await signIn();
    endpoint = await readEndpoint();
    assert.notEqual(endpoint, mine[1], "another user, another endpoint");
    assert.equal((await report({ type: "resent", report_id: "resent-0004" })).status, 200);
  } finally { [cookie, endpoint] = mine; dev.github.user = "dev"; }
  assert.equal(issuesOf("resent").length, 1);
});

test("the repo parameter decides where the issue goes", async () => {
  assert.equal((await report({ repo: "Dev/Site", labels: ["bug", "android"] })).status, 201, "same bug, other repository");
  assert.deepEqual(dev.github.repos["dev/site"].map((i) => i.labels.map((l) => l.name)), [["bug", "android"]]);
  assert.equal(dev.github.badTokenRequests, 0);
});

test("repositories the user cannot write to are refused", async () => {
  const answers = [];
  for (const repo of ["dev/readonly", "other/app", "dev/missing"]) {
    const res = await report({ repo });
    assert.equal(res.status, 403, repo);
    answers.push((await res.text()).replace(repo, ""));
  }
  assert.equal(new Set(answers).size, 1, "the answer does not reveal which repositories exist");
  assert.equal(dev.github.repos["dev/readonly"].length + dev.github.repos["other/app"].length, 0);
});

test("bad input is rejected", async () => {
  assert.equal((await report("{")).status, 400);
  assert.equal((await report({ title: "" })).status, 400);
  assert.equal((await report({ repo: undefined })).status, 400);
  assert.equal((await report({ log: "x".repeat(70000) })).status, 413);
  assert.equal((await fetch(endpoint)).status, 405);
  assert.equal((await fetch(`${dev.origin}/r/u_unknown_key_000`, { method: "POST", body: "{}" })).status, 404);
});

test("limits: per address and new issues per day", async () => {
  const codes = await Promise.all(Array.from({ length: 40 }, () => report("{", "10.9.9.9").then((r) => r.status)));
  assert.ok(codes.includes(429), `got ${codes}`);
  const results = await Promise.all(Array.from({ length: 49 }, (_, i) => report({ repo: "dev/site", fingerprint: `bug-${i}` }).then((r) => r.status)));
  assert.ok(results.every((s) => s === 201), `got ${results}`);
  assert.equal((await report({ repo: "dev/site", fingerprint: "one-too-many" })).status, 429);
  assert.equal(dev.github.repos["dev/site"].length, 50);
  assert.equal((await report({ repo: "dev/site", fingerprint: "bug-1" })).status, 200, "known problems still count");
  assert.equal((await report({ fingerprint: "other-repo" })).status, 201, "other repositories are not affected");
});

test("test button and changing the endpoint", async () => {
  assert.match((await post("/test", { repo: "dev/app" })).headers.get("location"), /created/);
  assert.match((await post("/test", { repo: "dev/app" })).headers.get("location"), /counted/);
  assert.match((await post("/test", { repo: "other/app" })).headers.get("location"), /denied/);
  assert.match((await post("/test", { repo: "nonsense" })).headers.get("location"), /repo/);
  await post("/rotate");
  assert.equal((await report({})).status, 404);
  endpoint = await readEndpoint();
  assert.equal((await report({})).status, 200);
});
