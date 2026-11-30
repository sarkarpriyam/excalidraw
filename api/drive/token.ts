import { COOKIE_NAMES, readConfig } from "./_lib/config.js";
import { refreshAccessToken } from "./_lib/google.js";
import { clearCookie, parseCookies, sendJson, unseal } from "./_lib/session.js";

import type { IncomingMessage, ServerResponse } from "http";

/**
 * Mint a short-lived access token from the sealed refresh-token session.
 *
 * The browser calls this on load and whenever the cached token is about to
 * expire, which is why reloading the page no longer means signing in again.
 */
export default async function handler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    sendJson(res, 405, { error: "method_not_allowed" });
    return;
  }

  let config;
  try {
    config = readConfig(req);
  } catch (error: any) {
    sendJson(res, 500, { error: "not_configured", message: error.message });
    return;
  }

  const sealed = parseCookies(req.headers.cookie)[COOKIE_NAMES.session];
  const session = sealed ? unseal(sealed, config.sessionSecret) : null;

  if (!session) {
    sendJson(res, 401, { error: "signed_out" });
    return;
  }

  try {
    const tokens = await refreshAccessToken(session.refreshToken);
    sendJson(res, 200, {
      accessToken: tokens.access_token,
      expiresAt: Date.now() + tokens.expires_in * 1000,
    });
  } catch (error: any) {
    // A revoked or expired grant can never recover: drop the cookie so the UI
    // can show "signed out" instead of retrying forever.
    if (error?.code === "invalid_grant") {
      clearCookie(res, COOKIE_NAMES.session);
      sendJson(res, 401, { error: "signed_out" });
      return;
    }

    sendJson(res, 502, {
      error: "refresh_failed",
      message: error?.message ?? "Could not reach Google",
    });
  }
}
