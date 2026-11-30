import { serializeAsJSON } from "@excalidraw/excalidraw/data/json";

import {
  DRIVE_DEFAULT_SCENE_NAME,
  DRIVE_FOLDER_NAME,
  DRIVE_SCENE_EXTENSION,
  DRIVE_SYNC_INTERVAL_MS,
} from "./constants";

import { digestContent } from "./digest";

import type {
  AdoptedFile,
  DriveClient,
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
  /** Hashes the serialized scene; injected so tests need no WebCrypto. */
  digest?: (content: string) => string | Promise<string>;
  intervalMs?: number;
  onStateChange?: (state: DriveSyncState, detail?: string) => void;
};

/** What one flush decided to do, before touching the network. */
type FlushPlan = {
  content: string;
  digest: string;
  desiredName: string;
  adopted: AdoptedFile | null;
  needsUpload: boolean;
  needsRename: boolean;
};

/**
 * Mirrors the local scene into its adopted Drive file.
 *
 * Incremental by content digest, so a reload or an app-state-only change uploads
 * nothing. Renames are guarded: the Drive name is only changed while the app is
 * still the one that last wrote it (see the ADR's Consequences).
 */
export class DriveSync {
  private pending: SceneSnapshot | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight = false;
  private rerunRequested = false;
  private folderId: string | null = null;

  /**
   * Cheap change detector: the editor hands us a new array only when the scene
   * changed, so identical refs skip the digest work entirely.
   */
  private lastSeen: {
    elements: SceneSnapshot["elements"];
    files: SceneSnapshot["files"];
    name: string;
  } | null = null;

  private readonly intervalMs: number;
  private readonly serialize: (snapshot: SceneSnapshot) => string;
  private readonly digest: (content: string) => string | Promise<string>;

  constructor(private readonly options: DriveSyncOptions) {
    this.intervalMs = options.intervalMs ?? DRIVE_SYNC_INTERVAL_MS;
    this.digest = options.digest ?? digestContent;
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

    try {
      const plan = await this.plan(snapshot);
      if (!plan.needsUpload && !plan.needsRename) {
        this.lastSeen = {
          elements: snapshot.elements,
          files: snapshot.files,
          name: snapshot.name,
        };
        return;
      }

      this.inFlight = true;
      this.setState("saving");
      let succeeded = false;
      try {
        const record = plan.adopted
          ? await this.applyToAdopted(plan, plan.adopted)
          : await this.createAdopted(plan);
        this.options.storage.write(record);
        this.lastSeen = {
          elements: snapshot.elements,
          files: snapshot.files,
          name: snapshot.name,
        };
        this.setState("saved");
        succeeded = true;
      } finally {
        this.inFlight = false;
        const shouldRerun = this.rerunRequested && succeeded;
        this.rerunRequested = false;
        // A failed attempt waits for the next schedule instead of hot-looping.
        if (shouldRerun && this.pending) {
          void this.flush();
        }
      }
    } catch (error: any) {
      // Keep pending work so the next schedule retries it.
      this.pending = this.pending ?? snapshot;
      this.setState("error", error?.message ?? String(error));
    }
  }

  /** Decide what this snapshot needs, without any network calls. */
  private async plan(snapshot: SceneSnapshot): Promise<FlushPlan> {
    const content = this.serialize(snapshot);
    const desiredName = sceneFileName(snapshot.name);
    const adopted = this.options.storage.read();

    const unchangedSinceLastFlush =
      this.lastSeen !== null &&
      this.lastSeen.elements === snapshot.elements &&
      this.lastSeen.files === snapshot.files &&
      this.lastSeen.name === snapshot.name;

    if (unchangedSinceLastFlush && adopted) {
      return {
        content,
        digest: adopted.contentDigest ?? "",
        desiredName,
        adopted,
        needsUpload: false,
        needsRename: false,
      };
    }

    const digest = await this.digest(content);

    return {
      content,
      digest,
      desiredName,
      adopted,
      // The digest is persisted, so this comparison survives reloads: no
      // redundant upload just because this process has no memory.
      needsUpload: !adopted || adopted.contentDigest !== digest,
      needsRename:
        !!adopted && adopted.ownsName && adopted.name !== desiredName,
    };
  }

  private async createAdopted(plan: FlushPlan): Promise<AdoptedFile> {
    this.folderId =
      this.folderId ??
      (await this.options.client.findOrCreateFolder(DRIVE_FOLDER_NAME));

    const created = await this.options.client.createSceneFile({
      name: plan.desiredName,
      folderId: this.folderId,
      content: plan.content,
    });

    return {
      ...created,
      contentDigest: plan.digest,
      ownsName: true,
    };
  }

  private async applyToAdopted(
    plan: FlushPlan,
    adopted: AdoptedFile,
  ): Promise<AdoptedFile> {
    const record: AdoptedFile = { ...adopted };

    if (plan.needsRename) {
      Object.assign(record, await this.reconcileName(record, plan.desiredName));
    }

    if (plan.needsUpload) {
      const updated = await this.options.client.updateSceneFile({
        fileId: record.fileId,
        content: plan.content,
      });
      record.fileId = updated.fileId;
      record.name = updated.name ?? record.name;
      record.modifiedTime = updated.modifiedTime;
      record.contentDigest = plan.digest;
    }

    return record;
  }

  /**
   * Rename only while the Drive name is still the one we last wrote. If someone
   * renamed it in Drive, adopt their name and stop renaming rather than fight
   * them — but if the mismatch is our own earlier rename (the record lagged
   * behind, e.g. a reload mid-flight), keep ownership.
   */
  private async reconcileName(
    record: AdoptedFile,
    desiredName: string,
  ): Promise<AdoptedFile> {
    const remote = await this.options.client.getFileRef(record.fileId);

    if (remote.name !== record.name) {
      const weWroteIt =
        !!remote.writtenName && remote.writtenName === remote.name;

      return {
        ...record,
        name: remote.name,
        modifiedTime: remote.modifiedTime,
        ownsName: weWroteIt ? record.ownsName : false,
      };
    }

    const renamed = await this.options.client.renameFile({
      fileId: record.fileId,
      name: desiredName,
    });

    return {
      ...record,
      name: renamed.name,
      modifiedTime: renamed.modifiedTime,
    };
  }

  /** True when there is work the throttle has not pushed yet. */
  hasPendingWork(): boolean {
    return this.pending !== null || this.timer !== null || this.inFlight;
  }

  /**
   * Forget in-memory state (used by tests and after a hard reset). The adopted
   * record is intentionally left alone: signing out keeps the mapping, and the
   * persisted digest keeps the next session incremental.
   */
  resetSessionState() {
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.timer = null;
    this.pending = null;
    this.lastSeen = null;
    this.inFlight = false;
    this.rerunRequested = false;
  }
}
