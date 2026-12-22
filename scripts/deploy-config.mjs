// Finds or creates the D1 database and the Pages project, and writes the config and secrets files used by the deploy.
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

// Cloudflare adds a suffix to the pages.dev address when the name is taken.
async function pagesOrigin() {
  const base = `https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/pages/projects`;
  const headers = { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, "content-type": "application/json" };
  let res = await fetch(`${base}/github-issue`, { headers });
  if (res.status === 404) res = await fetch(base, { method: "POST", headers, body: JSON.stringify({ name: "github-issue", production_branch: "main" }) });
  const { result, errors } = await res.json();
  if (!result?.subdomain) throw new Error(`could not find or create the Pages project: ${JSON.stringify(errors)}`);
  return `https://${result.subdomain}`;
}

let config = fs.readFileSync("wrangler.jsonc", "utf8");
const fill = (placeholder, value) => {
  if (!config.includes(placeholder)) throw new Error(`${placeholder} not found in wrangler.jsonc`);
  config = config.replace(placeholder, value);
};
fill('"database_id": "local"', `"database_id": "${id}"`);
fill('"REPORT_ORIGIN": ""', `"REPORT_ORIGIN": "${await pagesOrigin()}"`);
fs.writeFileSync("wrangler.deploy.jsonc", config);

const names = ["GH_APP_ID", "GH_APP_SLUG", "GH_CLIENT_ID", "GH_CLIENT_SECRET", "GH_APP_PRIVATE_KEY", "SESSION_SECRET", "ALLOWED_LOGINS"];
const secrets = Object.fromEntries(names.filter((n) => process.env[n]).map((n) => [n, process.env[n]]));
fs.writeFileSync(process.argv[2], JSON.stringify(secrets), { mode: 0o600 });
const missing = names.filter((n) => n !== "ALLOWED_LOGINS" && !secrets[n]);
if (missing.length) console.log(`::warning::Not set yet, the site will show a setup page: ${missing.join(", ")}`);
