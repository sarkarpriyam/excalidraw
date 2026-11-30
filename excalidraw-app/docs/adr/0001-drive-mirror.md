# Google Drive mirroring, not a file shelf

Google Drive is used as a **mirror** of the **Local scene**, with **Adoption** recorded in `localStorage`, rather than as a browsable file shelf the user saves into. The library package stays storage-agnostic; all of this lives in `excalidraw-app`.

Context: upstream Excalidraw has no Drive integration and this fork will never contribute upstream, so the feature is ours alone and must work for public visitors of the fork's Vercel deployment without a backend.

Decisions that follow from that:

- **Plaintext `.excalidraw` in the user's own Drive**, images inlined. Excalidraw encrypts share links and collaboration payloads because they live on shared infrastructure; a file in the user's private Drive under `drive.file` scope does not, and encryption would cost previewability, recoverability, and the double-click-to-open affordance for no privacy gain.
- **Browser-only Google Identity Services token flow**, no client secret, no token endpoint. This is a static SPA and a secret in the bundle is not a secret. The cost is accepted: no refresh token, so mirroring only runs while the tab is open and the token is fresh, and silent re-auth is attempted on load rather than promised.
- **`drive.file` scope only.** Non-sensitive, so it ships without Google's verification review, and the app can only reach files it created.

## Considered Options

- **File shelf** (Save to Drive / Open from Drive as the primary model): rejected as the only model because the user asked for sync, not a manual export ritual. The "Open from Drive…" action survives inside the mirror model as the way a device adopts an existing file.
- **One backup file per device**: rejected. Zero identity problems, but switching devices does not continue the same drawing, which is the whole point.
- **One Drive file keyed by a local scene id without adoption**: rejected. Opening the file on a second device makes that device's next save create a _second_ Drive file, silently.
- **Serverless token endpoint with refresh tokens**: deferred, not rejected. `DriveAuth` stays isolated so a token service can replace the browser-only flow if background mirroring is ever wanted.

## Consequences

- The **Adopted file** id lives in a `localStorage` key, so clearing browser data orphans the file and the next save creates a new one. Recoverable via "Open from Drive…", not silent.
- Multi-device use requires a **Clash** preflight on `modifiedTime`, because two browsers can adopt the same file and both autosave.
- Mirroring pauses in collaboration rooms and while signed out; a mirror gap is normal, not an error state.
- Drive's own revision history is the version-history story. We do not build one.
