import type { IncomingMessage } from "http";

/**
 * Server-side configuration for the Drive auth endpoints.
 *
 * These are deliberately read at request time (not module load) so a missing
 * env var produces a readable error in the response instead of crashing the
 * function before it can explain itself.
 */

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";

export const COOKIE_NAMES = {
  session: "excalidraw_drive_session",
  state: "excalidraw_drive_state",
} as const;

export type DriveAuthConfig = {
  clientId: string;
  clientSecret: string;
  sessionSecret: Buffer;
  /** Absolute origin of the app, used to build the OAuth redirect URI. */
  origin: string;
};

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const requireEnv = (name: string): string => {
  const value = process.env[name];
  if (!value) {
    throw new ConfigError(`Missing ${name} in the server environment`);
  }
  return value;
};

/** Origin of the deployment, derived from the request when not pinned. */
export const requestOrigin = (req: IncomingMessage): string => {
  const pinned = process.env.DRIVE_APP_ORIGIN;
  if (pinned) {
    return pinned.replace(/\/$/, "");
  }

  const proto = (req.headers["x-forwarded-proto"] as string) || "http";
  const host = (req.headers["x-forwarded-host"] as string) || req.headers.host;
  return `${proto}://${host}`;
};

export const redirectUri = (req: IncomingMessage): string =>
  process.env.DRIVE_REDIRECT_URI?.replace(/\/$/, "") ??
  `${requestOrigin(req)}/api/drive/auth/callback`;

export const readConfig = (req: IncomingMessage): DriveAuthConfig => {
  const rawSecret = requireEnv("DRIVE_SESSION_SECRET");
  const sessionSecret = Buffer.from(rawSecret, "base64");

  if (sessionSecret.length !== 32) {
    throw new ConfigError(
      "DRIVE_SESSION_SECRET must be 32 bytes, base64-encoded (openssl rand -base64 32)",
    );
  }

  return {
    clientId: requireEnv("GOOGLE_CLIENT_ID"),
    clientSecret: requireEnv("GOOGLE_CLIENT_SECRET"),
    sessionSecret,
    origin: requestOrigin(req),
  };
};
