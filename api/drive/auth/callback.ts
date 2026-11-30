import { COOKIE_NAMES, readConfig } from "../_lib/config.js";
import { exchangeCode } from "../_lib/google.js";
import {
  appendCookie,
  clearCookie,
  isSecureRequest,
  parseCookies,
  safeEqual,
  seal,
  serializeCookie,
  sendHtml,
} from "../_lib/session.js";

import type { IncomingMessage, ServerResponse } from "http";

const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 60; // 60 days

const page = (args: {
  ok: boolean;
  origin: string;
  message: string;
}): string => `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${args.ok ? "Signed in" : "Sign-in failed"}</title>
    <style>
      body { font-family: system-ui, sans-serif; margin: 2rem; color: #1b1b1f; }
      p { max-width: 32rem; }
    </style>
  </head>
  <body>
    <h1>${args.ok ? "Signed in to Google Drive" : "Sign-in failed"}</h1>
    <p>${args.message}</p>
    <script>
      (function () {
        try {
          if (window.opener) {
            window.opener.postMessage(
              { type: "excalidraw-drive-auth", ok: ${args.ok} },
              ${JSON.stringify(args.origin)},
            );
          }
        } catch (error) {}
        if (window.opener) {
          window.close();
        }
      })();
    </script>
  </body>
</html>`;

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  let config;
  try {
    config = readConfig(req);
  } catch (error: any) {
    sendHtml(res, 500, page({ ok: false, origin: "", message: error.message }));
    return;
  }

  const url = new URL(req.url ?? "/", config.origin);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state") ?? "";
  const denied = url.searchParams.get("error");

  const rawState = parseCookies(req.headers.cookie)[COOKIE_NAMES.state];
  let expectedState = "";
  try {
    expectedState =
      (
        JSON.parse(
          Buffer.from(rawState ?? "", "base64url").toString("utf8"),
        ) as { state?: string }
      ).state ?? "";
  } catch {
    expectedState = "";
  }

  clearCookie(res, COOKIE_NAMES.state);

  if (denied) {
    sendHtml(
      res,
      400,
      page({
        ok: false,
        origin: config.origin,
        message: `Google refused the request (${denied}).`,
      }),
    );
    return;
  }

  if (!code || !expectedState || !safeEqual(state, expectedState)) {
    sendHtml(
      res,
      400,
      page({
        ok: false,
        origin: config.origin,
        message:
          "The sign-in response did not match this browser session. Start again from the app.",
      }),
    );
    return;
  }

  try {
    const tokens = await exchangeCode({ req, code });

    if (!tokens.refresh_token) {
      sendHtml(
        res,
        502,
        page({
          ok: false,
          origin: config.origin,
          message:
            "Google did not return a refresh token. Remove the app's access at myaccount.google.com/permissions and try again.",
        }),
      );
      return;
    }

    appendCookie(
      res,
      serializeCookie(
        COOKIE_NAMES.session,
        seal(
          { refreshToken: tokens.refresh_token, createdAt: Date.now() },
          config.sessionSecret,
        ),
        {
          maxAgeSeconds: SESSION_MAX_AGE_SECONDS,
          secure: isSecureRequest(req),
        },
      ),
    );

    sendHtml(
      res,
      200,
      page({
        ok: true,
        origin: config.origin,
        message: "You can close this window and keep drawing.",
      }),
    );
  } catch (error: any) {
    sendHtml(
      res,
      502,
      page({
        ok: false,
        origin: config.origin,
        message: error?.message ?? "Google rejected the sign-in.",
      }),
    );
  }
}
