import { COOKIE_NAMES, readConfig } from "./_lib/config.js";
import { revokeRefreshToken } from "./_lib/google.js";
import { clearCookie, parseCookies, sendJson, unseal } from "./_lib/session.js";

import type { IncomingMessage, ServerResponse } from "http";

/** Sign out: revoke the grant at Google and drop the session cookie. */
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

  if (session) {
    await revokeRefreshToken(session.refreshToken);
  }

  clearCookie(res, COOKIE_NAMES.session);
  sendJson(res, 200, { signedOut: true });
}
