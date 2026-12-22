import type { Env, Project } from "./env.ts";
import { GitHubError, issues } from "./github.ts";
import {
  addVariant, fingerprint, isMilestone, MAX_BODY_BYTES, parseReport, renderBody, renderTitle,
  replaceStats, ReportError, type Report, type Variants,
} from "./report.ts";

interface Group {
  issue_number: number | null;
  count: number;
  variants: string;
  first_seen: number;
  claimed_at: number;
}

export type Outcome = "created" | "counted" | "reopened" | "pending" | "limited";

const DAY = 86_400_000;
const CLAIM_TIMEOUT = 60_000;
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
  const project = await env.DB.prepare("SELECT * FROM projects WHERE public_key = ?").bind(publicKey).first<Project>();
  if (!project) return reply(404, { error: "unknown project key" });
  if (!project.enabled) return reply(403, { error: "project is disabled" });

  let report: Report;
  try {
    report = parseReport(JSON.parse(await readLimited(req)));
  } catch (e) {
    if (e instanceof ReportError) return reply(e.message === "too large" ? 413 : 400, { error: e.message });
    return reply(400, { error: "body must be valid JSON" });
  }
  try {
    const result = await submit(env, project, report);
    if (result.outcome === "limited") return reply(429, { error: "daily limit of new issues reached" }, { "retry-after": "3600" });
    // The issue number is left out: the caller may not have access to the repository.
    return reply(result.outcome === "created" ? 201 : 200, { status: result.outcome, fingerprint: result.fingerprint });
  } catch (e) {
    console.error("report failed", project.id, e instanceof Error ? e.message : e);
    return reply(502, { error: "could not reach GitHub, retry later" }, { "retry-after": "300" });
  }
}

export async function submit(env: Env, project: Project, report: Report): Promise<{ outcome: Outcome; fingerprint: string; issue?: number }> {
  const fp = await fingerprint(report);
  const now = Date.now();
  const find = () => env.DB.prepare("SELECT issue_number, count, variants, first_seen, claimed_at FROM report_groups WHERE project_id = ? AND fingerprint = ?")
    .bind(project.id, fp).first<Group>();

  let group = await find();
  if (!group) {
    const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM report_groups WHERE project_id = ? AND first_seen > ?")
      .bind(project.id, now - DAY).first<{ n: number }>();
    if ((recent?.n ?? 0) >= project.daily_limit) return { outcome: "limited", fingerprint: fp };
    // The primary key decides which of several simultaneous reports opens the issue.
    const claim = await env.DB.prepare(
      "INSERT INTO report_groups (project_id, fingerprint, title, variants, first_seen, last_seen, claimed_at, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
    ).bind(project.id, fp, report.title, JSON.stringify(addVariant(NO_VARIANTS, report).variants), now, now, now, now).run();
    if (claim.meta.changes === 1) return createIssue(env, project, report, fp, now, now, 1);
    group = await find();
    if (!group) return { outcome: "pending", fingerprint: fp };
  }

  if (group.issue_number === null) {
    // Another request is creating the issue. Take over only if it died.
    const takeover = group.claimed_at < now - CLAIM_TIMEOUT && (await env.DB.prepare(
      "UPDATE report_groups SET claimed_at = ?, count = count + 1, last_seen = ? WHERE project_id = ? AND fingerprint = ? AND issue_number IS NULL AND claimed_at = ?",
    ).bind(now, now, project.id, fp, group.claimed_at).run()).meta.changes === 1;
    if (takeover) return createIssue(env, project, report, fp, group.first_seen, now, group.count + 1);
    await count(env, project.id, fp, now);
    return { outcome: "pending", fingerprint: fp };
  }

  const { variants, newVersion, changed } = addVariant(JSON.parse(group.variants) as Variants, report);
  let outcome: Outcome = "counted";
  if (changed || isMilestone(group.count + 1)) {
    const api = issues(env, project.installation_id, project.repo);
    try {
      const issue = await api.get(group.issue_number);
      const body = replaceStats(issue.body ?? "", { count: group.count + 1, firstSeen: group.first_seen, lastSeen: now, variants });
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
    await env.DB.prepare("UPDATE report_groups SET count = count + 1, last_seen = ?, synced_at = ?, variants = ? WHERE project_id = ? AND fingerprint = ?")
      .bind(now, now, JSON.stringify(variants), project.id, fp).run();
  } else {
    await count(env, project.id, fp, now);
  }
  return { outcome, fingerprint: fp, issue: group.issue_number };
}

const count = (env: Env, projectId: string, fp: string, now: number) =>
  env.DB.prepare("UPDATE report_groups SET count = count + 1, last_seen = ? WHERE project_id = ? AND fingerprint = ?").bind(now, projectId, fp).run();

async function createIssue(env: Env, project: Project, report: Report, fp: string, firstSeen: number, now: number, n: number) {
  try {
    const issue = await issues(env, project.installation_id, project.repo).create({
      title: renderTitle(project.title_template, report),
      body: renderBody(report, fp, { count: n, firstSeen, lastSeen: now, variants: addVariant(NO_VARIANTS, report).variants }),
      labels: JSON.parse(project.labels) as string[],
    });
    await env.DB.prepare("UPDATE report_groups SET issue_number = ? WHERE project_id = ? AND fingerprint = ?").bind(issue.number, project.id, fp).run();
    return { outcome: "created" as const, fingerprint: fp, issue: issue.number };
  } catch (e) {
    // Release the claim so that a retry can create the issue.
    await env.DB.prepare("DELETE FROM report_groups WHERE project_id = ? AND fingerprint = ? AND issue_number IS NULL").bind(project.id, fp).run();
    throw e;
  }
}
