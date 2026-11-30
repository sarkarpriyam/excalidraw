import { describe, expect, it } from "vitest";

import {
  parseCookies,
  safeEqual,
  seal,
  serializeCookie,
  unseal,
} from "../../../api/drive/_lib/session";

const KEY = Buffer.from(
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "hex",
);

const payload = {
  refreshToken: "1//refresh-token-value",
  createdAt: 1796054400000,
};

describe("sealed session cookie", () => {
  it("round-trips the refresh token", () => {
    const sealed = seal(payload, KEY);

    expect(sealed.split(".")).toHaveLength(3);
    expect(sealed).not.toContain(payload.refreshToken);
    expect(unseal(sealed, KEY)).toEqual(payload);
  });

  it("rejects a payload sealed with another key", () => {
    const sealed = seal(payload, KEY);
    const otherKey = Buffer.from(
      "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
      "hex",
    );

    expect(unseal(sealed, otherKey)).toBeNull();
  });

  it("rejects a tampered payload", () => {
    const [iv, ciphertext, tag] = seal(payload, KEY).split(".");
    const flipped = Buffer.from(ciphertext, "base64url");
    flipped[0] = flipped[0] ^ 0xff;

    expect(
      unseal([iv, flipped.toString("base64url"), tag].join("."), KEY),
    ).toBeNull();
  });

  it("rejects garbage instead of throwing", () => {
    expect(unseal("nope", KEY)).toBeNull();
    expect(unseal("a.b.c", KEY)).toBeNull();
  });
});

describe("cookies", () => {
  it("marks the session cookie HttpOnly, SameSite=Lax and scoped to /", () => {
    const cookie = serializeCookie("excalidraw_drive_session", "v", {
      maxAgeSeconds: 60,
      secure: true,
    });

    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("Max-Age=60");
  });

  it("parses a cookie header", () => {
    expect(parseCookies("a=1; b=two; c=%3D")).toEqual({
      a: "1",
      b: "two",
      c: "=",
    });
    expect(parseCookies(undefined)).toEqual({});
  });

  it("compares CSRF state values in constant time", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});
