import { DRIVE_PAUSED_KEY, DRIVE_STORAGE_KEY } from "./constants";

import type { AdoptedFile, DriveStorage } from "./types";

/**
 * Records written before this schema existed only carry the file ref, so the
 * new fields are defaulted rather than rejected: a missing digest costs one
 * redundant upload, and a missing `ownsName` keeps the old rename behaviour.
 */
const parseRecord = (value: unknown): AdoptedFile | null => {
  if (!value || typeof value !== "object") {
    return null;
  }

  const record = value as Record<string, unknown>;
  if (
    typeof record.fileId !== "string" ||
    record.fileId.length === 0 ||
    typeof record.name !== "string" ||
    (record.modifiedTime !== null && typeof record.modifiedTime !== "string")
  ) {
    return null;
  }

  return {
    fileId: record.fileId,
    name: record.name,
    modifiedTime: (record.modifiedTime as string | null) ?? null,
    contentDigest:
      typeof record.contentDigest === "string" ? record.contentDigest : null,
    ownsName: record.ownsName !== false,
  };
};

/**
 * The adopted file record lives beside the scene keys in localStorage.
 *
 * Consequence, by design: clearing browser data orphans the Drive file and the
 * next save creates a new one. That is recoverable via "Open from Drive…", and
 * silently losing a sync link is preferable to silently overwriting a stranger's
 * file.
 */
export const localDriveStorage: DriveStorage = {
  read() {
    try {
      const raw = localStorage.getItem(DRIVE_STORAGE_KEY);
      if (!raw) {
        return null;
      }
      return parseRecord(JSON.parse(raw));
    } catch {
      return null;
    }
  },

  write(record) {
    try {
      if (record === null) {
        localStorage.removeItem(DRIVE_STORAGE_KEY);
      } else {
        localStorage.setItem(DRIVE_STORAGE_KEY, JSON.stringify(record));
      }
    } catch (error) {
      // Quota or a locked-down browser. Sync still works for this session; the
      // next one adopts a fresh file.
      console.warn("excalidraw: could not persist Drive file reference", error);
    }
  },
};

/**
 * Whether the user wants this drawing mirrored.
 *
 * Removing the Drive copy sets this, and only an explicit "Save to Drive…"
 * clears it. Without it the next autosave recreates the file seconds after the
 * user deleted it, which reads as "Remove from Drive does not work".
 */
export const isMirroringEnabled = (): boolean => {
  try {
    return localStorage.getItem(DRIVE_PAUSED_KEY) !== "1";
  } catch {
    return true;
  }
};

export const setMirroringEnabled = (enabled: boolean): void => {
  try {
    if (enabled) {
      localStorage.removeItem(DRIVE_PAUSED_KEY);
    } else {
      localStorage.setItem(DRIVE_PAUSED_KEY, "1");
    }
  } catch {
    // non-fatal: worst case the pause does not survive a reload
  }
};

export const createMemoryDriveStorage = (
  initial: AdoptedFile | null = null,
): DriveStorage & { current: AdoptedFile | null } => {
  const storage = {
    current: initial,
    read: () => storage.current,
    write: (record: AdoptedFile | null) => {
      storage.current = record;
    },
  };
  return storage;
};
