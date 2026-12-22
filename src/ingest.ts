import type { Env, User } from "./env.ts";
import { GitHubError, issues, repoAccess } from "./github.ts";
import {
  addVariant, fingerprint, hasMarker, MAX_BODY_BYTES, parseReport, reachesMilestone, renderBody, renderTitle,
  replaceStats, ReportError, type Report, type Variants,
} from "./report.ts";
import { isAllowed } from "./session.ts";

interface Group {
  issue_number: number | null;
  count: number;
  variants: string;
  first_seen: number;
  claimed_at: number;
}

export type Outcome = "denied" | "created" | "counted" | "reopened" | "duplicate" | "pending" | "limited";

const DAY = 86_400_000;
// New issues per user and repository in a rolling day. Known problems are still counted.
export const DAILY_LIMIT = 50;
// Longer than the 15 s limit of a request to GitHub.
const CLAIM_TIMEOUT = 60_000;
const SEEN_DAYS = 60;
const NO_VARIANTS: Variants = { versions: [], environments: [] };

const reply = (status: number, body: unknown, extra: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { "access-control-allow-origin": "*", "cache-control": "no-store", ...extra } });

export const preflight = () => new Response(null, {
  status: 204,
  headers: {
    "access-control-allow-origin": "*", "access-control-allow-methods": "POST",
    "access-control-allow-headers": "content-type", "access-control-max-age": "86400",
  },
});

async function readLimited(req: Request): Promise<string> {
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) throw new ReportError("too large");
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (req.body) {
    for await (const chunk of req.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      if (size > MAX_BODY_BYTES) throw new ReportError("too large");
      chunks.push(chunk);
    }
  }
  return new TextDecoder().decode(await new Blob(chunks).arrayBuffer());
}

export async function handleReport(req: Request, env: Env, publicKey: string): Promise<Response> {
  const ip = req.headers.get("cf-connecting-ip") ?? "local";
  if (!(await env.REPORT_LIMIT.limit({ key: `${publicKey}:${ip}` })).success) {
    return reply(429, { error: "rate limited" }, { "retry-after": "60" });
  }
  const user = await env.DB.prepare("SELECT id, login, public_key FROM users WHERE public_key = ?").bind(publicKey).first<User>();
  if (!user || !isAllowed(env, user.login)) return reply(404, { error: "unknown endpoint" });

  let report: Report;
  try {
    report = parseReport(JSON.parse(await readLimited(req)));
  } catch (e) {
    if (e instanceof ReportError) return reply(e.message === "too large" ? 413 : 400, { error: e.message });
    return reply(400, { error: "body must be valid JSON" });
  }
  try {
    const result = await submit(env, user, report);
    if (result.outcome === "denied") return reply(403, { error: `no access to ${report.repo}: install the GitHub App on it, with an account that can write to it` });
    if (result.outcome === "limited") return reply(429, { error: "daily limit of new issues reached" }, { "retry-after": "3600" });
    // Not stored: the client keeps the report and sends it again.
    if (result.outcome === "pending") return reply(503, { error: "the issue is still being created, retry later" }, { "retry-after": "90" });
    // The issue number is left out: the caller may not have access to the repository.
    return reply(result.outcome === "created" ? 201 : 200, { status: result.outcome, fingerprint: result.fingerprint });
  } catch (e) {
    console.error("report failed", user.id, report.repo, e instanceof Error ? e.message : e);
    return reply(502, { error: "could not reach GitHub, retry later" }, { "retry-after": "300" });
  }
}

