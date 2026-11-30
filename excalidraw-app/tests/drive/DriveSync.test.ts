import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DriveRequestError } from "../../drive/DriveClient";
import { createMemoryDriveStorage } from "../../drive/DriveStorage";
import { DriveSync, sceneFileName } from "../../drive/DriveSync";

import type {
  AdoptedFile,
  DriveClient,
  SceneSnapshot,
} from "../../drive/types";

const INTERVAL = 20_000;

const snapshot = (overrides: Partial<SceneSnapshot> = {}): SceneSnapshot =>
  ({
    name: "Untitled",
    elements: [],
    appState: {},
    files: {},
    ...overrides,
  } as SceneSnapshot);

const createFakeClient = (remoteName?: string) => {
  let missing = false;
  let trashed = false;
  let remoteModifiedTime = "2026-11-30T00:00:00.000Z";
  const calls = {
    folders: 0,
    creates: [] as { name: string; folderId: string; content: string }[],
    updates: [] as { fileId: string; content: string }[],
    renames: [] as { fileId: string; name: string }[],
    metadata: 0,
    deletes: [] as string[],
  };

  // what Drive "really" holds, used by the rename guard
  let currentName = remoteName ?? "Untitled.excalidraw";
  // the name this app last wrote (Drive's appProperties.excalidrawName)
  let writtenName: string | null = null;
  let nextId = 1;

  const client: DriveClient = {
    async findOrCreateFolder() {
      calls.folders++;
      return "folder-1";
    },
    async createSceneFile(args) {
      calls.creates.push(args);
      currentName = args.name;
      writtenName = args.name;
      // the new file exists again
      missing = false;
      return {
        fileId: `file-${nextId++}`,
        name: args.name,
        modifiedTime: "2026-11-30T00:00:00.000Z",
      };
    },
    async updateSceneFile({ fileId, content }) {
      if (missing) {
        throw new DriveRequestError("File not found", 404);
      }
      calls.updates.push({ fileId, content });
      remoteModifiedTime = "2026-11-30T00:00:05.000Z";
      return {
        fileId,
        name: currentName,
        modifiedTime: remoteModifiedTime,
        trashed,
      };
    },
    async getFileRef(fileId) {
      if (missing) {
        throw new DriveRequestError("File not found", 404);
      }
      calls.metadata++;
      return {
        fileId,
        name: currentName,
        modifiedTime: remoteModifiedTime,
        writtenName,
        trashed,
      };
    },
    async listSceneFiles() {
      return { files: [], nextPageToken: null };
    },
    async deleteFile(fileId: string) {
      calls.deletes.push(fileId);
    },
    async getSceneContent() {
      return "";
    },
    async renameFile({ fileId, name }) {
      if (missing) {
        throw new DriveRequestError("File not found", 404);
      }
      calls.renames.push({ fileId, name });
      currentName = name;
      writtenName = name;
      remoteModifiedTime = "2026-11-30T00:00:02.000Z";
      return {
        fileId,
        name,
        modifiedTime: remoteModifiedTime,
        trashed,
      };
    },
  };

  return {
    client,
    calls,
    remoteName: () => currentName,
    setRemoteName: (name: string) => {
      currentName = name;
    },
    /** Simulate the user deleting the adopted file in Drive. */
    setMissing: (value: boolean) => {
      missing = value;
    },
    /** A trashed file answers metadata calls but is invisible in Drive. */
    setTrashed: (value: boolean) => {
      trashed = value;
    },
    /** Simulate another device writing the file since our last upload. */
    setRemoteModifiedTime: (value: string) => {
      remoteModifiedTime = value;
    },
    /** Simulate our own rename landing while the local record lagged behind. */
    setOwnRenameLanded: (name: string) => {
      currentName = name;
      writtenName = name;
    },
  };
};

