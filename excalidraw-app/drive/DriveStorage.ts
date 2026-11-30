import { DRIVE_STORAGE_KEY } from "./constants";

import type { DriveFileRef, DriveStorage } from "./types";

const isValidRecord = (value: unknown): value is DriveFileRef => {
  if (!value || typeof value !== "object") {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.fileId === "string" &&
    record.fileId.length > 0 &&
    typeof record.name === "string" &&
    (record.modifiedTime === null || typeof record.modifiedTime === "string")
  );
};

/**
 * The adopted file id lives beside the scene keys in localStorage.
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
      const parsed = JSON.parse(raw);
      return isValidRecord(parsed) ? parsed : null;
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

export const createMemoryDriveStorage = (
  initial: DriveFileRef | null = null,
): DriveStorage & { current: DriveFileRef | null } => {
  const storage = {
    current: initial,
    read: () => storage.current,
    write: (record: DriveFileRef | null) => {
      storage.current = record;
    },
  };
  return storage;
};
