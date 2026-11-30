import { appJotaiStore } from "../app-jotai";

import { GoogleDriveClient } from "./DriveClient";
import {
  getCachedToken,
  isDriveConfigured,
  requestToken,
  revokeToken,
} from "./DriveAuth";
import { driveUiStateAtom } from "./DriveState";
import { localDriveStorage } from "./DriveStorage";
import { DriveSync } from "./DriveSync";

import type { SceneSnapshot, DriveSyncState } from "./types";

/**
 * Single owner of the Drive feature's mutable state.
 *
 * App.tsx feeds it scene snapshots and the collaboration flag; the menu drives
 * sign-in/out. Everything else (throttling, adoption, uploads) is DriveSync's.
 */
class DriveController {
  private sync: DriveSync | null = null;
  private lastSnapshot: SceneSnapshot | null = null;
  private snapshotProvider: (() => SceneSnapshot | null) | null = null;
  private collaborating = false;
  private signedIn = false;

  get isConfigured(): boolean {
    return isDriveConfigured();
  }

  isSignedIn(): boolean {
    return this.signedIn;
  }

  private setState(status: DriveSyncState, detail?: string) {
    const previous = appJotaiStore.get(driveUiStateAtom);
    appJotaiStore.set(driveUiStateAtom, {
      status,
      detail,
      lastSyncedAt: status === "saved" ? Date.now() : previous.lastSyncedAt,
    });
  }

  private ensureSync(): DriveSync {
    if (!this.sync) {
      const client = new GoogleDriveClient(async () => {
        const token = getCachedToken();
        if (!token) {
          throw new Error("Signed out of Google Drive");
        }
        return token;
      });

      this.sync = new DriveSync({
        client,
        storage: localDriveStorage,
        onStateChange: (status, detail) => this.setState(status, detail),
      });
    }
    return this.sync;
  }

  /**
   * Called once on startup: never without a user gesture, never with UI. A
   * failure is the normal signed-out state (Q14).
   */
  async tryRestoreSession() {
    if (!this.isConfigured || this.signedIn || getCachedToken()) {
      return;
    }

    // Nothing to sync without an adopted file, and a silent request that Google
    // refuses logs a blocked-popup error in the console. Skip both.
    if (!localDriveStorage.read()) {
      this.setState("signed-out");
      return;
    }

    try {
      await requestToken({ silent: true });
      this.signedIn = true;
      this.setState("idle");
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
      await requestToken({ silent: false });
      this.signedIn = true;
      this.setState("idle");
      // Q23: signing in starts mirroring immediately.
      this.captureCurrentScene();
    } catch (error: any) {
      this.setState("error", error?.message ?? String(error));
    }
  }

  async signOut() {
    await revokeToken();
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
    if (!this.isConfigured || !this.signedIn || this.collaborating) {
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
    if (!this.signedIn) {
      return;
    }
    if (this.lastSnapshot) {
      this.ensureSync().schedule(this.lastSnapshot);
    }
    await this.ensureSync().flush();
  }

  /** Tab hide / blur: push pending work instead of waiting out the throttle. */
  async flush() {
    if (!this.signedIn) {
      return;
    }
    await this.ensureSync().flush();
  }
}

export const driveController = new DriveController();
