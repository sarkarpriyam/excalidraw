import type { OrderedExcalidrawElement } from "@excalidraw/element/types";

import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types";

/** A Drive file as the API describes it. */
export type DriveFileRef = {
  fileId: string;
  name: string;
  /**
   * Drive's concurrency token. Null only when the API did not return it, which
   * the clash preflight treats as "unknown, do not block".
   */
  modifiedTime: string | null;
  /**
   * The name this app last wrote, read back from Drive's `appProperties`. Lets
   * the rename guard tell our own rename (which may outlive a lost localStorage
   * record) apart from a rename the user made in drive.google.com.
   */
  writtenName?: string | null;
  /** Trashed files still answer metadata calls; treat them as gone. */
  trashed?: boolean;
};

/**
 * The local record of the file this browser mirrors into. It is the adoption
 * record from `docs/adr/0001-drive-mirror.md`, plus the two bits of state that
 * make incrementality and renaming safe across reloads.
 */
export type AdoptedFile = DriveFileRef & {
  /**
   * Digest of the last uploaded serialized scene. Persisted so a reload does not
   * re-upload identical bytes.
   */
  contentDigest: string | null;
  /**
   * True while the app is the only thing that has changed this file's name.
   * Set to false the first time a rename is detected out of band in Drive, after
   * which we stop renaming rather than fight the user.
   */
  ownsName: boolean;
};

export type DriveFilePage = {
  files: DriveFileRef[];
  /** Opaque cursor for the next page, or null on the last page. */
  nextPageToken: string | null;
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

  /** Metadata only: used by the rename guard to detect an out-of-band rename. */
  getFileRef(fileId: string): Promise<DriveFileRef>;

  /** Metadata-only rename; content is untouched. */
  renameFile(args: { fileId: string; name: string }): Promise<DriveFileRef>;

  /** One page of scene files this app created, newest first. */
  listSceneFiles(args?: {
    pageSize?: number;
    pageToken?: string | null;
    search?: string;
  }): Promise<DriveFilePage>;

  /** Raw `.excalidraw` JSON of one file. */
  getSceneContent(fileId: string): Promise<string>;

  /** Permanently delete a file (the user asked to remove the Drive copy). */
  deleteFile(fileId: string): Promise<void>;
}

/** What the host app needs to install a scene opened from Drive. */
export type SceneLoadPayload = {
  elements: readonly OrderedExcalidrawElement[];
  appState: AppState;
  files: BinaryFiles;
  name: string;
};

export type SceneSnapshot = {
  name: string;
  elements: readonly OrderedExcalidrawElement[];
  appState: AppState;
  files: BinaryFiles;
};

/** Persistence for the adopted file record (Q16: a localStorage key). */
export interface DriveStorage {
  read(): AdoptedFile | null;
  write(record: AdoptedFile | null): void;
}

export type DriveSyncState =
  | "signed-out"
  | "idle"
  | "saving"
  | "saved"
  | "clash"
  | "paused"
  | "error";
