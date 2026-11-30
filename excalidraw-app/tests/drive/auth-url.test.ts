import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildAuthUrl } from "../../../api/drive/_lib/google";

import type { IncomingMessage } from "http";

const req = {
  headers: { host: "localhost:3001" },
} as unknown as IncomingMessage;

describe("buildAuthUrl", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.GOOGLE_CLIENT_ID = "client-id.apps.googleusercontent.com";
    delete process.env.DRIVE_REDIRECT_URI;
    process.env.DRIVE_APP_ORIGIN = "http://localhost:3001";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("asks for offline access so Google issues a refresh token", () => {
    const url = new URL(buildAuthUrl({ req, state: "state-1" }));

    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("response_type")).toBe("code");
  });

  it("scopes the request to the user's own app-created files", () => {
    const url = new URL(buildAuthUrl({ req, state: "state-1" }));

    expect(url.searchParams.get("scope")).toBe(
      "https://www.googleapis.com/auth/drive.file",
    );
  });

  it("points the redirect back at the callback endpoint", () => {
    const url = new URL(buildAuthUrl({ req, state: "state-1" }));

    expect(url.searchParams.get("redirect_uri")).toBe(
      "http://localhost:3001/api/drive/auth/callback",
    );
  });

  it("carries the CSRF state through", () => {
    const url = new URL(buildAuthUrl({ req, state: "abc123" }));

    expect(url.searchParams.get("state")).toBe("abc123");
  });
});
