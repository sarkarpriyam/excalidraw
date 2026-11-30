import { afterEach, describe, expect, it, vi } from "vitest";

import { GoogleDriveClient } from "../../drive/DriveClient";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("DriveClient.deleteFile", () => {
  it("accepts the 204 No Content Drive answers with", async () => {
    globalThis.fetch = vi.fn(
      async () => new Response(null, { status: 204 }),
    ) as any;

    const client = new GoogleDriveClient(() => "token");

    await expect(client.deleteFile("file-1")).resolves.toBeUndefined();
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining("/files/file-1"),
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("still surfaces a real error status", async () => {
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ error: { message: "Insufficient scope" } }),
          {
            status: 403,
            headers: { "Content-Type": "application/json" },
          },
        ),
    ) as any;

    const client = new GoogleDriveClient(() => "token");

    await expect(client.deleteFile("file-1")).rejects.toThrow(
      "Insufficient scope",
    );
  });
});
