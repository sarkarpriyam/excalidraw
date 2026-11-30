import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  timingSafeEqual,
} from "crypto";

import type { IncomingMessage, ServerResponse } from "http";

/**
 * Sealed-cookie session.
 *
 * The Google refresh token never reaches the browser in readable form: it is
 * AES-256-GCM sealed into an HttpOnly cookie. The key lives only in the server
 * environment, so a stolen cookie file is useless without it, and no database is
 * needed — which matters on a static-plus-functions deployment.
 *
 * Trade-off, recorded in the ADR: sessions cannot be revoked server-side, only
 * at Google or by expiring the cookie.
 */

export type SessionPayload = {
  refreshToken: string;
  /** Sub (Google account id) when known, for debugging and support. */
  sub?: string;
  createdAt: number;
};

const IV_BYTES = 12;

export const seal = (payload: SessionPayload, key: Buffer): string => {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(payload), "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return [iv, ciphertext, tag]
    .map((part) => part.toString("base64url"))
    .join(".");
};

export const unseal = (sealed: string, key: Buffer): SessionPayload | null => {
  const parts = sealed.split(".");
  if (parts.length !== 3) {
    return null;
  }

  try {
    const [iv, ciphertext, tag] = parts.map((part) =>
      Buffer.from(part, "base64url"),
    );
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8");

    const parsed = JSON.parse(plaintext);
    if (typeof parsed?.refreshToken !== "string") {
      return null;
    }

    return parsed as SessionPayload;
  } catch {
    // bad key, tampered payload, truncated cookie: all mean "no session"
    return null;
  }
};

// ---------------------------------------------------------------------------
// cookies

export type CookieOptions = {
  maxAgeSeconds?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: "Lax" | "Strict" | "None";
  path?: string;
};

export const serializeCookie = (
  name: string,
  value: string,
  options: CookieOptions = {},
): string => {
  const parts = [`${name}=${value}`];

  parts.push(`Path=${options.path ?? "/"}`);
  if (options.maxAgeSeconds !== undefined) {
    parts.push(`Max-Age=${options.maxAgeSeconds}`);
  }
  if (options.httpOnly !== false) {
    parts.push("HttpOnly");
  }
  if (options.secure) {
    parts.push("Secure");
  }
  parts.push(`SameSite=${options.sameSite ?? "Lax"}`);

  return parts.join("; ");
};

export const parseCookies = (
  header: string | undefined,
): Record<string, string> => {
  const cookies: Record<string, string> = {};
  if (!header) {
    return cookies;
  }

  for (const pair of header.split(";")) {
    const index = pair.indexOf("=");
    if (index === -1) {
      continue;
    }
    cookies[pair.slice(0, index).trim()] = decodeURIComponent(
      pair.slice(index + 1).trim(),
    );
  }

  return cookies;
};

export const isSecureRequest = (req: IncomingMessage): boolean =>
  (req.headers["x-forwarded-proto"] as string) === "https" ||
  /^https:/i.test(process.env.DRIVE_APP_ORIGIN ?? "");

export const appendCookie = (res: ServerResponse, cookie: string): void => {
  const existing = res.getHeader("Set-Cookie");
  const list = Array.isArray(existing)
    ? existing.map(String)
    : existing
    ? [String(existing)]
    : [];

  res.setHeader("Set-Cookie", [...list, cookie]);
};

export const clearCookie = (res: ServerResponse, name: string): void => {
  appendCookie(res, serializeCookie(name, "", { maxAgeSeconds: 0 }));
};

/** Constant-time comparison for the CSRF state value. */
export const safeEqual = (a: string, b: string): boolean => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

// ---------------------------------------------------------------------------
// responses

export const sendJson = (
  res: ServerResponse,
  status: number,
  body: unknown,
): void => {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
};

export const sendHtml = (
  res: ServerResponse,
  status: number,
  html: string,
): void => {
  res.statusCode = status;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(html);
};
