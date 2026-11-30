import {
  DRIVE_API_BASE,
  DRIVE_FILES_PAGE_SIZE,
  DRIVE_FOLDER_MIME_TYPE,
  DRIVE_RESUMABLE_THRESHOLD_BYTES,
  DRIVE_SCENE_MIME_TYPE,
  DRIVE_UPLOAD_BASE,
} from "./constants";

import type {
  DriveClient,
  DriveFilePage,
  DriveFileRef,
  SceneFileContent,
} from "./types";

type TokenProvider = () => Promise<string> | string;

export class DriveRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "DriveRequestError";
  }
}

/** True when Drive says the file is gone (deleted in drive.google.com). */
export const isDriveNotFound = (error: unknown): boolean =>
  error instanceof DriveRequestError && error.status === 404;

const escapeQueryValue = (value: string) =>
  value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");

/**
 * Drive query for the "Open from Drive…" list. Search is pushed to Drive rather
 * than filtering client-side, so a page of N is N matches — not N rows minus
 * whatever a local filter removed.
 */
export const buildSceneFilesQuery = (search?: string): string => {
  const parts = [`mimeType = '${DRIVE_SCENE_MIME_TYPE}'`, "trashed = false"];
  const term = search?.trim();
  if (term) {
    parts.unshift(`name contains '${escapeQueryValue(term)}'`);
  }
  return parts.join(" and ");
};

const parseFileRef = (data: any): DriveFileRef => ({
  fileId: data.id,
  name: data.name,
  modifiedTime: data.modifiedTime ?? null,
  // a trashed file still answers PATCH/GET, so callers must check this or they
  // will happily "rename" a file the user deleted
  trashed: data.trashed === true,
  writtenName:
    typeof data.appProperties?.excalidrawName === "string"
      ? data.appProperties.excalidrawName
      : null,
});

/** Byte length without decoding; `content.length` would undercount UTF-8. */
const byteLength = (content: string) => new Blob([content]).size;

const createBoundary = () =>
  `excalidraw-drive-${Math.random().toString(36).slice(2)}${Date.now().toString(
    36,
  )}`;

const buildMultipartBody = (
  metadata: Record<string, unknown>,
  content: string,
): { body: Blob; contentType: string } => {
  const boundary = createBoundary();
  const body = new Blob([
    `--${boundary}\r\n`,
    "Content-Type: application/json; charset=UTF-8\r\n\r\n",
    JSON.stringify(metadata),
    "\r\n",
    `--${boundary}\r\n`,
    `Content-Type: ${DRIVE_SCENE_MIME_TYPE}\r\n\r\n`,
    content,
    "\r\n",
    `--${boundary}--`,
  ]);

  return {
    body,
    contentType: `multipart/related; boundary=${boundary}`,
  };
};

/**
 * Google Drive REST client.
 *
 * Two upload shapes are needed because Drive rejects simple/multipart uploads
 * above 5 MiB, and a scene with inlined images routinely exceeds that:
 *   - multipart  -> metadata + content in one request (small scenes)
 *   - resumable  -> initiate, then PUT the bytes (large scenes)
 * Both are implemented here so callers never think about the threshold.
 */
export class GoogleDriveClient implements DriveClient {
  constructor(private readonly getToken: TokenProvider) {}

  private async request(
    url: string,
    init: RequestInit,
    { raw = false }: { raw?: boolean } = {},
  ): Promise<any> {
    const token = await this.getToken();
    const response = await fetch(url, {
      ...init,
      headers: {
        ...(init.headers as Record<string, string>),
        Authorization: `Bearer ${token}`,
      },
    });

    if (!response.ok) {
      let detail = "";
      try {
        const payload = await response.json();
        detail = payload?.error?.message ?? "";
      } catch {
        // non-JSON error body; status is all we have
      }
      throw new DriveRequestError(
        detail || `Drive request failed (${response.status})`,
        response.status,
      );
    }

    if (raw) {
      return response;
    }

    // DELETE and some PATCHes answer 204 with an empty body; response.json()
    // rejects on that, which used to surface as a bogus sync error
    if (response.status === 204) {
      return null;
    }

    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }

  /**
   * Field mask used everywhere: we only ever need identity, display name and
   * the concurrency token (`modifiedTime`).
   */
  private static readonly FIELDS = "id,name,modifiedTime,appProperties,trashed";

  async findOrCreateFolder(name: string): Promise<string> {
    const query = [
      `name = '${escapeQueryValue(name)}'`,
      `mimeType = '${DRIVE_FOLDER_MIME_TYPE}'`,
      "trashed = false",
    ].join(" and ");

    const url = `${DRIVE_API_BASE}/files?q=${encodeURIComponent(
      query,
    )}&spaces=drive&fields=${encodeURIComponent("files(id,name)")}&pageSize=10`;

    const found = await this.request(url, { method: "GET" });
    const existing = found?.files?.[0]?.id;
    if (existing) {
      return existing;
    }

    const created = await this.request(`${DRIVE_API_BASE}/files?fields=id`, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify({ name, mimeType: DRIVE_FOLDER_MIME_TYPE }),
    });

