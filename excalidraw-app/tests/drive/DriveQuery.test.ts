import { describe, expect, it } from "vitest";

import { buildSceneFilesQuery } from "../../drive/DriveClient";

describe("buildSceneFilesQuery", () => {
  it("lists only app-created scene files, excluding trashed ones", () => {
    const query = buildSceneFilesQuery();

    expect(query).toBe(
      "mimeType = 'application/vnd.excalidraw+json' and trashed = false",
    );
  });

  it("pushes the search term into the Drive query", () => {
    const query = buildSceneFilesQuery("  board ");

    expect(query).toBe(
      "name contains 'board' and mimeType = 'application/vnd.excalidraw+json' and trashed = false",
    );
  });

  it("escapes quotes so a name cannot break out of the query", () => {
    expect(buildSceneFilesQuery("o'brien")).toContain(
      "name contains 'o\\'brien'",
    );
    expect(buildSceneFilesQuery("a\\b")).toContain("name contains 'a\\\\b'");
  });

  it("treats a whitespace-only search as no search", () => {
    expect(buildSceneFilesQuery("   ")).not.toContain("name contains");
  });
});
