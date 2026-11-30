// Google Drive integration constants.
//
// Kept in one place so the OAuth surface, API surface and file identity rules
// are auditable at a glance. See excalidraw-app/docs/adr/0001-drive-mirror.md.

/** Only reach files this app created (or the user explicitly picked). Non-sensitive scope. */
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";

export const DRIVE_API_BASE = "https://www.googleapis.com/drive/v3";

export const DRIVE_UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3";

/** Visible folder in the user's My Drive holding our scene files. */
export const DRIVE_FOLDER_NAME = "Excalidraw";

export const DRIVE_FOLDER_MIME_TYPE = "application/vnd.google-apps.folder";

export const DRIVE_SCENE_MIME_TYPE = "application/vnd.excalidraw+json";

export const DRIVE_SCENE_EXTENSION = "excalidraw";

/**
 * Drive's simple/multipart upload ceiling. Anything larger must go through a
 * resumable upload, otherwise the request fails with 400.
 */
export const DRIVE_RESUMABLE_THRESHOLD_BYTES = 5 * 1024 * 1024;

/**
 * How long the scene must sit still before we push it. Deliberately much larger
 * than the local autosave debounce: a scene with inlined images is megabytes and
 * Drive quota is per-user.
 */
export const DRIVE_SYNC_INTERVAL_MS = 20_000;

/** How many files the "Open from Drive…" list shows per page. */
export const DRIVE_FILES_PAGE_SIZE = 5;

/** localStorage key remembering that the user removed the Drive copy. */
export const DRIVE_PAUSED_KEY = "excalidraw-drive-paused";

/** localStorage key holding the adopted file record. See DriveStorage. */
export const DRIVE_STORAGE_KEY = "excalidraw-drive";

export const DRIVE_DEFAULT_SCENE_NAME = "Untitled";
