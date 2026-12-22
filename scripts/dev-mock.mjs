// Runs the Worker against the mock GitHub: no accounts, no real issues.
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startMockGitHub } from "./mock-github.mjs";

const wrangler = path.join(import.meta.dirname, "../node_modules/wrangler/bin/wrangler.js");
const root = path.join(import.meta.dirname, "..");

export async function startDev({ port = 8787, githubPort = 8788, quiet = false, allowed = "", keyType = "pkcs1" } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "github-issue-"));
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const github = await startMockGitHub({ port: githubPort, publicKey });
  const base = `http://127.0.0.1:${githubPort}`;
  const envFile = path.join(dir, "env");
  fs.writeFileSync(envFile, Object.entries({
    GITHUB_API_URL: base, GITHUB_WEB_URL: base, GH_APP_ID: "1", GH_APP_SLUG: "dev-app", GH_CLIENT_ID: "client", GH_CLIENT_SECRET: "secret",
    GH_APP_PRIVATE_KEY: privateKey.export({ type: keyType, format: "pem" }).trim().replaceAll("\n", "\\n"),
    SESSION_SECRET: crypto.randomBytes(32).toString("hex"), ALLOWED_LOGINS: allowed, CLAIM_TIMEOUT_MS: "1000",
  }).map(([k, v]) => `${k}="${v}"`).join("\n"), { mode: 0o600 });
  const env = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" };
  const common = ["--persist-to", path.join(dir, "state")];
  const migrated = spawnSync(process.execPath, [wrangler, "d1", "migrations", "apply", "DB", "--local", ...common], { cwd: root, env, encoding: "utf8" });
  if (migrated.status !== 0) throw new Error(migrated.stdout + migrated.stderr);
  let output = "";
  const worker = spawn(process.execPath, [wrangler, "dev", "--ip", "127.0.0.1", "--port", String(port), "--env-file", envFile, ...common], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  for (const s of [worker.stdout, worker.stderr]) s.on("data", (d) => { output += d; if (!quiet) process.stdout.write(d); });
  const close = async () => {
    github.close();
    if (worker.exitCode === null) { const gone = new Promise((r) => worker.once("exit", r)); worker.kill("SIGTERM"); await gone; }
    fs.rmSync(dir, { recursive: true, force: true });
  };
  const origin = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i++) {
    if (worker.exitCode !== null) break;
    if (await fetch(`${origin}/healthz`).then((r) => r.ok, () => false)) return { origin, github: github.state, close, output: () => output };
    await new Promise((r) => setTimeout(r, 250));
  }
  await close();
  throw new Error(`wrangler dev did not start\n${output}`);
}

const cookieOf = (res, name) => res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))?.split(";")[0];

// What a phone does after scanning. No cookies are shared with the computer.
export async function approve(origin, link) {
  let res = await fetch(`${link}/go`, { redirect: "manual" });
  for (let i = 0; i < 6 && res.headers.get("location"); i++) res = await fetch(new URL(res.headers.get("location"), origin), { redirect: "manual" });
  return res;
}

export async function openSite(origin) {
  const res = await fetch(origin);
  const html = await res.text();
  return { html, browser: cookieOf(res, "gi_browser"), link: html.match(/href="(http[^"]+\/s\/[a-f0-9]{32})\/go"/)?.[1] };
}

export async function poll(origin, browser) {
  const res = await fetch(`${origin}/poll`, { method: "POST", headers: { origin, cookie: browser } });
  return { ok: (await res.json()).ok, session: cookieOf(res, "gi_session") };
}

if (process.argv[1] === import.meta.filename) {
  const dev = await startDev();
  console.log(`\nOpen ${dev.origin} and choose to authorize on this device (mock GitHub, nothing leaves this machine). Repositories: dev/app, dev/site.`);
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => dev.close().then(() => process.exit(0)));
}
