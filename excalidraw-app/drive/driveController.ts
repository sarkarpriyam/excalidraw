import { MIME_TYPES } from "@excalidraw/common";
import { loadSceneOrLibraryFromBlob } from "@excalidraw/excalidraw/data/blob";

import { appJotaiStore } from "../app-jotai";

import { DRIVE_SCENE_MIME_TYPE } from "./constants";
import { GoogleDriveClient } from "./DriveClient";
import {
  clearCachedToken,
  getAccessToken,
  hasSession,
  isDriveConfigured,
  signIn as authSignIn,
  signOut as authSignOut,
} from "./DriveAuth";
import { driveClashAtom, driveUiStateAtom } from "./DriveState";
import {
  isMirroringEnabled,
  localDriveStorage,
  setMirroringEnabled,
} from "./DriveStorage";
import { DriveSync } from "./DriveSync";
import { digestContent } from "./digest";

import type {
  DriveFilePage,
  DriveFileRef,
  DriveSyncState,
  SceneLoadPayload,
  SceneSnapshot,
} from "./types";

/**
 * Single owner of the Drive feature's mutable state.
 *
 * App.tsx feeds it scene snapshots and the collaboration flag; the menu drives
 * sign-in/out. Everything else (throttling, adoption, uploads) is DriveSync's.
 */
class DriveController {
  private sync: DriveSync | null = null;
  private client: GoogleDriveClient | null = null;
  private lastSnapshot: SceneSnapshot | null = null;
  private snapshotProvider: (() => SceneSnapshot | null) | null = null;
  private sceneLoader: ((payload: SceneLoadPayload) => void) | null = null;
  private notifier: ((message: string) => void) | null = null;
  private collaborating = false;
  private signedIn = false;

  get isConfigured(): boolean {
    return isDriveConfigured();
  }

  isSignedIn(): boolean {
    return this.signedIn;
  }

  /** False after the user removed the Drive copy, until they save it again. */
  isMirroring(): boolean {
    return isMirroringEnabled();
  }

  /** App.tsx installs a toast so failures are not hidden in a submenu. */
  setNotifier(notifier: (message: string) => void) {
    this.notifier = notifier;
  }

  private setState(status: DriveSyncState, detail?: string) {
    if (detail && (status === "error" || status === "saved")) {
      this.notifier?.(
        status === "error" ? `Drive sync failed: ${detail}` : detail,
      );
    }

    const previous = appJotaiStore.get(driveUiStateAtom);
    appJotaiStore.set(driveUiStateAtom, {
      status,
      detail,
      lastSyncedAt: status === "saved" ? Date.now() : previous.lastSyncedAt,
    });
  }

  private ensureClient(): GoogleDriveClient {
    if (!this.client) {
      // the cookie-backed session mints a new access token on demand, so a
      // long session no longer goes dark after the token's first hour
      this.client = new GoogleDriveClient(() => getAccessToken());
    }
    return this.client;
  }

  private ensureSync(): DriveSync {
    if (!this.sync) {
      const client = this.ensureClient();

      this.sync = new DriveSync({
        client,
        storage: localDriveStorage,
        onStateChange: (status, detail) => this.setState(status, detail),
        onClash: (info) => appJotaiStore.set(driveClashAtom, info),
      });
    }
    return this.sync;
  }

  /**
   * Called once on startup. With the server-held session this needs no user
   * gesture and shows no UI — it is the fix for "signed out on every reload".
   */
  async tryRestoreSession() {
    if (!this.isConfigured || this.signedIn) {
      return;
    }

    // nothing to sync without an adopted file: skip the round trip
    if (!localDriveStorage.read()) {
      this.setState("signed-out");
      return;
    }

    try {
      if (!(await hasSession())) {
        this.setState("signed-out");
        return;
      }
      await getAccessToken();
      this.signedIn = true;
      this.setState("idle");

      // notice a file deleted or renamed in Drive before the first write
      if (!this.isMirroring()) {
        // the user removed the Drive copy on purpose; do not recreate it
        this.setState("paused");
        return;
      }

      const adoption = await this.ensureSync().verifyAdoption();
      if (adoption === "missing") {
        this.notifier?.(
          "The Drive file is gone, so a new one is being created",
        );
      }

      this.captureCurrentScene();
    } catch {
      this.signedIn = false;
      this.setState("signed-out");
    }
  }

  async signIn() {
    if (!this.isConfigured) {
      return;
    }

    try {
      await authSignIn();
      this.signedIn = true;
      this.setState("idle");
      // Q23: signing in starts mirroring immediately.
      this.captureCurrentScene();
    } catch (error: any) {
      this.setState("error", error?.message ?? String(error));
    }
  }

  /**
   * Resolve a clash: overwrite with ours, keep ours in a copy, or load theirs.
   */
  async resolveClash(choice: "mine" | "theirs" | "copy"): Promise<void> {
    const sync = this.ensureSync();

    if (choice === "theirs") {
      const adopted = localDriveStorage.read();
      if (!adopted) {
        appJotaiStore.set(driveClashAtom, null);
        return;
      }

      const content = await this.ensureClient().getSceneContent(adopted.fileId);
      const digest = await digestContent(content);
      const parsed = await loadSceneOrLibraryFromBlob(
        new Blob([content], { type: DRIVE_SCENE_MIME_TYPE }),
        null,
        null,
      );

      if (parsed.type !== MIME_TYPES.excalidraw) {
        throw new Error("That Drive file is not an Excalidraw scene");
      }

      this.sceneLoader?.({
        elements: parsed.data.elements,
        appState: parsed.data.appState as SceneLoadPayload["appState"],
        files: parsed.data.files ?? {},
        name: adopted.name.replace(/\.excalidraw$/i, ""),
      });

      sync.adoptRemote({
        ...adopted,
        contentDigest: digest,
        ownsName: true,
      });
    } else {
      await sync.resolveClash(choice);
    }

    appJotaiStore.set(driveClashAtom, null);
  }

