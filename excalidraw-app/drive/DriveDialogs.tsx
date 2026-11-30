import { actionChangeProjectName } from "@excalidraw/excalidraw/actions/actionExport";
import { useExcalidrawActionManager } from "@excalidraw/excalidraw/components/App";
import { useUIAppState } from "@excalidraw/excalidraw/context/ui-appState";
import { Dialog } from "@excalidraw/excalidraw/components/Dialog";
import { FilledButton } from "@excalidraw/excalidraw/components/FilledButton";
import { useI18n } from "@excalidraw/excalidraw/i18n";
import React, { useEffect, useRef, useState } from "react";

import { useAtom } from "../app-jotai";

import { driveController } from "./driveController";
import { driveDialogAtom } from "./DriveState";

import "./DriveDialogs.scss";

import type { DriveFileRef } from "./types";

const formatTimestamp = (iso: string | null, locale: string) =>
  iso ? new Date(iso).toLocaleString(locale) : "";

/**
 * Rename the drawing. The scene name is the single source of truth: the Drive
 * file is renamed from it by DriveSync (guarded), so the UI never talks to
 * Drive directly.
 */
const RenameDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { t } = useI18n();
  const appState = useUIAppState();
  const actionManager = useExcalidrawActionManager();
  const [value, setValue] = useState(appState.name ?? "");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.select();
  }, []);

  const submit = () => {
    const name = value.trim();
    if (name && name !== appState.name) {
      actionManager.executeAction(actionChangeProjectName, "ui", name);
      // rename now rather than after the 20s throttle
      void driveController.syncNow();
    }
    onClose();
  };

  return (
    <Dialog
      onCloseRequest={onClose}
      title={t("drive.rename.title")}
      size="small"
    >
      <div className="drive-dialog">
        <p>{t("drive.rename.description")}</p>
        <input
          ref={inputRef}
          className="TextInput"
          type="text"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              submit();
            }
          }}
          aria-label={t("drive.rename.title")}
        />
        <div className="drive-dialog__actions">
          <FilledButton
            label={t("drive.rename.save")}
            onClick={submit}
            size="medium"
          />
          <button
            type="button"
            className="drive-dialog__secondary"
            onClick={onClose}
          >
            {t("drive.rename.cancel")}
          </button>
        </div>
      </div>
    </Dialog>
  );
};

/**
 * "Open from Drive…": our own list of app-created scene files (no Picker, no
 * API key). Opening pushes the current scene first — see DriveController.openFile.
 */
const OpenDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { t, langCode } = useI18n();
  const [files, setFiles] = useState<DriveFileRef[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);

  const load = React.useCallback(() => {
    setError(null);
    setFiles(null);
    driveController
      .listFiles()
      .then(setFiles)
      .catch((reason: any) =>
        setError(reason?.message ?? t("drive.open.listFailed")),
      );
  }, [t]);

  useEffect(load, [load]);

  const open = async (file: DriveFileRef) => {
    setOpening(file.fileId);
    setError(null);
    try {
      await driveController.openFile(file);
      onClose();
    } catch (reason: any) {
      setError(reason?.message ?? t("drive.open.openFailed"));
      setOpening(null);
    }
  };

  return (
    <Dialog
      onCloseRequest={onClose}
      title={t("drive.open.title")}
      size="regular"
    >
      <div className="drive-dialog">
        {!files && !error && <p>{t("drive.open.loading")}</p>}
        {error && (
          <p className="drive-dialog__error" role="alert">
            {error}
          </p>
        )}
        {files && files.length === 0 && <p>{t("drive.open.empty")}</p>}
        {files && files.length > 0 && (
          <ul className="drive-file-list">
            {files.map((file) => (
              <li key={file.fileId}>
                <button
                  type="button"
                  className="drive-file-list__item"
                  onClick={() => void open(file)}
                  disabled={opening !== null}
                  data-file-id={file.fileId}
                >
                  <span className="drive-file-list__name">
                    {file.name.replace(/\.excalidraw$/i, "")}
                  </span>
                  <span className="drive-file-list__meta">
                    {opening === file.fileId
                      ? t("drive.open.opening")
                      : formatTimestamp(file.modifiedTime, langCode)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="drive-dialog__actions">
          <button
            type="button"
            className="drive-dialog__secondary"
            onClick={load}
          >
            {t("drive.open.refresh")}
          </button>
        </div>
      </div>
    </Dialog>
  );
};

/** Mounts whichever Drive dialog is open. Rendered by the host app. */
export const DriveDialogs = React.memo(() => {
  const [dialog, setDialog] = useAtom(driveDialogAtom);

  if (!dialog) {
    return null;
  }

  const close = () => setDialog(null);

  if (dialog === "rename") {
    return <RenameDialog onClose={close} />;
  }

  return <OpenDialog onClose={close} />;
});
