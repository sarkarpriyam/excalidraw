import { atom } from "../app-jotai";

import type { ClashInfo } from "./DriveSync";
import type { DriveSyncState } from "./types";

export type DriveUiState = {
  status: DriveSyncState;
  /** Human-readable failure detail; only set for `error`. */
  detail?: string;
  lastSyncedAt: number | null;
};

export const driveUiStateAtom = atom<DriveUiState>({
  status: "signed-out",
  lastSyncedAt: null,
});

/** Which Drive dialog is open, if any. Hosted at app level so it survives the
 * menu closing. */
export const driveDialogAtom = atom<"rename" | "open" | "remove" | null>(null);

/** Set when the Drive copy changed underneath the app and needs a decision. */
export const driveClashAtom = atom<ClashInfo | null>(null);
