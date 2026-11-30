import { COOKIE_NAMES, readConfig } from "./_lib/config.js";
import { parseCookies, sendJson, unseal } from "./_lib/session.js";

import type { IncomingMessage, ServerResponse } from "http";

/**
 * Cheap "is there a session cookie?" probe.
 *
 * Deliberately does not call Google: it only tells the UI whether to show
 * "signed in" on load. A cookie that Google has since revoked is discovered by
 * the first /token call, which returns 401 and flips the UI back.
 */
export default async function handler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  let config;
  try {
    config = readConfig(req);
  } catch (error: any) {
    sendJson(res, 500, { error: "not_configured", message: error.message });
    return;
  }

  const sealed = parseCookies(req.headers.cookie)[COOKIE_NAMES.session];
  const session = sealed ? unseal(sealed, config.sessionSecret) : null;

  sendJson(res, 200, { signedIn: !!session });
}
