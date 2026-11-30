import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  const calls = {
    folders: 0,
    creates: [] as { name: string; folderId: string; content: string }[],
    updates: [] as { fileId: string; content: string }[],
    renames: [] as { fileId: string; name: string }[],
    metadata: 0,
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
      return {
        fileId: `file-${nextId++}`,
        name: args.name,
        modifiedTime: "2026-11-30T00:00:00.000Z",
      };
    },
    async updateSceneFile({ fileId, content }) {
      calls.updates.push({ fileId, content });
      return {
        fileId,
        name: currentName,
        modifiedTime: "2026-11-30T00:00:01.000Z",
      };
    },
    async getFileRef(fileId) {
      calls.metadata++;
      return {
        fileId,
        name: currentName,
        modifiedTime: "2026-11-30T00:00:00.000Z",
        writtenName,
      };
    },
    async listSceneFiles() {
      return { files: [], nextPageToken: null };
    },
    async getSceneContent() {
      return "";
    },
    async renameFile({ fileId, name }) {
      calls.renames.push({ fileId, name });
      currentName = name;
      writtenName = name;
      return {
        fileId,
        name,
        modifiedTime: "2026-11-30T00:00:02.000Z",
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
