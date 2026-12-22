// Finds or creates the D1 database and writes the config and secrets files used by the deploy.
import { spawnSync } from "node:child_process";
import fs from "node:fs";

const wrangler = (...args) => {
  const r = spawnSync("npx", ["wrangler", ...args], { encoding: "utf8" });
  if (r.status !== 0) { console.error(r.stdout, r.stderr); process.exit(1); }
  return r.stdout;
};
const find = () => JSON.parse(wrangler("d1", "list", "--json")).find((d) => d.name === "github-issue")?.uuid;
let id = find();
if (!id) { wrangler("d1", "create", "github-issue"); id = find(); }
if (!id) throw new Error("could not find the D1 database after creating it");

const config = fs.readFileSync("wrangler.jsonc", "utf8");
const filled = config.replace('"database_id": "local"', `"database_id": "${id}"`);
if (filled === config) throw new Error("database_id placeholder not found in wrangler.jsonc");
fs.writeFileSync("wrangler.deploy.jsonc", filled);

const names = ["GH_APP_ID", "GH_APP_SLUG", "GH_CLIENT_ID", "GH_CLIENT_SECRET", "GH_APP_PRIVATE_KEY", "SESSION_SECRET", "ALLOWED_LOGINS"];
const secrets = Object.fromEntries(names.filter((n) => process.env[n]).map((n) => [n, process.env[n]]));
fs.writeFileSync(process.argv[2], JSON.stringify(secrets), { mode: 0o600 });
const missing = names.filter((n) => n !== "ALLOWED_LOGINS" && !secrets[n]);
if (missing.length) console.log(`::warning::Not set yet, the site will show a setup page: ${missing.join(", ")}`);
