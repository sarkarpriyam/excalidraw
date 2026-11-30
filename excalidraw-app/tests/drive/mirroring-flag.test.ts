import { beforeEach, describe, expect, it } from "vitest";

import {
  isMirroringEnabled,
  setMirroringEnabled,
} from "../../drive/DriveStorage";

describe("mirroring flag", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("mirrors by default", () => {
    expect(isMirroringEnabled()).toBe(true);
  });

  it("stays off after the user removes the Drive copy", () => {
    setMirroringEnabled(false);

    expect(isMirroringEnabled()).toBe(false);
    // survives a reload: the flag lives in localStorage, not memory
    expect(window.localStorage.getItem("excalidraw-drive-paused")).toBe("1");
  });

  it("turns back on when the user saves to Drive again", () => {
    setMirroringEnabled(false);
    setMirroringEnabled(true);

    expect(isMirroringEnabled()).toBe(true);
    expect(window.localStorage.getItem("excalidraw-drive-paused")).toBeNull();
  });
});