    return created.id;
  }

  async createSceneFile({
    name,
    content,
    folderId,
  }: SceneFileContent & { folderId: string }): Promise<DriveFileRef> {
    const metadata = {
      name,
      mimeType: DRIVE_SCENE_MIME_TYPE,
      parents: [folderId],
      appProperties: { excalidrawName: name },
    };

    if (byteLength(content) > DRIVE_RESUMABLE_THRESHOLD_BYTES) {
      return this.resumableUpload({
        url: `${DRIVE_UPLOAD_BASE}/files`,
        metadata,
        content,
      });
    }

    const { body, contentType } = buildMultipartBody(metadata, content);
    const result = await this.request(
      `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=${encodeURIComponent(
        GoogleDriveClient.FIELDS,
      )}`,
      { method: "POST", headers: { "Content-Type": contentType }, body },
    );

    return parseFileRef(result);
  }

  async updateSceneFile({
    fileId,
    content,
  }: {
    fileId: string;
    content: string;
  }): Promise<DriveFileRef> {
    if (byteLength(content) > DRIVE_RESUMABLE_THRESHOLD_BYTES) {
      return this.resumableUpload({
        url: `${DRIVE_UPLOAD_BASE}/files/${fileId}`,
        metadata: null,
        content,
      });
    }

    const result = await this.request(
      `${DRIVE_UPLOAD_BASE}/files/${fileId}?uploadType=media&fields=${encodeURIComponent(
        GoogleDriveClient.FIELDS,
      )}`,
      {
        method: "PATCH",
        headers: { "Content-Type": DRIVE_SCENE_MIME_TYPE },
        body: content,
      },
    );

    return parseFileRef(result);
  }

  /** Metadata only. The rename guard uses this to spot an out-of-band rename. */
  async getFileRef(fileId: string): Promise<DriveFileRef> {
    const result = await this.request(
      `${DRIVE_API_BASE}/files/${fileId}?fields=${encodeURIComponent(
        GoogleDriveClient.FIELDS,
      )}`,
      { method: "GET" },
    );

    return parseFileRef(result);
  }

  /**
   * One page of scene files this app created, newest first. `drive.file` means
   * we only ever see our own files, so no folder scoping is needed.
   */
  async listSceneFiles({
    pageSize = DRIVE_FILES_PAGE_SIZE,
    pageToken,
    search,
  }: {
    pageSize?: number;
    pageToken?: string | null;
    search?: string;
  } = {}): Promise<DriveFilePage> {
    const params = new URLSearchParams({
      q: buildSceneFilesQuery(search),
      spaces: "drive",
      orderBy: "modifiedTime desc",
      pageSize: String(pageSize),
      fields: "nextPageToken,files(id,name,modifiedTime,trashed)",
    });

    if (pageToken) {
      params.set("pageToken", pageToken);
    }

    const found = await this.request(`${DRIVE_API_BASE}/files?${params}`, {
      method: "GET",
    });

    return {
      files: (found?.files ?? []).map(parseFileRef),
      nextPageToken: found?.nextPageToken ?? null,
    };
  }

  /** Raw scene JSON, used by "Open from Drive…". */
  async getSceneContent(fileId: string): Promise<string> {
    const response: Response = await this.request(
      `${DRIVE_API_BASE}/files/${fileId}?alt=media`,
      { method: "GET" },
      { raw: true },
    );

    return response.text();
  }

  async deleteFile(fileId: string): Promise<void> {
    await this.request(`${DRIVE_API_BASE}/files/${fileId}`, {
      method: "DELETE",
    });
  }

  /** Rename without touching content. */
  async renameFile({
    fileId,
    name,
  }: {
    fileId: string;
    name: string;
  }): Promise<DriveFileRef> {
    const result = await this.request(
      `${DRIVE_API_BASE}/files/${fileId}?fields=${encodeURIComponent(
        GoogleDriveClient.FIELDS,
      )}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json; charset=UTF-8" },
        body: JSON.stringify({
          name,
          appProperties: { excalidrawName: name },
        }),
      },
    );

    return parseFileRef(result);
  }

  /**
   * Initiate-then-PUT. The Location header of the initiate response is the
   * upload session URL; Drive exposes it through CORS, so no proxy is needed.
   */
  private async resumableUpload({
    url,
    metadata,
    content,
  }: {
    url: string;
    metadata: Record<string, unknown> | null;
    content: string;
  }): Promise<DriveFileRef> {
    const token = await this.getToken();
    const initiate = await fetch(
      `${url}?uploadType=resumable&fields=${encodeURIComponent(
        GoogleDriveClient.FIELDS,
      )}`,
      {
        method: metadata ? "POST" : "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Type": DRIVE_SCENE_MIME_TYPE,
        },
        body: JSON.stringify(metadata ?? {}),
      },
    );

    if (!initiate.ok) {
      throw new DriveRequestError(
        `Drive refused to start a resumable upload (${initiate.status})`,
        initiate.status,
      );
    }

    const sessionUrl = initiate.headers.get("Location");
    if (!sessionUrl) {
      throw new Error("Drive did not return an upload session URL");
    }

    const upload = await fetch(sessionUrl, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": DRIVE_SCENE_MIME_TYPE,
      },
      body: content,
    });

    if (!upload.ok) {
      throw new DriveRequestError(
        `Drive upload failed (${upload.status})`,
        upload.status,
      );
    }

    return parseFileRef(await upload.json());
  }
}
