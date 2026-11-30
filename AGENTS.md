# Guidelines

- For new DOM/browser API usage, use `app.ownerDocument` and `app.ownerWindow` instead of globals; without `app`, derive them from the mounted node's `ownerDocument` and its `defaultView`.
- When overriding properties of an existing type, prefer `Merge<Base, Overrides>` from `@excalidraw/common/utility-types` over `Omit<Base, keyof Overrides> & Overrides`.

# Crowdin (translations)

Crowdin is the source of truth for `packages/excalidraw/locales/*.json` (except `en.json`). The GitHub integration reads `en.json` from `master` (Crowdin branch `master`, hence `-b master` on every CLI command) and pushes translations to `l10n_master`; edits committed straight to locale files are overwritten on its next sync.

Workflow for changing translations:

1. Check out `l10n_master` and pull. Older locale files would be imported as extra translations and can override translators' newer fixes.
2. Edit the locale JSON files; keep `{{placeholders}}` and tags intact.
3. Upload each edited language: `crowdin upload translations -b master -l <lang> --import-eq-suggestions --preserve-hierarchy`.
   - `--preserve-hierarchy` is required: without it the CLI looks for `en.json` at the root of the Crowdin branch and fails ("Source file … does not exist"), even though `--dryrun` passes.
   - `-l` takes one language (repeated flags keep only the last); without it, every language is uploaded.
   - `--import-eq-suggestions` keeps translations identical to the English source (key names like `Ctrl`, `Tab`, product names); otherwise Crowdin skips them as untranslated.
   - Uploads land as unapproved suggestions. A string with an approved translation keeps exporting the approved one, so changing an approved translation also needs an approval (Crowdin editor, or the API: add the translation, then `POST /approvals`).
4. Sync back: `crowdin download -b master` in the same checkout. The output matches the integration's files byte for byte, so its next sync finds nothing to push.
5. Check `git diff`: the edited files should match your edits exactly (a mismatch means Crowdin still exports another translation). Commit and push to `l10n_master`; CI recomputes `percentages.json`.

# Fork maintenance

This is a personal fork of `excalidraw/excalidraw`, kept in sync with upstream and extended with local features. Upstream contributions are out of scope: no PRs, issues, or comments are sent to `excalidraw/excalidraw`.

- `origin` → `sarkarpriyam/excalidraw`: this fork, the push target
- `upstream` → `excalidraw/excalidraw`: source of updates, read-only

`master` is upstream plus local commits, so it diverges permanently:

```bash
git fetch upstream
git merge upstream/master      # on master
git push origin master
```

- Never push to `upstream`; `remote.pushDefault` and `branch.master.pushRemote` both point at `origin`.
- Working directly on `master` is fine. There is no upstream PR flow to keep clean, so features can be committed as they land.
- After merging upstream, run `yarn install` (the lockfile and workspaces change often) and `yarn test:typecheck`.
- Issues, triage and domain docs are configured for this fork in `docs/agents/`; read those before creating issues or writing docs.

## Agent skills

### Issue tracker

Issues live in this fork's GitHub Issues, `sarkarpriyam/excalidraw`. See `docs/agents/issue-tracker.md`.

### Triage labels

Five canonical labels, names unchanged from the defaults. See `docs/agents/triage-labels.md`.

### Domain docs

Multi-context: per-package `GLOSSARY.md` files behind a root `GLOSSARY-MAP.md`. See `docs/agents/domain.md`.
