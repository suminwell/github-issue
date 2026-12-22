import type { Env } from "./env.ts";

export class GitHubError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

const b64url = (data: ArrayBuffer | Uint8Array | string): string => {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data as ArrayBuffer);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

function derLength(n: number): number[] {
  if (n < 128) return [n];
  const out: number[] = [];
  for (let v = n; v > 0; v >>= 8) out.unshift(v & 255);
  return [0x80 | out.length, ...out];
}

// GitHub hands out PKCS#1 keys, WebCrypto only imports PKCS#8, so wrap when needed.
export function pemToPkcs8(pem: string): Uint8Array {
  const normalized = pem.replace(/\\n/g, "\n");
  const der = Uint8Array.from(atob(normalized.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "")), (c) => c.charCodeAt(0));
  if (!normalized.includes("BEGIN RSA PRIVATE KEY")) return der;
  const rsaAlgorithm = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];
  const head = [0x02, 0x01, 0x00, ...rsaAlgorithm, 0x04, ...derLength(der.length)];
  return Uint8Array.from([0x30, ...derLength(head.length + der.length), ...head, ...der]);
}

async function appJwt(env: Env): Promise<string> {
  const key = await crypto.subtle.importKey("pkcs8", pemToPkcs8(env.GH_APP_PRIVATE_KEY), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(JSON.stringify({ iat: now - 60, exp: now + 540, iss: env.GH_APP_ID }))}`;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
  return `${unsigned}.${b64url(signature)}`;
}

async function api<T>(env: Env, token: string, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(env.GITHUB_API_URL + path, {
    method,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "user-agent": "github-issue",
      "x-github-api-version": "2022-11-28",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const detail = await res.json<{ message?: string }>().catch(() => ({ message: "" }));
    throw new GitHubError(res.status, `${method} ${path}: ${res.status} ${detail.message ?? ""}`);
  }
  return res.json<T>();
}

const tokens = new Map<string, { token: string; until: number }>();

// Token limited to one repository and to issues.
async function repoToken(env: Env, installationId: number, repo: string): Promise<string> {
  const key = `${installationId}:${repo}`;
  const cached = tokens.get(key);
  if (cached && cached.until > Date.now()) return cached.token;
  const { token } = await api<{ token: string }>(env, await appJwt(env), "POST", `/app/installations/${installationId}/access_tokens`, {
    repositories: [repo.split("/")[1]], permissions: { issues: "write" },
  }).catch((e) => {
    // Not a missing issue: the app was uninstalled or lost access to the repository.
    throw new GitHubError(502, `no access to ${repo}: ${e instanceof Error ? e.message : e}`);
  });
  tokens.set(key, { token, until: Date.now() + 50 * 60_000 });
  return token;
}

export interface Issue {
  number: number;
  state: "open" | "closed";
  state_reason: string | null;
  body: string | null;
  labels: ({ name: string } | string)[];
}

export interface IssueInput { title?: string; body?: string; labels?: string[]; state?: "open" }

export function issues(env: Env, installationId: number, repo: string) {
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    try {
      return await api<T>(env, await repoToken(env, installationId, repo), method, `/repos/${repo}/issues${path}`, body);
    } catch (e) {
      // Permissions may have changed: do not keep using this token.
      if (e instanceof GitHubError && [401, 403].includes(e.status)) tokens.delete(`${installationId}:${repo}`);
      throw e;
    }
  };
  return {
    create: (input: IssueInput) => call<Issue>("POST", "", input),
    // Newest first, touched since the given time.
    recent: (since: number, page: number) =>
      call<Issue[]>("GET", `?state=all&sort=created&direction=desc&per_page=100&page=${page}&since=${new Date(since).toISOString()}`),
    get: (n: number) => call<Issue>("GET", `/${n}`),
    update: (n: number, input: IssueInput) => call<Issue>("PATCH", `/${n}`, input),
  };
}

export async function exchangeCode(env: Env, code: string, redirectUri: string): Promise<string> {
  const res = await fetch(`${env.GITHUB_WEB_URL}/login/oauth/access_token`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json", "user-agent": "github-issue" },
    body: JSON.stringify({ client_id: env.GH_CLIENT_ID, client_secret: env.GH_CLIENT_SECRET, code, redirect_uri: redirectUri }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json<{ access_token?: string; error?: string }>();
  if (!data.access_token) throw new GitHubError(res.status, `OAuth failed: ${data.error ?? res.status}`);
  return data.access_token;
}

export const getUser = (env: Env, token: string) => api<{ id: number; login: string }>(env, token, "GET", "/user");

export const hasInstallation = async (env: Env, token: string) =>
  (await api<{ total_count: number }>(env, token, "GET", "/user/installations?per_page=1")).total_count > 0;

const access = new Map<string, { installationId: number | null; until: number }>();

// The app's installation on this repository, or null when it is missing or the user cannot write there.
// Without the user check, anyone could open issues in every repository the app is installed on.
export async function repoAccess(env: Env, user: { id: number; login: string }, repo: string): Promise<number | null> {
  const key = `${user.id}:${repo}`;
  const cached = access.get(key);
  if (cached && cached.until > Date.now()) return cached.installationId;
  const missing = (e: unknown) => {
    if (e instanceof GitHubError && e.status === 404) return null;
    throw e;
  };
  let installationId: number | null = null;
  const installation = await api<{ id: number; suspended_at?: string | null }>(env, await appJwt(env), "GET", `/repos/${repo}/installation`).catch(missing);
  if (installation && !installation.suspended_at) {
    const found = await api<{ permission: string; user: { id: number } | null }>(
      env, await repoToken(env, installation.id, repo), "GET", `/repos/${repo}/collaborators/${user.login}/permission`).catch(missing);
    // Compare ids: a login can be given up and taken by someone else.
    if (found?.user?.id === user.id && ["admin", "write"].includes(found.permission)) installationId = installation.id;
  }
  if (access.size > 5000) access.clear();
  access.set(key, { installationId, until: Date.now() + (installationId === null ? 30_000 : 600_000) });
  return installationId;
}
