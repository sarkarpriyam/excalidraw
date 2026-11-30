import { serializeAsJSON } from "@excalidraw/excalidraw/data/json";

import {
  DRIVE_DEFAULT_SCENE_NAME,
  DRIVE_FOLDER_NAME,
  DRIVE_SCENE_EXTENSION,
  DRIVE_SYNC_INTERVAL_MS,
} from "./constants";

import type {
  DriveClient,
  DriveFileRef,
  DriveStorage,
  DriveSyncState,
  SceneSnapshot,
} from "./types";

/**
 * Characters Drive tolerates in a file name. Anything else becomes `-`; the
 * extension is appended by `sceneFileName`.
 */
const sanitizeFileName = (name: string): string => {
  const cleaned = name
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > 0 ? cleaned : DRIVE_DEFAULT_SCENE_NAME;
};

export const sceneFileName = (sceneName: string): string =>
  `${sanitizeFileName(sceneName)}.${DRIVE_SCENE_EXTENSION}`;

export type DriveSyncOptions = {
  client: DriveClient;
  storage: DriveStorage;
  /** Serializes the snapshot; injected so tests need no editor. */
  serialize?: (snapshot: SceneSnapshot) => string;
  intervalMs?: number;
  onStateChange?: (state: DriveSyncState, detail?: string) => void;
};

/**
 * Mirrors the local scene into its adopted Drive file.
 *
 * Slice 1 scope: adoption-on-first-save, unchanged-content skip, throttled
 * uploads. The clash preflight, the rename guard and "Open from Drive…" land in
 * slice 2 (see the ADR's Consequences).
 */
export class DriveSync {
  private pending: SceneSnapshot | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight = false;
  private rerunRequested = false;
  private lastUploadedContent: string | null = null;
  private folderId: string | null = null;

  private readonly intervalMs: number;
  private readonly serialize: (snapshot: SceneSnapshot) => string;

  constructor(private readonly options: DriveSyncOptions) {
    this.intervalMs = options.intervalMs ?? DRIVE_SYNC_INTERVAL_MS;
    this.serialize =
      options.serialize ??
      ((snapshot) =>
        serializeAsJSON(
          snapshot.elements,
          snapshot.appState,
          snapshot.files,
          "local",
        ));
  }

  private setState(state: DriveSyncState, detail?: string) {
    this.options.onStateChange?.(state, detail);
  }

  /** Remember the newest scene and make sure an upload is scheduled. */
  schedule(snapshot: SceneSnapshot) {
    this.pending = snapshot;
    if (this.timer || this.inFlight) {
      this.rerunRequested = this.rerunRequested || this.inFlight;
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.intervalMs);
  }

  /** Upload now, if there is anything pending. */
  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    if (this.inFlight) {
      this.rerunRequested = true;
      return;
    }

    const snapshot = this.pending;
    this.pending = null;
    if (!snapshot) {
      return;
    }

    const content = this.serialize(snapshot);
    if (content === this.lastUploadedContent) {
      // Nothing changed since the last successful upload: skipping is what keeps
      // the 20s throttle cheap.
      return;
    }

    this.inFlight = true;
    this.setState("saving");
    let succeeded = false;
    try {
      const uploaded = await this.upload(content, snapshot.name);
      this.lastUploadedContent = content;
      this.options.storage.write(uploaded);
      this.setState("saved");
      succeeded = true;
    } catch (error: any) {
      // Keep pending work so the next schedule retries it.
      this.pending = this.pending ?? snapshot;
      this.setState("error", error?.message ?? String(error));
    } finally {
      this.inFlight = false;
      const shouldRerun = this.rerunRequested && succeeded;
      this.rerunRequested = false;
      // A failed upload waits for the next schedule instead of hot-looping.
      if (shouldRerun && this.pending) {
        void this.flush();
      }
    }
  }

  private async upload(
    content: string,
    sceneName: string,
  ): Promise<DriveFileRef> {
    const adopted = this.options.storage.read();
    if (adopted) {
      const updated = await this.options.client.updateSceneFile({
        fileId: adopted.fileId,
        content,
      });
      return {
        fileId: updated.fileId,
        // Slice 1 never renames; slice 2 reconciles the name against the scene.
        name: updated.name ?? adopted.name,
        modifiedTime: updated.modifiedTime,
      };
    }

    this.folderId =
      this.folderId ??
      (await this.options.client.findOrCreateFolder(DRIVE_FOLDER_NAME));

    return this.options.client.createSceneFile({
      name: sceneFileName(sceneName),
      folderId: this.folderId,
      content,
    });
  }

  /** True when there is work the throttle has not pushed yet. */
  hasPendingWork(): boolean {
    return this.pending !== null || this.timer !== null || this.inFlight;
  }

  /**
   * Forget in-memory state (used by tests and after a hard reset). The adopted
   * record is intentionally left alone: signing out keeps the mapping.
   */
  resetSessionState() {
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.timer = null;
    this.pending = null;
    this.lastUploadedContent = null;
    this.inFlight = false;
    this.rerunRequested = false;
  }
}
