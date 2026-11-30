/**
 * Cursor paging for the "Open from Drive…" list.
 *
 * Drive hands out an opaque `nextPageToken` and no cursors for going back, so
 * the visited tokens are kept in a stack: page N's token is remembered the first
 * time we advance, which makes Previous free and repeatable.
 */
export type DrivePageState = {
  /** tokens[i] is the cursor for page i; page 0 has none. */
  tokens: (string | null)[];
  index: number;
};

export const initialPageState = (): DrivePageState => ({
  tokens: [null],
  index: 0,
});

/** Cursor for the page we are on, or null for the first page. */
export const currentPageToken = (state: DrivePageState): string | null =>
  state.tokens[state.index] ?? null;

export const hasPreviousPage = (state: DrivePageState): boolean =>
  state.index > 0;

/** Advance one page using the cursor Drive returned for this page. */
export const nextPageState = (
  state: DrivePageState,
  nextPageToken: string | null,
): DrivePageState => {
  if (!nextPageToken) {
    return state;
  }

  const tokens = [...state.tokens];
  tokens[state.index + 1] = nextPageToken;
  return { tokens, index: state.index + 1 };
};

export const previousPageState = (state: DrivePageState): DrivePageState => {
  if (!hasPreviousPage(state)) {
    return state;
  }
  return { tokens: state.tokens, index: state.index - 1 };
};

/** Human-facing page number, 1-based. */
export const pageNumber = (state: DrivePageState): number => state.index + 1;
