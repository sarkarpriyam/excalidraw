import type { OrderedExcalidrawElement } from "@excalidraw/element/types";

import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types";

/** A Drive file we keep in sync with the local scene. */
export type DriveFileRef = {
  fileId: string;
  name: string;
  /**
   * Drive's concurrency token. Null only when the API did not return it, which
   * the clash preflight treats as "unknown, do not block".
   */
  modifiedTime: string | null;
};

export type SceneFileContent = {
  name: string;
  content: string;
};

/**
 * The whole Drive surface the sync controller is allowed to touch. Deliberately
 * narrow so unit tests can substitute a fake without a network or Google.
 */
export interface DriveClient {
  /** Id of the visible `Excalidraw` folder, created on first use. */
  findOrCreateFolder(name: string): Promise<string>;

  createSceneFile(
    args: SceneFileContent & { folderId: string },
  ): Promise<DriveFileRef>;

  updateSceneFile(args: {
    fileId: string;
    content: string;
  }): Promise<DriveFileRef>;

  /** Metadata for the clash preflight. Added in slice 2. */
  getFileRef?(fileId: string): Promise<DriveFileRef>;
}

export type SceneSnapshot = {
  name: string;
  elements: readonly OrderedExcalidrawElement[];
  appState: AppState;
  files: BinaryFiles;
};

/** Persistence for the adopted file record (Q16: a localStorage key). */
export interface DriveStorage {
  read(): DriveFileRef | null;
  write(record: DriveFileRef | null): void;
}

export type DriveSyncState =
  | "signed-out"
  | "idle"
  | "saving"
  | "saved"
  | "error";
