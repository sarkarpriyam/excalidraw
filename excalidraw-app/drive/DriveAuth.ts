import { DRIVE_GIS_SCRIPT_URL, DRIVE_SCOPE } from "./constants";

/**
 * Browser-only Google Identity Services token flow.
 *
 * There is no client secret and no token endpoint: a "Web application" OAuth
 * client secret shipped in a static bundle is not a secret. The cost is that we
 * never receive a refresh token, so:
 *   - a token lives ~1 hour,
 *   - a silent re-auth is attempted on load, and may legitimately fail,
 *   - nothing syncs while the browser is closed.
 * See excalidraw-app/docs/adr/0001-drive-mirror.md before changing this.
 */

type TokenResponse = {
  access_token?: string;
  expires_in?: number | string;
  error?: string;
  error_description?: string;
};

type TokenClient = {
  requestAccessToken: (overrides?: { prompt?: string }) => void;
};

type OAuth2Api = {
  initTokenClient: (config: {
    client_id: string;
    scope: string;
    callback: (response: TokenResponse) => void;
    error_callback?: (error: { type?: string; message?: string }) => void;
  }) => TokenClient;
  revoke: (token: string, done?: () => void) => void;
};

type GoogleIdentity = {
  accounts: { oauth2: OAuth2Api };
};

const getClientId = (): string =>
  (import.meta.env.VITE_APP_GOOGLE_CLIENT_ID as string | undefined)?.trim() ??
  "";

export const isDriveConfigured = (): boolean => !!getClientId();

// ---------------------------------------------------------------------------
// script loading

let gisPromise: Promise<GoogleIdentity> | null = null;

const loadGoogleIdentity = (): Promise<GoogleIdentity> => {
  if (gisPromise) {
    return gisPromise;
  }

  gisPromise = new Promise<GoogleIdentity>((resolve, reject) => {
    const existing = (window as any).google as GoogleIdentity | undefined;
    if (existing?.accounts?.oauth2) {
      resolve(existing);
      return;
    }

    const script = document.createElement("script");
    script.src = DRIVE_GIS_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.onload = () => {
      const loaded = (window as any).google as GoogleIdentity | undefined;
      if (loaded?.accounts?.oauth2) {
        resolve(loaded);
      } else {
        reject(new Error("Google Identity Services loaded but is unavailable"));
      }
    };
    script.onerror = () => {
      // allow a later retry instead of caching the failure forever
      gisPromise = null;
      reject(new Error("Failed to load Google Identity Services"));
    };
    document.head.appendChild(script);
  });

  return gisPromise;
};

// ---------------------------------------------------------------------------
// token cache (memory only, on purpose)

let cached: { token: string; expiresAt: number } | null = null;

/** Margin so we never hand out a token that dies mid-request. */
const EXPIRY_MARGIN_MS = 60_000;

const TOKEN_REQUEST_TIMEOUT_MS = 120_000;

export const getCachedToken = (): string | null => {
  if (cached && cached.expiresAt - EXPIRY_MARGIN_MS > Date.now()) {
    return cached.token;
  }
  return null;
};

export const clearCachedToken = () => {
  cached = null;
};

/**
 * Request an access token.
 *
 * `silent` uses `prompt: ""`, which Google honours without showing UI when the
 * user has already granted the scope in this browser session and still has a
 * Google session. It can fail, which is a normal state, not an error.
 */
export const requestToken = async ({
  silent,
}: {
  silent: boolean;
}): Promise<string> => {
  const clientId = getClientId();
  if (!clientId) {
    throw new Error("Google Drive is not configured (missing client id)");
  }

  const google = await loadGoogleIdentity();

  return new Promise<string>((resolve, reject) => {
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      fn();
    };

    const timeout = setTimeout(() => {
      finish(() =>
        reject(new Error("Google sign-in timed out before it was completed")),
      );
    }, TOKEN_REQUEST_TIMEOUT_MS);

    const client = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: DRIVE_SCOPE,
      callback: (response) => {
        if (response.access_token) {
          const expiresIn = Number(response.expires_in ?? 3600);
          cached = {
            token: response.access_token,
            expiresAt: Date.now() + expiresIn * 1000,
          };
          finish(() => resolve(response.access_token!));
          return;
        }
        finish(() =>
          reject(
            new Error(
              response.error_description ||
                response.error ||
                "Google did not return an access token",
            ),
          ),
        );
      },
      error_callback: (error) => {
        finish(() =>
          reject(
            new Error(error?.message || error?.type || "Google sign-in failed"),
          ),
        );
      },
    });

    client.requestAccessToken(silent ? { prompt: "" } : undefined);
  });
};

/** Best-effort revoke so the grant does not linger on the Google side. */
export const revokeToken = async (): Promise<void> => {
  const token = cached?.token;
  clearCachedToken();
  if (!token) {
    return;
  }
  try {
    const google = await loadGoogleIdentity();
    google.accounts.oauth2.revoke(token);
  } catch {
    // revoking is a courtesy; a failure must not block sign-out
  }
};
