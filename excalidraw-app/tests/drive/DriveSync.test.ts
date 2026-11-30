import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMemoryDriveStorage } from "../../drive/DriveStorage";
import { DriveSync, sceneFileName } from "../../drive/DriveSync";

import type {
  DriveClient,
  DriveFileRef,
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

const createFakeClient = () => {
  const calls = {
    folders: 0,
    creates: [] as { name: string; folderId: string; content: string }[],
    updates: [] as { fileId: string; content: string }[],
  };
  let nextId = 1;

  const client: DriveClient = {
    async findOrCreateFolder() {
      calls.folders++;
      return "folder-1";
    },
    async createSceneFile(args) {
      calls.creates.push(args);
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
        name: "Untitled.excalidraw",
        modifiedTime: "2026-11-30T00:00:01.000Z",
      };
    },
  };

  return { client, calls };
};

const createSync = (
  overrides: Partial<ConstructorParameters<typeof DriveSync>[0]> = {},
) => {
  const { client, calls } = createFakeClient();
  const storage = createMemoryDriveStorage();
  const states: string[] = [];
  const sync = new DriveSync({
    client,
    storage,
    intervalMs: INTERVAL,
    // deterministic content: the test controls what "changed" means
    serialize: (snap: SceneSnapshot) =>
      `scene:${snap.name}:${snap.elements.length}`,
    onStateChange: (state) => states.push(state),
    ...overrides,
  });

  return { sync, calls, storage, states };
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
    expect(storage.read()?.fileId).toBe("file-1");
  });

  it("updates the adopted file instead of creating a second one", async () => {
    const { sync, calls, storage } = createSync();

    sync.schedule(snapshot());
    await vi.advanceTimersByTimeAsync(INTERVAL);

    sync.schedule(snapshot({ name: "Renamed", elements: [] }));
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

  it("fires once per throttle window, not per schedule call", async () => {
    const { sync, calls } = createSync();

    sync.schedule(snapshot());
    sync.schedule(snapshot({ name: "a" }));
    sync.schedule(snapshot({ name: "b" }));

    await vi.advanceTimersByTimeAsync(INTERVAL - 1);
    expect(calls.creates).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(calls.creates).toHaveLength(1);
    // the newest snapshot wins
    expect(calls.creates[0].content).toContain("scene:b");
  });

  it("flush() uploads without waiting for the throttle", async () => {
    const { sync, calls } = createSync();

    sync.schedule(snapshot());
    await sync.flush();

    expect(calls.creates).toHaveLength(1);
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
    const adopted: DriveFileRef = {
      fileId: "file-9",
      name: "Kept.excalidraw",
      modifiedTime: "2026-11-30T00:00:00.000Z",
    };
    const { sync, storage } = createSync();

    storage.write(adopted);
    sync.resetSessionState();

    expect(storage.read()).toEqual(adopted);
  });
});