const createSync = (
  overrides: Partial<ConstructorParameters<typeof DriveSync>[0]> & {
    remoteName?: string;
    initial?: AdoptedFile | null;
  } = {},
) => {
  const { remoteName, initial, ...rest } = overrides;
  const {
    client,
    calls,
    remoteName: current,
    setRemoteName,
    setOwnRenameLanded,
    setMissing,
    setTrashed,
    setRemoteModifiedTime,
  } = createFakeClient(remoteName);
  const storage = createMemoryDriveStorage(initial ?? null);
  const states: string[] = [];
  const sync = new DriveSync({
    client,
    storage,
    intervalMs: INTERVAL,
    serialize: (snap: SceneSnapshot) => `scene:${snap.elements.length}`,
    // content IS the digest: exact, synchronous, no WebCrypto under fake timers
    digest: (content: string) => content,
    onStateChange: (state) => states.push(state),
    ...rest,
  });

  return {
    sync,
    calls,
    storage,
    states,
    currentName: current,
    setRemoteName,
    setOwnRenameLanded,
    setMissing,
    setTrashed,
    setRemoteModifiedTime,
  };
};

describe("sceneFileName", () => {
  it("appends the excalidraw extension", () => {
    expect(sceneFileName("My drawing")).toBe("My drawing.excalidraw");
  });

  it("strips characters Drive rejects and avoids empty names", () => {
    const name = sceneFileName('a/b:c*?"<>|');
    expect(name.endsWith(".excalidraw")).toBe(true);
    expect(name).not.toMatch(/[\\/:*?"<>|]/);
    expect(sceneFileName("   ")).toBe("Untitled.excalidraw");
  });
});

describe("DriveSync", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("creates a Drive file on the first sync and adopts it", async () => {
    const { sync, calls, storage } = createSync();

    sync.schedule(snapshot());
    await vi.advanceTimersByTimeAsync(INTERVAL);

    expect(calls.folders).toBe(1);
    expect(calls.creates).toHaveLength(1);
    expect(calls.creates[0].name).toBe("Untitled.excalidraw");
    expect(calls.updates).toHaveLength(0);

    const record = storage.read();
    expect(record?.fileId).toBe("file-1");
    expect(record?.ownsName).toBe(true);
    expect(record?.contentDigest).toEqual(expect.any(String));
  });

  it("updates the adopted file instead of creating a second one", async () => {
    const { sync, calls, storage } = createSync();

    sync.schedule(snapshot());
    await vi.advanceTimersByTimeAsync(INTERVAL);

    sync.schedule(
      snapshot({
        name: "Renamed",
        elements: [{ id: "a" }] as unknown as SceneSnapshot["elements"],
      }),
    );
    await vi.advanceTimersByTimeAsync(INTERVAL);

    expect(calls.creates).toHaveLength(1);
    expect(calls.updates).toHaveLength(1);
    expect(calls.updates[0].fileId).toBe(storage.read()?.fileId);
  });

  it("does not upload when the serialized scene is unchanged", async () => {
    const { sync, calls } = createSync();

    sync.schedule(snapshot());
    await vi.advanceTimersByTimeAsync(INTERVAL);

    sync.schedule(snapshot());
    await vi.advanceTimersByTimeAsync(INTERVAL);

    expect(calls.creates).toHaveLength(1);
    expect(calls.updates).toHaveLength(0);
  });

  it("skips the redundant upload after a reload (digest is persisted)", async () => {
    const first = createSync();
    first.sync.schedule(snapshot());
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(first.calls.creates).toHaveLength(1);

    // a fresh process with the same storage: the record is all it has
    const record = first.storage.read();
    const second = createSync({ initial: record });
    second.sync.schedule(snapshot());
    await vi.advanceTimersByTimeAsync(INTERVAL);

    expect(second.calls.creates).toHaveLength(0);
    expect(second.calls.updates).toHaveLength(0);
  });

  it("fires once per throttle window, not per schedule call", async () => {
    const { sync, calls } = createSync();

    sync.schedule(
      snapshot({ elements: [1] as unknown as SceneSnapshot["elements"] }),
    );
    sync.schedule(
      snapshot({ elements: [1, 2] as unknown as SceneSnapshot["elements"] }),
    );
    sync.schedule(
      snapshot({ elements: [1, 2, 3] as unknown as SceneSnapshot["elements"] }),
    );

    await vi.advanceTimersByTimeAsync(INTERVAL - 1);
    expect(calls.creates).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(calls.creates).toHaveLength(1);
    expect(calls.creates[0].content).toBe("scene:3");
  });

  it("flush() uploads without waiting for the throttle", async () => {
    const { sync, calls } = createSync();

    sync.schedule(snapshot());
    await sync.flush();

    expect(calls.creates).toHaveLength(1);
  });

  it("renames the Drive file when only the scene name changed", async () => {
    const { sync, calls, storage } = createSync();

    sync.schedule(snapshot());
    await vi.advanceTimersByTimeAsync(INTERVAL);

    sync.schedule(snapshot({ name: "Renamed" }));
    await vi.advanceTimersByTimeAsync(INTERVAL);

    expect(calls.updates).toHaveLength(0);
    expect(calls.renames).toEqual([
      { fileId: "file-1", name: "Renamed.excalidraw" },
    ]);
    expect(storage.read()?.name).toBe("Renamed.excalidraw");
  });

  it("renames and uploads together when both changed", async () => {
    const { sync, calls } = createSync();

    sync.schedule(snapshot());
    await vi.advanceTimersByTimeAsync(INTERVAL);

    sync.schedule(
      snapshot({
        name: "Renamed",
        elements: [{ id: "a" }] as unknown as SceneSnapshot["elements"],
      }),
    );
    await vi.advanceTimersByTimeAsync(INTERVAL);

    expect(calls.renames).toHaveLength(1);
    expect(calls.updates).toHaveLength(1);
  });

  it("keeps ownership when our own rename landed but the record lagged", async () => {
    const { sync, calls, storage, setOwnRenameLanded } = createSync();

    sync.schedule(snapshot());
    await vi.advanceTimersByTimeAsync(INTERVAL);

    // a previous attempt renamed the file, then the page reloaded before the
    // record was persisted: Drive holds the new name, localStorage the old one
    setOwnRenameLanded("Slice Two Test.excalidraw");

    sync.schedule(snapshot({ name: "Slice Two Test" }));
    await vi.advanceTimersByTimeAsync(INTERVAL);

    expect(storage.read()?.name).toBe("Slice Two Test.excalidraw");
    expect(storage.read()?.ownsName).toBe(true);
    expect(calls.renames).toHaveLength(0);
  });

  it("stops renaming once the Drive name was changed out of band", async () => {
    const { sync, calls, storage, setRemoteName } = createSync();

    sync.schedule(snapshot());
    await vi.advanceTimersByTimeAsync(INTERVAL);

    // someone renames the file in drive.google.com
    setRemoteName("Manual.excalidraw");

    sync.schedule(snapshot({ name: "Renamed" }));
    await vi.advanceTimersByTimeAsync(INTERVAL);

    // the guard sees a foreign name, adopts it, and gives up ownership
    expect(storage.read()?.name).toBe("Manual.excalidraw");
    expect(storage.read()?.ownsName).toBe(false);

    // a later scene rename must not fight the user
    const before = calls.renames.length;
    sync.schedule(snapshot({ name: "Renamed again" }));
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(calls.renames).toHaveLength(before);
  });

  it("renames immediately through renameNow, without the throttle", async () => {
    const { sync, calls, storage } = createSync();

    sync.schedule(snapshot());
    await vi.advanceTimersByTimeAsync(INTERVAL);

    await sync.renameNow(snapshot({ name: "On the go" }));

    expect(calls.renames).toEqual([
      { fileId: "file-1", name: "On the go.excalidraw" },
    ]);
    expect(storage.read()?.name).toBe("On the go.excalidraw");
    expect(storage.read()?.ownsName).toBe(true);
  });

  it("recreates the file when renameNow finds it deleted", async () => {
    const { sync, calls, storage, setMissing, states } = createSync();

    sync.schedule(snapshot());
    await vi.advanceTimersByTimeAsync(INTERVAL);
    const originalId = storage.read()!.fileId;

    setMissing(true);
    await sync.renameNow(snapshot({ name: "After delete" }));

    expect(storage.read()!.fileId).not.toBe(originalId);
    expect(storage.read()!.name).toBe("After delete.excalidraw");
    expect(calls.creates).toHaveLength(2);
    expect(states).toContain("saved");
  });

  it("recreates a deleted file during a normal flush instead of failing forever", async () => {
    const { sync, calls, storage, setMissing } = createSync();

    sync.schedule(snapshot());
    await vi.advanceTimersByTimeAsync(INTERVAL);
    const originalId = storage.read()!.fileId;

    // the user deletes it in Drive, then keeps drawing
    setMissing(true);
    sync.schedule(
      snapshot({
        elements: [{ id: "a" }] as unknown as SceneSnapshot["elements"],
      }),
    );
    await vi.advanceTimersByTimeAsync(INTERVAL);

    expect(calls.creates).toHaveLength(2);
    expect(storage.read()!.fileId).not.toBe(originalId);
  });

  it("recreates the file when renameNow finds it trashed", async () => {
    const { sync, calls, storage, setTrashed } = createSync();

    sync.schedule(snapshot());
    await vi.advanceTimersByTimeAsync(INTERVAL);
    const trashedId = storage.read()!.fileId;

    // trashed files still accept PATCH, which is exactly the trap
    setTrashed(true);
    await sync.renameNow(snapshot({ name: "Out of the trash" }));

    expect(storage.read()!.fileId).not.toBe(trashedId);
    expect(storage.read()!.name).toBe("Out of the trash.excalidraw");
    expect(calls.creates).toHaveLength(2);
  });

  it("does not recreate twice when a flush and a rename race", async () => {
    const { sync, calls, storage, setMissing } = createSync();

    sync.schedule(snapshot());
    await vi.advanceTimersByTimeAsync(INTERVAL);
    const before = storage.read()!.fileId;

    // the adopted file disappears; a throttled flush and a rename land together
    setMissing(true);
    sync.schedule(snapshot({ name: "Renamed while deleted" }));

    await Promise.all([
      sync.flush(),
      sync.renameNow(snapshot({ name: "Renamed while deleted" })),
    ]);

    const createsDuringRace = calls.creates.length - 1;
    expect(createsDuringRace).toBe(1);
    expect(storage.read()!.fileId).not.toBe(before);
    expect(storage.read()!.name).toBe("Renamed while deleted.excalidraw");
  });

  it("reports a missing file at startup instead of waiting for a write", async () => {
    const { sync, storage, setMissing } = createSync();

    sync.schedule(snapshot());
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(await sync.verifyAdoption()).toBe("ok");

    setMissing(true);
    expect(await sync.verifyAdoption()).toBe("missing");
    // the record is kept: the caller recreates on the next flush
    expect(storage.read()).not.toBeNull();
  });

  it("treats a trashed file as missing at startup", async () => {
    const { sync, setTrashed } = createSync();
    sync.schedule(snapshot());
    await vi.advanceTimersByTimeAsync(INTERVAL);

    setTrashed(true);
    expect(await sync.verifyAdoption()).toBe("missing");
  });

  it("refreshes the Drive name at startup without claiming a manual rename", async () => {
    const { sync, storage, setRemoteName } = createSync();
    sync.schedule(snapshot());
    await vi.advanceTimersByTimeAsync(INTERVAL);

    setRemoteName("Renamed by hand.excalidraw");
    expect(await sync.verifyAdoption()).toBe("ok");

    expect(storage.read()?.name).toBe("Renamed by hand.excalidraw");
    expect(storage.read()?.ownsName).toBe(false);
  });

  it("deletes the Drive copy and forgets the adoption", async () => {
    const { sync, calls, storage } = createSync();
    sync.schedule(snapshot());
    await vi.advanceTimersByTimeAsync(INTERVAL);
    const adopted = storage.read()!;

    await sync.deleteAdopted();

    expect(calls.deletes).toEqual([adopted.fileId]);
    expect(storage.read()).toBeNull();
  });

  it("holds the upload and reports a clash when another device wrote first", async () => {
    const { sync, calls, storage, setRemoteModifiedTime } = createSync();
    const clashes: any[] = [];
    // attach the clash hook the same way the controller does
    (sync as any).options.onClash = (info: any) => clashes.push(info);

    sync.schedule(snapshot());
    await vi.advanceTimersByTimeAsync(INTERVAL);
    const recordBefore = storage.read()!;

    // another device writes the file
    setRemoteModifiedTime("2026-11-30T00:00:09.000Z");

    sync.schedule(
      snapshot({
        elements: [{ id: "a" }] as unknown as SceneSnapshot["elements"],
      }),
    );
    await vi.advanceTimersByTimeAsync(INTERVAL);

    expect(clashes).toHaveLength(1);
    expect(calls.updates).toHaveLength(0);
    expect(storage.read()!.modifiedTime).toBe(recordBefore.modifiedTime);
    expect(sync.hasPendingClash()).toBe(true);
  });

  it("resolves a clash with Keep mine by overwriting", async () => {
    const { sync, calls, storage, setRemoteModifiedTime } = createSync();

    sync.schedule(snapshot());
    await vi.advanceTimersByTimeAsync(INTERVAL);
    setRemoteModifiedTime("2026-11-30T00:00:09.000Z");
    sync.schedule(
      snapshot({
        elements: [{ id: "a" }] as unknown as SceneSnapshot["elements"],
      }),
    );
    await vi.advanceTimersByTimeAsync(INTERVAL);

    await sync.resolveClash("mine");

    expect(calls.updates).toHaveLength(1);
    expect(storage.read()!.modifiedTime).toBe("2026-11-30T00:00:05.000Z");
    expect(sync.hasPendingClash()).toBe(false);
  });

  it("resolves a clash with Save as copy by adopting a new file", async () => {
    const { sync, calls, storage, setRemoteModifiedTime } = createSync();

    sync.schedule(snapshot());
    await vi.advanceTimersByTimeAsync(INTERVAL);
    const originalId = storage.read()!.fileId;

    setRemoteModifiedTime("2026-11-30T00:00:09.000Z");
    sync.schedule(
      snapshot({
        elements: [{ id: "a" }] as unknown as SceneSnapshot["elements"],
      }),
    );
    await vi.advanceTimersByTimeAsync(INTERVAL);

    await sync.resolveClash("copy");

    expect(calls.creates).toHaveLength(2);
    expect(storage.read()!.fileId).not.toBe(originalId);
    expect(storage.read()!.name).toMatch(/\(conflict .*\)\.excalidraw$/);
    expect(calls.updates).toHaveLength(0);
  });

  it("keeps the work pending and reports an error when the upload fails", async () => {
    const { client } = createFakeClient();
    const failing: DriveClient = {
      ...client,
      async createSceneFile() {
        throw new Error("quota exceeded");
      },
    };
    const storage = createMemoryDriveStorage();
    const states: { state: string; detail?: string }[] = [];
    const sync = new DriveSync({
      client: failing,
      storage,
      intervalMs: INTERVAL,
      serialize: () => "content",
      digest: (content: string) => content,
      onStateChange: (state, detail) => states.push({ state, detail }),
    });

    sync.schedule(snapshot());
    await sync.flush();

    expect(states.some((s) => s.state === "error")).toBe(true);
    expect(states.find((s) => s.state === "error")?.detail).toBe(
      "quota exceeded",
    );
    expect(sync.hasPendingWork()).toBe(true);
    expect(storage.read()).toBeNull();
  });

  it("looks up the folder only once per session", async () => {
    const { sync, calls, storage } = createSync();

    sync.schedule(snapshot({ name: "one" }));
    await vi.advanceTimersByTimeAsync(INTERVAL);

    // adoption lost (e.g. cleared browser data): a new file is created...
    storage.write(null);
    sync.schedule(snapshot({ name: "two" }));
    await vi.advanceTimersByTimeAsync(INTERVAL);

    expect(calls.creates).toHaveLength(2);
    // ...but the folder is not searched for again
    expect(calls.folders).toBe(1);
  });

  it("keeps the adopted record across a sign-out style reset", () => {
    const adopted: AdoptedFile = {
      fileId: "file-9",
      name: "Kept.excalidraw",
      modifiedTime: "2026-11-30T00:00:00.000Z",
      contentDigest: "abc",
      ownsName: true,
    };
    const { sync, storage } = createSync();

    storage.write(adopted);
    sync.resetSessionState();

    expect(storage.read()).toEqual(adopted);
  });
});
