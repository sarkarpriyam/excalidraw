import { randomBytes } from "crypto";

import { COOKIE_NAMES, readConfig } from "../_lib/config.js";
import { buildAuthUrl } from "../_lib/google.js";
import {
  appendCookie,
  isSecureRequest,
  parseCookies,
  serializeCookie,
  sendHtml,
} from "../_lib/session.js";

import type { IncomingMessage, ServerResponse } from "http";

const STATE_MAX_AGE_SECONDS = 600;

/**
 * Start the OAuth dance.
 *
 * Opened as a popup so the editor keeps its scene and URL (a collaboration room
 * hash would be lost by a full redirect). Falls back to a normal redirect when
 * `mode=redirect`, which the client uses if the popup was blocked.
 */
export default async function handler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  let config;
  try {
    config = readConfig(req);
  } catch (error: any) {
    sendHtml(
      res,
      500,
      `<h1>Drive sign-in is not configured</h1><p>${error.message}</p>`,
    );
    return;
  }

  const url = new URL(req.url ?? "/", config.origin);
  const mode =
    url.searchParams.get("mode") === "redirect" ? "redirect" : "popup";
  const state = randomBytes(24).toString("base64url");

  appendCookie(
    res,
    serializeCookie(
      COOKIE_NAMES.state,
      Buffer.from(JSON.stringify({ state, mode })).toString("base64url"),
      {
        maxAgeSeconds: STATE_MAX_AGE_SECONDS,
        secure: isSecureRequest(req),
      },
    ),
  );

  res.statusCode = 302;
  res.setHeader("Cache-Control", "no-store");
  res.setHeader(
    "Location",
    buildAuthUrl({
      req,
      state,
      loginHint: url.searchParams.get("loginHint") ?? undefined,
    }),
  );
  res.end();
}

/** Exported for the CSRF test. */
export const __parseStateCookie = (header: string | undefined) => {
  const raw = parseCookies(header)[COOKIE_NAMES.state];
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as {
      state: string;
      mode: "popup" | "redirect";
    };
  } catch {
    return null;
  }
};
