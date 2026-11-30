import { serializeAsJSON } from "@excalidraw/excalidraw/data/json";

import {
  DRIVE_DEFAULT_SCENE_NAME,
  DRIVE_FOLDER_NAME,
  DRIVE_SCENE_EXTENSION,
  DRIVE_SYNC_INTERVAL_MS,
} from "./constants";

import { isDriveNotFound } from "./DriveClient";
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

/** What the user can do when the Drive copy changed underneath us. */
export type ClashResolution = "mine" | "copy";

export type ClashInfo = {
  fileName: string;
  remoteModifiedTime: string | null;
};

export type DriveSyncOptions = {
  client: DriveClient;
  storage: DriveStorage;
  /** Serializes the snapshot; injected so tests need no editor. */
  serialize?: (snapshot: SceneSnapshot) => string;
  /** Hashes the serialized scene; injected so tests need no WebCrypto. */
  digest?: (content: string) => string | Promise<string>;
  intervalMs?: number;
  onStateChange?: (state: DriveSyncState, detail?: string) => void;
  /** Called when the Drive copy changed since we last wrote it. */
  onClash?: (info: ClashInfo) => void;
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
  /** Set when the adopted file vanished; the flush recreates it. */
  private remoteMissing = false;

  /** Work held back until the user decides what to do about a clash. */
  private pendingClash: {
    content: string;
    digest: string;
    fileName: string;
  } | null = null;

  /**
   * All network work runs through this chain. The throttle and the explicit
   * rename can fire within the same second; without serialisation both can see
   * the same dead file and each recreate it, leaving duplicate Drive files.
   */
  private queue: Promise<unknown> = Promise.resolve();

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

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Upload now, if there is anything pending. */
  async flush(): Promise<void> {
    return this.enqueue(() => this.flushInner());
  }

  private async flushInner(): Promise<void> {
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

    if (this.pendingClash) {
      // wait for the user to choose Keep mine / Open theirs / Save as copy
      this.setState("clash");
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

  /**
   * Re-create a Drive file the user deleted in drive.google.com. The adoption
   * record points at a file id that no longer resolves, so the only recovery is
   * a fresh file carrying the current name and content.
   */
  private async recreateAdopted(
    name: string,
    content: string,
    digest: string,
  ): Promise<AdoptedFile> {
    this.folderId =
      this.folderId ??
      (await this.options.client.findOrCreateFolder(DRIVE_FOLDER_NAME));

    const created = await this.options.client.createSceneFile({
      name,
      folderId: this.folderId,
      content,
    });

    return { ...created, contentDigest: digest, ownsName: true };
  }

  /**
   * Rename straight away, for the explicit "Rename drawing…" action.
   *
   * Deliberately bypasses the throttle and the ownership guard: the user typed
   * the name, so there is nothing to second-guess. A deleted file is recreated
   * under the new name instead of failing.
   */
  async renameNow(snapshot: SceneSnapshot): Promise<void> {
    return this.enqueue(() => this.renameNowInner(snapshot));
  }

  private async renameNowInner(snapshot: SceneSnapshot): Promise<void> {
    const content = this.serialize(snapshot);
    const digest = await this.digest(content);
    const desiredName = sceneFileName(snapshot.name);
    const adopted = this.options.storage.read();

    this.setState("saving");

    if (!adopted) {
      // nothing adopted yet: creating with the new name is the rename
      try {
        const record = await this.recreateAdopted(desiredName, content, digest);
        this.options.storage.write(record);
        this.lastSeen = {
          elements: snapshot.elements,
          files: snapshot.files,
          name: snapshot.name,
        };
        this.setState("saved");
      } catch (error: any) {
        this.setState("error", error?.message ?? String(error));
      }
      return;
    }

    try {
      const renamed = await this.options.client.renameFile({
        fileId: adopted.fileId,
        name: desiredName,
      });

      if (renamed.trashed) {
        const record = await this.recreateAdopted(desiredName, content, digest);
        this.options.storage.write(record);
        this.setState(
          "saved",
          "The Drive file was in the trash, so a new one was created",
        );
        return;
      }

      this.options.storage.write({
        ...adopted,
        name: renamed.name,
        modifiedTime: renamed.modifiedTime,
        ownsName: true,
      });
      this.lastSeen = {
        elements: snapshot.elements,
        files: snapshot.files,
        name: snapshot.name,
      };
      this.setState("saved");
    } catch (error: any) {
      if (isDriveNotFound(error)) {
        try {
          const record = await this.recreateAdopted(
            desiredName,
            content,
            digest,
          );
          this.options.storage.write(record);
          this.setState(
            "saved",
            "The Drive file had been deleted, so a new one was created",
          );
          return;
        } catch (recreateError: any) {
          this.setState(
            "error",
            recreateError?.message ?? String(recreateError),
          );
          return;
        }
      }
      this.setState("error", error?.message ?? String(error));
    }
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

      if (this.remoteMissing) {
        this.remoteMissing = false;
        const recreated = await this.recreateAdopted(
          plan.desiredName,
          plan.content,
          plan.digest,
        );
        this.setState(
          "saved",
          "The Drive file had been deleted, so a new one was created",
        );
        return recreated;
      }
    }

    if (plan.needsUpload) {
      // preflight: has anyone else written this file since our last write?
      if (record.modifiedTime) {
        let remote;
        try {
          remote = await this.options.client.getFileRef(record.fileId);
        } catch (error) {
          if (!isDriveNotFound(error)) {
            throw error;
          }
          remote = null;
        }

        if (remote?.trashed) {
          return this.recreateAdopted(
            plan.desiredName,
            plan.content,
            plan.digest,
          );
        }

        if (
          remote?.modifiedTime &&
          remote.modifiedTime !== record.modifiedTime
        ) {
          this.pendingClash = {
            content: plan.content,
            digest: plan.digest,
            fileName: record.name,
          };
          this.setState("clash");
          this.options.onClash?.({
            fileName: record.name,
            remoteModifiedTime: remote.modifiedTime,
          });
          return record;
        }
      }

      try {
        const updated = await this.options.client.updateSceneFile({
          fileId: record.fileId,
          content: plan.content,
        });

        if (updated.trashed) {
          return this.recreateAdopted(
            plan.desiredName,
            plan.content,
            plan.digest,
          );
        }

        record.fileId = updated.fileId;
        record.name = updated.name ?? record.name;
        record.modifiedTime = updated.modifiedTime;
        record.contentDigest = plan.digest;
      } catch (error) {
        if (!isDriveNotFound(error)) {
          throw error;
        }
        // the file was deleted in Drive: start a new one rather than failing
        // every 20 seconds forever
        const recreated = await this.recreateAdopted(
          plan.desiredName,
          plan.content,
          plan.digest,
        );
        this.setState(
          "saved",
          "The Drive file had been deleted, so a new one was created",
        );
        return recreated;
      }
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
    let remote;
    try {
      remote = await this.options.client.getFileRef(record.fileId);
    } catch (error) {
      if (!isDriveNotFound(error)) {
        throw error;
      }
      this.remoteMissing = true;
      return record;
    }

    if (remote.trashed) {
      this.remoteMissing = true;
      return record;
    }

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

  /**
   * Check that the adopted file still exists, and refresh our idea of its name.
   * Run at startup: without it a file deleted in Drive is only noticed on the
   * next write, which reads as "nothing happens".
   */
  async verifyAdoption(): Promise<"none" | "ok" | "missing"> {
    const adopted = this.options.storage.read();
    if (!adopted) {
      return "none";
    }

    try {
      const remote = await this.options.client.getFileRef(adopted.fileId);

      if (remote.trashed) {
        return "missing";
      }

      this.options.storage.write({
        ...adopted,
        name: remote.name,
        modifiedTime: remote.modifiedTime,
        // a renamed file we did not rename ourselves stops being ours to name
        ownsName:
          remote.name === adopted.name
            ? adopted.ownsName
            : !!remote.writtenName && remote.writtenName === remote.name,
      });

      return "ok";
    } catch (error) {
      if (isDriveNotFound(error)) {
        return "missing";
      }
      throw error;
    }
  }

  /** Remove the Drive copy: delete the file and forget the adoption. */
  async deleteAdopted(): Promise<void> {
    const adopted = this.options.storage.read();

    this.options.storage.write(null);
    this.lastSeen = null;
    this.remoteMissing = false;

    if (!adopted) {
      return;
    }

    try {
      await this.options.client.deleteFile(adopted.fileId);
    } catch (error) {
      if (!isDriveNotFound(error)) {
        throw error;
      }
    }
  }

  /**
   * Resolve a clash.
   *
   * - `mine`: overwrite the Drive copy with local content.
   * - `copy`: keep the Drive copy untouched and write ours to a new file, which
   *   becomes the adopted one.
   *
   * "Open theirs" is the controller's job: it needs the scene loader, then calls
   * `adoptRemote` so the record matches what was loaded.
   */
  async resolveClash(resolution: ClashResolution): Promise<void> {
    const clash = this.pendingClash;
    const adopted = this.options.storage.read();
    if (!clash || !adopted) {
      this.pendingClash = null;
      return;
    }

    this.pendingClash = null;
    this.setState("saving");

    try {
      if (resolution === "mine") {
        const updated = await this.options.client.updateSceneFile({
          fileId: adopted.fileId,
          content: clash.content,
        });
        this.options.storage.write({
          ...adopted,
          fileId: updated.fileId,
          name: updated.name ?? adopted.name,
          modifiedTime: updated.modifiedTime,
          contentDigest: clash.digest,
        });
        this.setState("saved");
        return;
      }

      const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
      const copyName = clash.fileName.replace(
        /\.excalidraw$/i,
        ` (conflict ${stamp}).excalidraw`,
      );
      const created = await this.recreateAdopted(
        copyName,
        clash.content,
        clash.digest,
      );
      this.options.storage.write(created);
      this.setState("saved");
    } catch (error: any) {
      this.setState("error", error?.message ?? String(error));
    }
  }

  /** Adopt a file the user chose to open from Drive (clash resolution). */
  adoptRemote(record: AdoptedFile): void {
    this.pendingClash = null;
    this.lastSeen = null;
    this.options.storage.write(record);
    this.setState("saved");
  }

  hasPendingClash(): boolean {
    return this.pendingClash !== null;
  }

  /** Drop queued work, e.g. when the user removes the Drive copy. */
  clearPending(): void {
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.timer = null;
    this.pending = null;
    this.pendingClash = null;
    this.lastSeen = null;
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
    this.pendingClash = null;
    this.lastSeen = null;
    this.inFlight = false;
    this.rerunRequested = false;
  }
}
