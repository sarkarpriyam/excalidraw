import { describe, expect, it } from "vitest";

import {
  currentPageToken,
  hasPreviousPage,
  initialPageState,
  nextPageState,
  pageNumber,
  previousPageState,
} from "../../drive/paging";

describe("Drive list paging", () => {
  it("starts on the first page with no cursor", () => {
    const state = initialPageState();

    expect(pageNumber(state)).toBe(1);
    expect(currentPageToken(state)).toBeNull();
    expect(hasPreviousPage(state)).toBe(false);
  });

  it("advances using the cursor Drive returned", () => {
    const state = nextPageState(initialPageState(), "cursor-A");

    expect(pageNumber(state)).toBe(2);
    expect(currentPageToken(state)).toBe("cursor-A");
    expect(hasPreviousPage(state)).toBe(true);
  });

  it("ignores the advance on the last page", () => {
    const state = nextPageState(initialPageState(), null);

    expect(pageNumber(state)).toBe(1);
    expect(currentPageToken(state)).toBeNull();
  });

  it("goes back to the remembered cursor, then forward again without refetching", () => {
    let state = nextPageState(initialPageState(), "cursor-A");
    state = nextPageState(state, "cursor-B");

    expect(currentPageToken(state)).toBe("cursor-B");

    state = previousPageState(state);
    expect(currentPageToken(state)).toBe("cursor-A");

    state = previousPageState(state);
    expect(currentPageToken(state)).toBeNull();

    // forward again reuses the stored cursor instead of a new API round trip
    state = nextPageState(state, "cursor-A2");
    expect(currentPageToken(state)).toBe("cursor-A2");
  });

  it("does nothing when going back from the first page", () => {
    const state = initialPageState();

    expect(previousPageState(state)).toEqual(state);
  });
});
