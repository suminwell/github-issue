import type { Env } from "./env.ts";

const encoder = new TextEncoder();
const toB64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const toHex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

export const randomId = (bytes: number) => toHex(crypto.getRandomValues(new Uint8Array(bytes)));

export async function hashId(secret: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(secret))).slice(0, 16));
}

async function key(env: Env): Promise<CryptoKey> {
  if (env.SESSION_SECRET.length < 32) throw new Error("SESSION_SECRET must be at least 32 characters");
  const raw = await crypto.subtle.digest("SHA-256", encoder.encode(env.SESSION_SECRET));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

// Encrypted and authenticated. `kind` stops a value made for one purpose from being used for another.
export async function seal(env: Env, kind: "session" | "state", data: string | number, seconds: number): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = encoder.encode(JSON.stringify({ data, exp: Date.now() + seconds * 1000 }));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(kind) }, await key(env), plain);
  return `${toB64(iv)}.${toB64(new Uint8Array(sealed))}`;
}

export async function unseal<T extends string | number>(env: Env, kind: "session" | "state", value: string | null | undefined): Promise<T | null> {
  const [iv, sealed] = (value ?? "").split(".");
  if (!iv || !sealed) return null;
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(iv), additionalData: encoder.encode(kind) }, await key(env), fromB64(sealed));
    const { data, exp } = JSON.parse(new TextDecoder().decode(plain)) as { data: T; exp: number };
    return exp > Date.now() ? data : null;
  } catch {
    return null;
  }
}

export function isAllowed(env: Env, login: string): boolean {
  const list = (env.ALLOWED_LOGINS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return list.length === 0 || list.includes(login.toLowerCase());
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
