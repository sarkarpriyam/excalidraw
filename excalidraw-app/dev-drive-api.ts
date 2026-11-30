import type { IncomingMessage, ServerResponse } from "http";
import type { Plugin } from "vite";

/**
 * Serves the `api/drive/*` handlers during `yarn start`.
 *
 * Vercel runs them as functions in production; Vite has no such thing, so the
 * same modules are mounted as dev middleware. Keeping one implementation means
 * the cookie sealing, CSRF state and token refresh behave identically in both
 * places instead of drifting apart.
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

const readBody = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });

export const devDriveApi = (serverEnv: Record<string, string>): Plugin => ({
  name: "excalidraw-drive-api",
  apply: "serve",
  configureServer(server) {
    // handlers read process.env at request time, exactly like on Vercel
    for (const [key, value] of Object.entries(serverEnv)) {
      if (value && !process.env[key]) {
        process.env[key] = value;
      }
    }

    server.middlewares.use(async (req, res, next) => {
      const url = req.url ?? "/";
      if (!url.startsWith("/api/drive")) {
        next();
        return;
      }

      const route = url.slice("/api/drive".length).split("?")[0];
      const loader = ROUTES[route];

      if (!loader) {
        res.statusCode = 404;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: "not_found" }));
        return;
      }

      try {
        // the handlers are Vercel-style and do not read the body, but drain it
        // so the socket is not left half-read
        if (req.method === "POST") {
          req.resume();
          await readBody(req).catch(() => "");
        }
        const { default: handler } = await loader();
        await handler(req, res);
      } catch (error: any) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            error: "dev_handler_failed",
            message: error?.message ?? String(error),
          }),
        );
      }
    });
  },
});
