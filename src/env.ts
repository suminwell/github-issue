export interface Env {
  DB: D1Database;
  REPORT_LIMIT: { limit(options: { key: string }): Promise<{ success: boolean }> };
  GITHUB_API_URL: string;
  GITHUB_WEB_URL: string;
  GH_APP_ID: string;
  GH_APP_SLUG: string;
  GH_CLIENT_ID: string;
  GH_CLIENT_SECRET: string;
  GH_APP_PRIVATE_KEY: string;
  SESSION_SECRET: string;
  ALLOWED_LOGINS: string;
}

const REQUIRED = [
  "GH_APP_ID", "GH_APP_SLUG", "GH_CLIENT_ID", "GH_CLIENT_SECRET",
  "GH_APP_PRIVATE_KEY", "SESSION_SECRET", "ALLOWED_LOGINS",
] as const;

export const missingConfig = (env: Env): string[] => REQUIRED.filter((k) => !env[k]);

export interface Project {
  id: string;
  public_key: string;
  owner_id: number;
  name: string;
  repo: string;
  installation_id: number;
  title_template: string;
  labels: string;
  daily_limit: number;
  enabled: number;
  created_at: number;
}
