import { DRIVE_SCOPE, redirectUri } from "./config.js";

import type { IncomingMessage } from "http";

const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";

export type TokenResponse = {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  scope?: string;
  id_token?: string;
  token_type: string;
};

export type GoogleError = {
  error: string;
  error_description?: string;
};

/**
 * Authorization URL for the code flow.
 *
 * `access_type=offline` + `prompt=consent` are what make Google return a refresh
 * token; without them the second sign-in silently omits it and the session dies
 * an hour later.
 */
export const buildAuthUrl = (args: {
  req: IncomingMessage;
  state: string;
  loginHint?: string;
}): string => {
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID ?? "",
    redirect_uri: redirectUri(args.req),
    response_type: "code",
    scope: DRIVE_SCOPE,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state: args.state,
  });

  if (args.loginHint) {
    params.set("login_hint", args.loginHint);
  }

  return `${AUTH_ENDPOINT}?${params.toString()}`;
};

const postForm = async (
  url: string,
  body: Record<string, string>,
): Promise<Response> =>
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  });

/** Exchange a one-time authorization code for tokens. */
export const exchangeCode = async (args: {
  req: IncomingMessage;
  code: string;
}): Promise<TokenResponse> => {
  const response = await postForm(TOKEN_ENDPOINT, {
    code: args.code,
    client_id: process.env.GOOGLE_CLIENT_ID ?? "",
    client_secret: process.env.GOOGLE_CLIENT_SECRET ?? "",
    redirect_uri: redirectUri(args.req),
    grant_type: "authorization_code",
  });

  const payload = await response.json();

  if (!response.ok || !payload?.access_token) {
    const error = payload as GoogleError;
    throw new Error(
      error.error_description ||
        error.error ||
        "Google rejected the code exchange",
    );
  }

  return payload as TokenResponse;
};

/** Mint a fresh access token from the stored refresh token. */
export const refreshAccessToken = async (
  refreshToken: string,
): Promise<TokenResponse> => {
  const response = await postForm(TOKEN_ENDPOINT, {
    refresh_token: refreshToken,
    client_id: process.env.GOOGLE_CLIENT_ID ?? "",
    client_secret: process.env.GOOGLE_CLIENT_SECRET ?? "",
    grant_type: "refresh_token",
  });

  const payload = await response.json();

  if (!response.ok || !payload?.access_token) {
    const error = payload as GoogleError;
    const failure = new Error(
      error.error_description ||
        error.error ||
        "Could not refresh the Drive token",
    );
    (failure as Error & { code?: string }).code = error.error;
    throw failure;
  }

  return payload as TokenResponse;
};

/** Best effort: revoke the grant at Google so sign-out really signs out. */
export const revokeRefreshToken = async (
  refreshToken: string,
): Promise<void> => {
  try {
    await postForm(REVOKE_ENDPOINT, { token: refreshToken });
  } catch {
    // revoking is a courtesy; a failure must not block sign-out
  }
};
