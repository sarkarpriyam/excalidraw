import { createServer } from "http";

import type { IncomingMessage, ServerResponse } from "http";

/**
 * Runs the `api/drive/*` handlers during `yarn start`.
 *
 * They are NOT mounted as Vite middleware on purpose: Vite's HTML fallback
 * answers document requests (the OAuth popup navigations) before plugin
 * middleware gets a chance, which turned the redirect into `index.html`. Vite's
 * dev proxy runs ahead of the fallback, so the handlers live on a private port
 * and `/api/drive` is proxied there — same code, same origin in the browser.
 */

type Handler = (
  req: IncomingMessage,
  res: ServerResponse,
) => Promise<void> | void;

const ROUTES: Record<string, () => Promise<{ default: Handler }>> = {
  "/auth/start": () => import("../api/drive/auth/start"),
  "/auth/callback": () => import("../api/drive/auth/callback"),
  "/token": () => import("../api/drive/token"),
  "/signout": () => import("../api/drive/signout"),
  "/status": () => import("../api/drive/status"),
};

export const DEV_API_PORT = Number(process.env.DRIVE_DEV_API_PORT ?? 3003);

let server: ReturnType<typeof createServer> | null = null;

const sendJson = (res: ServerResponse, status: number, body: unknown) => {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
};

const listen = async (
  handler: (req: IncomingMessage, res: ServerResponse) => void,
) =>
  new Promise<void>((resolve, reject) => {
    const instance = createServer(handler);
    instance.once("error", reject);
    instance.listen(DEV_API_PORT, "127.0.0.1", () => {
      server = instance;
      resolve();
    });
  });

/**
 * Start (once) the side server that backs `/api/drive` in dev.
 * Server secrets come from `.env.local` through the Vite config.
 */
export const startDevDriveApi = async (
  serverEnv: Record<string, string>,
): Promise<void> => {
  for (const [key, value] of Object.entries(serverEnv)) {
    if (value && !process.env[key]) {
      process.env[key] = value;
    }
  }

  if (server) {
    return;
  }

  await listen(async (req, res) => {
    const url = req.url ?? "/";
    const route = url.split("?")[0];
    const loader = ROUTES[route];

    if (!loader) {
      sendJson(res, 404, { error: "not_found", route });
      return;
    }

    try {
      const { default: handler } = await loader();
      await handler(req, res);
    } catch (error: any) {
      sendJson(res, 500, {
        error: "dev_handler_failed",
        message: error?.message ?? String(error),
      });
    }
  }).catch((error: any) => {
    if (error?.code === "EADDRINUSE") {
      // another dev server already owns the port; reuse it
      return;
    }
    throw error;
  });
};