export async function submit(env: Env, user: User, report: Report): Promise<{ outcome: Outcome; fingerprint: string }> {
  const fp = await fingerprint(report);
  const done = (outcome: Outcome) => ({ outcome, fingerprint: fp });
  // The repository comes from the caller, so check it against the endpoint's owner every time.
  const installationId = await repoAccess(env, user, report.repo);
  if (installationId === null) return done("denied");
  const { repo } = report;
  const api = issues(env, installationId, repo);
  const now = Date.now();

  // Sent again because the phone never got our answer.
  const seen = async () => report.reportId !== undefined
    && (await env.DB.prepare("SELECT 1 FROM seen_reports WHERE repo = ? AND report_id = ?").bind(repo, report.reportId).first()) !== null;
  if (await seen()) return done("duplicate");

  const find = () => env.DB.prepare("SELECT issue_number, count, variants, first_seen, claimed_at FROM report_groups WHERE repo = ? AND fingerprint = ?").bind(repo, fp).first<Group>();
  let group = await find();
  let mine = false;
  if (!group) {
    const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM report_groups WHERE repo = ? AND first_seen > ?").bind(repo, now - DAY).first<{ n: number }>();
    if ((recent?.n ?? 0) >= DAILY_LIMIT) return done("limited");
    // The primary key decides which of several simultaneous reports opens the issue.
    // The count starts at 0: a report is counted once it is completely handled.
    const claim = await env.DB.prepare(
      "INSERT INTO report_groups (repo, fingerprint, owner_id, title, count, variants, first_seen, last_seen, claimed_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
    ).bind(repo, fp, user.id, report.title, JSON.stringify(NO_VARIANTS), now, now, now).run();
    mine = claim.meta.changes === 1;
    group = await find();
  } else if (group.issue_number === null && group.claimed_at < now - Number(env.CLAIM_TIMEOUT_MS ?? CLAIM_TIMEOUT)) {
    // The earlier attempt ended without an answer from GitHub. It may still have created the issue.
    mine = (await env.DB.prepare("UPDATE report_groups SET claimed_at = ? WHERE repo = ? AND fingerprint = ? AND issue_number IS NULL AND claimed_at = ?")
      .bind(now, repo, fp, group.claimed_at).run()).meta.changes === 1;
    const lost = mine ? await findLost(api, fp, group.claimed_at) : null;
    if (lost !== null) {
      await setIssue(env, repo, fp, lost);
      group.issue_number = lost;
      mine = false;
    }
  }
  if (group && mine) {
    await createIssue(env, api, report, fp, group, now);
    return done("created");
  }
  // Another request is creating the issue right now.
  if (group?.issue_number === null) {
    for (let i = 0; i < 10 && group && group.issue_number === null; i++) {
      await new Promise((r) => setTimeout(r, 500));
      group = await find();
    }
    if (await seen()) return done("duplicate");
  }
  if (!group || group.issue_number === null) return done("pending");

  const { variants, newVersion, changed } = addVariant(JSON.parse(group.variants) as Variants, report);
  const count = group.count + report.count;
  let outcome: Outcome = "counted";
  if (changed || reachesMilestone(group.count, count)) {
    try {
      const issue = await api.get(group.issue_number);
      const body = replaceStats(issue.body ?? "", { count, firstSeen: group.first_seen, lastSeen: now, variants });
      // Old versions keep reporting a bug after it is fixed. Only a version not seen before is a regression.
      if (issue.state === "closed" && newVersion && !["not_planned", "duplicate"].includes(issue.state_reason ?? "")) {
        const labels = issue.labels.map((l) => (typeof l === "string" ? l : l.name));
        await api.update(group.issue_number, { body, state: "open", labels: [...new Set([...labels, "regression"])] });
        outcome = "reopened";
      } else {
        await api.update(group.issue_number, { body });
      }
    } catch (e) {
      // Someone deleted or moved the issue: keep counting, do not open it again.
      if (!(e instanceof GitHubError && [404, 410].includes(e.status))) throw e;
    }
  }
  await record(env, report, fp, now, changed ? variants : null);
  return done(outcome);
}

// Counts a report and remembers its id in one transaction. An id already remembered is not counted.
async function record(env: Env, report: Report, fp: string, now: number, variants: Variants | null): Promise<void> {
  const { repo, reportId } = report;
  const update = (condition: string) => env.DB.prepare(
    `UPDATE report_groups SET count = count + ?, last_seen = ?, variants = COALESCE(?, variants) WHERE repo = ? AND fingerprint = ?${condition}`,
  ).bind(report.count, now, variants && JSON.stringify(variants), repo, fp);
  if (!reportId) { await update("").run(); return; }
  await env.DB.batch([
    env.DB.prepare("INSERT INTO seen_reports (repo, report_id, seen_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING").bind(repo, reportId, now),
    update(" AND changes() = 1"),
  ]);
}

const setIssue = (env: Env, repo: string, fp: string, issue: number) =>
  env.DB.prepare("UPDATE report_groups SET issue_number = ? WHERE repo = ? AND fingerprint = ?").bind(issue, repo, fp).run();

// Looks for an issue that GitHub created although its answer never reached us.
async function findLost(api: ReturnType<typeof issues>, fp: string, claimedAt: number): Promise<number | null> {
  for (let page = 1; page <= 3; page++) {
    const list = await api.recent(claimedAt - 60_000, page);
    const found = list.find((issue) => hasMarker(issue.body, fp));
    if (found) return found.number;
    if (list.length < 100) break;
  }
  return null;
}

async function createIssue(env: Env, api: ReturnType<typeof issues>, report: Report, fp: string, group: Group, now: number): Promise<void> {
  const { variants } = addVariant(NO_VARIANTS, report);
  let number: number;
  try {
    ({ number } = await api.create({
      title: renderTitle(report),
      body: renderBody(report, fp, { count: group.count + report.count, firstSeen: group.first_seen, lastSeen: now, variants }),
      labels: report.labels,
    }));
  } catch (e) {
    // GitHub refused, so there is no issue: release the claim. On a timeout or a server error the issue may
    // exist, so keep the claim. The next attempt looks for the issue before creating one.
    if (e instanceof GitHubError && e.status >= 400 && e.status < 500) {
      await env.DB.prepare("DELETE FROM report_groups WHERE repo = ? AND fingerprint = ? AND issue_number IS NULL").bind(report.repo, fp).run();
    }
    throw e;
  }
  await setIssue(env, report.repo, fp, number);
  await record(env, report, fp, now, variants);
  await env.DB.prepare("DELETE FROM seen_reports WHERE seen_at < ?").bind(now - SEEN_DAYS * DAY).run();
}
