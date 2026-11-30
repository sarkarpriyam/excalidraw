import { atom } from "../app-jotai";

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
