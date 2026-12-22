import type { Env } from "./env.ts";

export interface Session { uid: number; login: string; token: string; exp: number }

const encoder = new TextEncoder();
const toB64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function key(env: Env): Promise<CryptoKey> {
  if (env.SESSION_SECRET.length < 32) throw new Error("SESSION_SECRET must be at least 32 characters");
  const raw = await crypto.subtle.digest("SHA-256", encoder.encode(env.SESSION_SECRET));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

// The cookie is encrypted: it carries the user's GitHub token, which is never stored in the database.
export async function seal(env: Env, value: Session): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await key(env), encoder.encode(JSON.stringify(value)));
  return `${toB64(iv)}.${toB64(new Uint8Array(data))}`;
}

export const isAllowed = (env: Env, login: string) =>
  env.ALLOWED_LOGINS.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean).includes(login.toLowerCase());

export async function open(env: Env, value: string | undefined): Promise<Session | null> {
  const [iv, data] = (value ?? "").split(".");
  if (!iv || !data) return null;
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(iv) }, await key(env), fromB64(data));
    const session = JSON.parse(new TextDecoder().decode(plain)) as Session;
    // Checked on every request, so removing a login takes effect at once.
    return session.exp > Date.now() && isAllowed(env, session.login) ? session : null;
  } catch {
    return null;
  }
}

export function getCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

export const setCookie = (req: Request, name: string, value: string, maxAge: number) =>
  `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${new URL(req.url).protocol === "https:" ? "; Secure" : ""}`;
