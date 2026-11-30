/**
 * Google Drive auth for the browser.
 *
 * The browser never sees a refresh token or a client secret. It opens a popup
 * to `/api/drive/auth/start`; the server finishes the OAuth code flow and seals
 * the refresh token into an HttpOnly cookie. From then on the app asks
 * `/api/drive/token` for short-lived access tokens, so reloading the page (or
 * leaving it idle past the token's hour) logs nobody out.
 *
 * See docs/adr/0002-drive-refresh-tokens.md.
 */

const AUTH_BASE = "/api/drive";

type TokenPayload = { accessToken: string; expiresAt: number };

/** Margin so a token never expires mid-request. */
const EXPIRY_MARGIN_MS = 60_000;

const POPUP_TIMEOUT_MS = 5 * 60 * 1000;

let cached: TokenPayload | null = null;
let inFlight: Promise<string> | null = null;

export const isDriveConfigured = (): boolean =>
  import.meta.env.VITE_APP_DRIVE_ENABLED === "true";

export const clearCachedToken = () => {
  cached = null;
};

const isFresh = (token: TokenPayload | null): token is TokenPayload =>
  !!token && token.expiresAt - EXPIRY_MARGIN_MS > Date.now();

const fetchToken = async (): Promise<TokenPayload> => {
  const response = await fetch(`${AUTH_BASE}/token`, {
    method: "POST",
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });

  if (response.status === 401) {
    throw Object.assign(new Error("Signed out of Google Drive"), {
      code: "signed_out",
    });
  }

  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.accessToken) {
    throw new Error(payload?.message ?? "Could not get a Google Drive token");
  }

  return payload as TokenPayload;
};

/** Access token, refreshed transparently when the cached one ages out. */
export const getAccessToken = async (): Promise<string> => {
  if (isFresh(cached)) {
    return cached!.accessToken;
  }

  // collapse concurrent callers (e.g. four parallel Drive requests) into one
  if (!inFlight) {
    inFlight = fetchToken()
      .then((payload) => {
        cached = payload;
        return payload.accessToken;
      })
      .finally(() => {
        inFlight = null;
      });
  }

  return inFlight;
};

export const hasSession = async (): Promise<boolean> => {
  try {
    const response = await fetch(`${AUTH_BASE}/status`, {
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
    const payload = await response.json();
    return !!payload?.signedIn;
  } catch {
    return false;
  }
};

/**
 * Sign in via a popup, so the current scene and URL survive. If the popup is
 * blocked, fall back to a full redirect.
 */
export const signIn = async (): Promise<void> => {
  const popup = window.open(
    `${AUTH_BASE}/auth/start`,
    "excalidraw-drive-auth",
    "width=520,height=640",
  );

  if (!popup) {
    window.location.href = `${AUTH_BASE}/auth/start?mode=redirect`;
    return;
  }

  const popupWindow = popup;

  const completed = await new Promise<boolean>((resolve) => {
    const timeout = window.setTimeout(() => finish(false), POPUP_TIMEOUT_MS);

    function onMessage(event: MessageEvent) {
      if (
        event.origin === window.location.origin &&
        event.data?.type === "excalidraw-drive-auth"
      ) {
        finish(!!event.data.ok);
      }
    }

    function finish(ok: boolean) {
      window.clearTimeout(timeout);
      window.removeEventListener("message", onMessage);
      try {
        popupWindow.close();
      } catch {
        // popup may already be closed
      }
      resolve(ok);
    }

    window.addEventListener("message", onMessage);
  });

  if (!completed) {
    throw new Error("Google sign-in was cancelled or failed");
  }

  clearCachedToken();
  await getAccessToken();
};

export const signOut = async (): Promise<void> => {
  clearCachedToken();
  try {
    await fetch(`${AUTH_BASE}/signout`, {
      method: "POST",
      credentials: "same-origin",
    });
  } catch {
    // the cookie is HttpOnly: if the call fails we cannot clear it client-side,
    // but the next /token call will surface the real state
  }
};
