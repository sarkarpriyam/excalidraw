import { useI18n } from "@excalidraw/excalidraw/i18n";
import { MainMenu } from "@excalidraw/excalidraw/index";
import React from "react";

import { useAtomValue, useSetAtom } from "../app-jotai";

import { driveController } from "./driveController";
import { DriveIcon } from "./DriveIcon";
import { driveDialogAtom, driveUiStateAtom } from "./DriveState";

const useStatusLabel = (status: string, lastSyncedAt: number | null) => {
  const { t } = useI18n();

  switch (status) {
    case "saving":
      return t("drive.status.saving");
    case "saved":
      return lastSyncedAt
        ? t("drive.status.saved", {
            time: new Date(lastSyncedAt).toLocaleTimeString(),
          })
        : t("drive.status.savedNoTime");
    case "error":
      return t("drive.status.error");
    case "idle":
      return t("drive.status.idle");
    case "paused":
      return t("drive.status.paused");
    default:
      return t("drive.status.signedOut");
  }
};

/**
 * MainMenu submenu for the Google Drive mirror. Hidden entirely when no OAuth
 * client id is configured (self-hosters).
 */
export const DriveMenu = React.memo(() => {
  const { t } = useI18n();
  const { status, detail, lastSyncedAt } = useAtomValue(driveUiStateAtom);
  const statusLabel = useStatusLabel(status, lastSyncedAt);
  const setDialog = useSetAtom(driveDialogAtom);
  const signedIn = driveController.isSignedIn();
  const mirroring = driveController.isMirroring();

  return (
    <MainMenu.Sub>
      <MainMenu.Sub.Trigger icon={DriveIcon}>
        {t("drive.title")}
      </MainMenu.Sub.Trigger>
      <MainMenu.Sub.Content className="excalidraw-main-menu-drive-submenu">
        <MainMenu.ItemCustom className="drive-menu-status">
          <span title={detail}>
            {detail ? `${statusLabel}: ${detail}` : statusLabel}
          </span>
        </MainMenu.ItemCustom>
        <MainMenu.Separator />
        <MainMenu.Item onSelect={() => setDialog("rename")}>
          {t("drive.action.rename")}
        </MainMenu.Item>
        {signedIn ? (
          <>
            <MainMenu.Item onSelect={() => setDialog("open")}>
              {t("drive.action.open")}
            </MainMenu.Item>
            {mirroring ? (
              <MainMenu.Item onSelect={() => void driveController.syncNow()}>
                {t("drive.action.syncNow")}
              </MainMenu.Item>
            ) : (
              <MainMenu.Item
                onSelect={() => void driveController.saveToDrive()}
              >
                {t("drive.action.saveToDrive")}
              </MainMenu.Item>
            )}
            <MainMenu.Separator />
            {mirroring && (
              <MainMenu.Item onSelect={() => setDialog("remove")}>
                {t("drive.action.remove")}
              </MainMenu.Item>
            )}
            <MainMenu.Item onSelect={() => void driveController.signOut()}>
              {t("drive.action.signOut")}
            </MainMenu.Item>
          </>
        ) : (
          <>
            <MainMenu.Separator />
            <MainMenu.Item onSelect={() => void driveController.signIn()}>
              {t("drive.action.signIn")}
            </MainMenu.Item>
          </>
        )}
      </MainMenu.Sub.Content>
    </MainMenu.Sub>
  );
});
