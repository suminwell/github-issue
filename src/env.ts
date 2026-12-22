export interface Env {
  DB: D1Database;
  REPORT_LIMIT: { limit(options: { key: string }): Promise<{ success: boolean }> };
  GITHUB_API_URL: string;
  GITHUB_WEB_URL: string;
  REPORT_ORIGIN?: string; // address shown for reports, if it is not the website's own
  GH_APP_ID: string;
  GH_APP_SLUG: string;
  GH_CLIENT_ID: string;
  GH_CLIENT_SECRET: string;
  GH_APP_PRIVATE_KEY: string;
  SESSION_SECRET: string;
  CLAIM_TIMEOUT_MS?: string; // shortened by tests
  ALLOWED_LOGINS?: string; // empty: everyone
}

const REQUIRED = [
  "GH_APP_ID", "GH_APP_SLUG", "GH_CLIENT_ID", "GH_CLIENT_SECRET",
  "GH_APP_PRIVATE_KEY", "SESSION_SECRET",
] as const;

export const missingConfig = (env: Env): string[] => REQUIRED.filter((k) => !env[k]);

export interface User {
  id: number;
  login: string;
  public_key: string;
}
