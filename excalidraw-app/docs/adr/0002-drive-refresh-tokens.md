# Drive auth runs through a serverless token endpoint

Google Drive authentication is a server-side OAuth **code flow** with a refresh token, sealed into an HttpOnly cookie by `api/drive`, instead of the browser-only Google Identity Services token flow.

Context: the browser-only flow (ADR-0001's first version) had no refresh token, so a reload meant signing in again unless Google happened to honour a silent request — which Brave, Safari and Firefox routinely refuse. Users correctly read that as a bug. Deploying on Vercel made a serverless endpoint available without adding infrastructure.

What that buys, and what it costs:

- **Reloads stop logging people out.** The browser asks `/api/drive/token` for a short-lived access token on load and whenever the cached one ages out. The refresh token never reaches JavaScript, so an XSS bug cannot steal a long-lived credential.
- **The client secret lives on the server.** The OAuth client is now a confidential client; a secret in a static bundle would not be a secret.
- **No database.** The refresh token is AES-256-GCM sealed into a cookie, keyed by `DRIVE_SESSION_SECRET`. The cost is that sessions cannot be revoked server-side: only at Google, or by waiting out the cookie.
- **The deployment is no longer static.** `api/drive/*` are Vercel functions; `yarn start` mounts the same handlers as Vite middleware so local development and production cannot drift.

## Considered Options

- **Browser-only GIS token flow**: what we shipped first. Fine for a demo, wrong for a feature whose promise is "your work is in Drive": a closed tab or an hour of idling silently stopped mirroring.
- **Access token in `sessionStorage`**: survives reloads, but still dies after an hour, and puts a bearer token where any injected script can read it.
- **Server-side session store (KV/Redis)**: would make revocation possible. Rejected for now: another dependency and a second thing to configure, for a feature with a handful of users.
- **PKCE without a secret**: Google supports it, but a confidential client keeps the token exchange off the browser entirely, which is the point of having a server at all.

## Consequences

- Google Cloud needs a **redirect URI per origin**: `http://localhost:3001/api/drive/auth/callback` and the Vercel origin's equivalent. Miss one and the callback fails with `redirect_uri_mismatch`.
- Three server secrets must exist wherever the app runs: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `DRIVE_SESSION_SECRET`. The UI is gated on `VITE_APP_DRIVE_ENABLED`, so a fork without them hides the menu rather than showing a broken one.
- Sign-out revokes the grant at Google and clears the cookie; the **Adopted file** mapping is kept, so signing back in resumes overwriting the same Drive file.
- A cookie that Google has since revoked is discovered by the first `/token` call, which returns 401 and clears the cookie — the UI then shows "signed out" instead of retrying forever.