  /** Delete the Drive copy and forget the adoption. */
  async removeDriveCopy(): Promise<void> {
    try {
      // stop mirroring first: otherwise the queued autosave recreates the file
      // seconds after the user deleted it
      setMirroringEnabled(false);
      this.ensureSync().clearPending();
      await this.ensureSync().deleteAdopted();
      this.setState("paused");
    } catch (error: any) {
      setMirroringEnabled(true);
      this.setState("error", error?.message ?? String(error));
    }
  }

  /** Explicitly start mirroring again after a removal. */
  async saveToDrive(): Promise<void> {
    if (!this.signedIn) {
      return;
    }
    setMirroringEnabled(true);
    this.captureCurrentScene();
  }

  async signOut() {
    await authSignOut();
    clearCachedToken();
    this.signedIn = false;
    // Q19: the adopted file mapping survives sign-out.
    this.sync?.resetSessionState();
    this.setState("signed-out");
  }

  setCollaborating(collaborating: boolean) {
    this.collaborating = collaborating;
  }

  /**
   * App.tsx installs a reader for the live scene so sign-in can start mirroring
   * without waiting for the next edit.
   */
  setSnapshotProvider(provider: () => SceneSnapshot | null) {
    this.snapshotProvider = provider;
  }

  /**
   * App.tsx installs a loader so a scene opened from Drive can replace the
   * current one without the controller touching the editor.
   */
  setSceneLoader(loader: (payload: SceneLoadPayload) => void) {
    this.sceneLoader = loader;
  }

  /** One page of files the app created in Drive, newest first. */
  async listFiles(args: {
    pageToken?: string | null;
    search?: string;
  }): Promise<DriveFilePage> {
    return this.ensureClient().listSceneFiles(args);
  }

  /**
   * Adopt and open an existing Drive file.
   *
   * Order matters (Q21): the current scene is pushed to its own file first, so
   * opening never costs the user unsaved work.
   */
  async openFile(ref: DriveFileRef): Promise<void> {
    const client = this.ensureClient();

    if (this.signedIn) {
      await this.syncNow();
    }

    const content = await client.getSceneContent(ref.fileId);
    const parsed = await loadSceneOrLibraryFromBlob(
      new Blob([content], { type: DRIVE_SCENE_MIME_TYPE }),
      null,
      null,
    );

    if (parsed.type !== MIME_TYPES.excalidraw) {
      throw new Error("That Drive file is not an Excalidraw scene");
    }

    // Record the digest of what we just loaded so the first flush after opening
    // does not re-upload identical bytes.
    const digest = await digestContent(content);
    localDriveStorage.write({
      fileId: ref.fileId,
      name: ref.name,
      modifiedTime: ref.modifiedTime,
      contentDigest: digest,
      ownsName: true,
    });

    setMirroringEnabled(true);
    this.lastSnapshot = null;
    this.setState("saved");

    this.sceneLoader?.({
      elements: parsed.data.elements,
      // RestoredAppState is a partial; the host merges it into its own appState
      appState: parsed.data.appState as SceneLoadPayload["appState"],
      files: parsed.data.files ?? {},
      name: ref.name.replace(/\.excalidraw$/i, ""),
    });
  }

  private captureCurrentScene() {
    const snapshot = this.snapshotProvider?.();
    if (!snapshot) {
      return;
    }
    this.lastSnapshot = snapshot;
    const sync = this.ensureSync();
    sync.schedule(snapshot);
    // Signing in is an explicit action: do not make the user wait out the
    // throttle to see the first file.
    void sync.flush();
  }

  /** Hot path: called from the editor's onChange. Must stay cheap. */
  onChange(
    elements: SceneSnapshot["elements"],
    appState: SceneSnapshot["appState"],
    files: SceneSnapshot["files"],
  ) {
    if (
      !this.isConfigured ||
      !this.signedIn ||
      this.collaborating ||
      !this.isMirroring()
    ) {
      return;
    }

    this.lastSnapshot = {
      name: appState.name ?? "",
      elements,
      appState,
      files,
    };
    this.ensureSync().schedule(this.lastSnapshot);
  }

  async syncNow() {
    if (!this.signedIn || !this.isMirroring()) {
      return;
    }
    // read the scene now: `lastSnapshot` can be stale (e.g. right after a
    // rename), and syncing a stale snapshot would silently undo the intent
    const fresh = this.snapshotProvider?.() ?? this.lastSnapshot;
    if (fresh) {
      this.lastSnapshot = fresh;
      this.ensureSync().schedule(fresh);
    }
    await this.ensureSync().flush();
  }

  /**
   * Rename the adopted Drive file immediately, for the explicit dialog.
   * Bypasses the 20s throttle and the ownership guard — the user typed it.
   */
  async renameSceneFile(name: string): Promise<void> {
    if (!this.isConfigured) {
      return;
    }

    const base = this.snapshotProvider?.() ?? this.lastSnapshot;
    if (!base) {
      return;
    }

    const snapshot: SceneSnapshot = { ...base, name };
    this.lastSnapshot = snapshot;

    if (!this.signedIn) {
      // not signed in: the name still applies to the scene, and the Drive file
      // follows on the next successful sign-in
      return;
    }

    await this.ensureSync().renameNow(snapshot);
  }

  /** Tab hide / blur: push pending work instead of waiting out the throttle. */
  async flush() {
    if (!this.signedIn || !this.isMirroring()) {
      return;
    }
    await this.ensureSync().flush();
  }
}

export const driveController = new DriveController();
