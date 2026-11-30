import { actionChangeProjectName } from "@excalidraw/excalidraw/actions/actionExport";
import { useExcalidrawActionManager } from "@excalidraw/excalidraw/components/App";
import { Dialog } from "@excalidraw/excalidraw/components/Dialog";
import { FilledButton } from "@excalidraw/excalidraw/components/FilledButton";
import { useUIAppState } from "@excalidraw/excalidraw/context/ui-appState";
import { useI18n } from "@excalidraw/excalidraw/i18n";
import React, { useCallback, useEffect, useRef, useState } from "react";

import { useAtom } from "../app-jotai";

import { driveController } from "./driveController";
import { driveClashAtom, driveDialogAtom } from "./DriveState";

import "./DriveDialogs.scss";

import {
  currentPageToken,
  hasPreviousPage,
  initialPageState,
  nextPageState,
  pageNumber,
  previousPageState,
} from "./paging";

import type { DrivePageState } from "./paging";
import type { DriveFileRef } from "./types";

const SEARCH_DEBOUNCE_MS = 300;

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
      // rename the Drive file immediately rather than after the 20s throttle
      void driveController.renameSceneFile(name);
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
 * API key), sorted by modified time and paged 5 at a time.
 *
 * Search and paging are both server-side: the Drive query carries the search
 * term and `pageToken`, so "next" always means "the next 5 matches" rather than
 * "the next 5 rows of an unfiltered list".
 */
const OpenDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { t, langCode } = useI18n();

  // `t` is a new function on every render; keeping it in an effect dependency
  // array refetches the list forever. Read it through a ref instead.
  const translate = useRef(t);
  translate.current = t;

  const [paging, setPaging] = useState<DrivePageState>(initialPageState);
  const [files, setFiles] = useState<DriveFileRef[] | null>(null);
  const [nextPageToken, setNextPageToken] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const timer = window.setTimeout(
      () => setDebouncedSearch(search.trim()),
      SEARCH_DEBOUNCE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [search]);

  // a new search starts from the first page; returning the same state on mount
  // avoids a second identical fetch
  useEffect(() => {
    setPaging((state) =>
      state.index === 0 && state.tokens.length === 1
        ? state
        : initialPageState(),
    );
  }, [debouncedSearch]);

  useEffect(() => {
    let cancelled = false;
    setFiles(null);
    setError(null);

    driveController
      .listFiles({
        pageToken: currentPageToken(paging),
        search: debouncedSearch || undefined,
      })
      .then((page) => {
        if (cancelled) {
          return;
        }
        setFiles(page.files);
        setNextPageToken(page.nextPageToken);
      })
      .catch((reason: any) => {
        if (cancelled) {
          return;
        }
        setError(reason?.message ?? translate.current("drive.open.listFailed"));
      });

    return () => {
      cancelled = true;
    };
  }, [paging, debouncedSearch, reloadKey]);

  const goNext = () =>
    setPaging((state) => nextPageState(state, nextPageToken));

  const goPrevious = () => setPaging(previousPageState);

  const open = useCallback(
    async (file: DriveFileRef) => {
      setOpening(file.fileId);
      setError(null);
      try {
        await driveController.openFile(file);
        onClose();
      } catch (reason: any) {
        setError(reason?.message ?? t("drive.open.openFailed"));
        setOpening(null);
      }
    },
    [onClose, t],
  );

  const pageLabel = t("drive.open.page", {
    page: String(pageNumber(paging)),
  });

  return (
    <Dialog
      onCloseRequest={onClose}
      title={t("drive.open.title")}
      size="regular"
    >
      <div className="drive-dialog">
        <input
          className="TextInput drive-dialog__search"
          type="search"
          value={search}
          placeholder={t("drive.open.searchPlaceholder")}
          onChange={(event) => setSearch(event.target.value)}
          aria-label={t("drive.open.searchPlaceholder")}
        />

        {!files && !error && <p>{t("drive.open.loading")}</p>}
        {error && (
          <p className="drive-dialog__error" role="alert">
            {error}
          </p>
        )}
        {files && files.length === 0 && (
          <p>
            {debouncedSearch
              ? t("drive.open.noMatches", { query: debouncedSearch })
              : t("drive.open.empty")}
          </p>
        )}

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

        <div className="drive-dialog__footer">
          <div className="drive-dialog__pager">
            <button
              type="button"
              className="drive-dialog__secondary"
              onClick={goPrevious}
              disabled={!hasPreviousPage(paging) || opening !== null}
            >
              {t("drive.open.previous")}
            </button>
            <span className="drive-dialog__page-label">{pageLabel}</span>
            <button
              type="button"
              className="drive-dialog__secondary"
              onClick={goNext}
              disabled={!nextPageToken || opening !== null}
            >
              {t("drive.open.next")}
            </button>
          </div>
          <button
            type="button"
            className="drive-dialog__secondary"
            onClick={() => setReloadKey((key) => key + 1)}
            disabled={opening !== null}
          >
            {t("drive.open.refresh")}
          </button>
        </div>
      </div>
    </Dialog>
  );
};

const RemoveDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await driveController.removeDriveCopy();
      onClose();
    } catch (reason: any) {
      setError(reason?.message ?? t("drive.open.openFailed"));
      setBusy(false);
    }
  };

  return (
    <Dialog
      onCloseRequest={onClose}
      title={t("drive.remove.title")}
      size="small"
    >
      <div className="drive-dialog">
        <p>{t("drive.remove.description")}</p>
        {error && (
          <p className="drive-dialog__error" role="alert">
            {error}
          </p>
        )}
        <div className="drive-dialog__actions">
          <FilledButton
            label={t("drive.remove.confirm")}
            onClick={() => void remove()}
            size="medium"
          />
          <button
            type="button"
            className="drive-dialog__secondary"
            onClick={onClose}
            disabled={busy}
          >
            {t("drive.remove.cancel")}
          </button>
        </div>
      </div>
    </Dialog>
  );
};

/**
 * The clash dialog: the Drive copy changed since our last write, so overwriting
 * it would discard someone else's work. The user picks.
 */
const ClashDialog: React.FC<{
  info: { fileName: string; remoteModifiedTime: string | null };
  onDone: () => void;
}> = ({ info, onDone }) => {
  const { t, langCode } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const choose = async (choice: "mine" | "theirs" | "copy") => {
    setBusy(choice);
    setError(null);
    try {
      await driveController.resolveClash(choice);
      onDone();
    } catch (reason: any) {
      setError(reason?.message ?? t("drive.open.openFailed"));
      setBusy(null);
    }
  };

  return (
    <Dialog onCloseRequest={onDone} title={t("drive.clash.title")} size="small">
      <div className="drive-dialog">
        <p>
          {t("drive.clash.description", {
            name: info.fileName,
            time: formatTimestamp(info.remoteModifiedTime, langCode),
          })}
        </p>
        {error && (
          <p className="drive-dialog__error" role="alert">
            {error}
          </p>
        )}
        <div className="drive-dialog__actions drive-dialog__actions--stacked">
          <FilledButton
            label={t("drive.clash.keepMine")}
            onClick={() => void choose("mine")}
            size="medium"
          />
          <button
            type="button"
            className="drive-dialog__secondary"
            onClick={() => void choose("theirs")}
            disabled={busy !== null}
          >
            {t("drive.clash.openTheirs")}
          </button>
          <button
            type="button"
            className="drive-dialog__secondary"
            onClick={() => void choose("copy")}
            disabled={busy !== null}
          >
            {t("drive.clash.saveCopy")}
          </button>
        </div>
      </div>
    </Dialog>
  );
};

/** Mounts whichever Drive dialog is open. Rendered by the host app. */
export const DriveDialogs = React.memo(() => {
  const [dialog, setDialog] = useAtom(driveDialogAtom);
  const [clash, setClash] = useAtom(driveClashAtom);

  if (clash) {
    return <ClashDialog info={clash} onDone={() => setClash(null)} />;
  }

  if (!dialog) {
    return null;
  }

  const close = () => setDialog(null);

  if (dialog === "rename") {
    return <RenameDialog onClose={close} />;
  }

  if (dialog === "remove") {
    return <RemoveDialog onClose={close} />;
  }

  return <OpenDialog onClose={close} />;
});
