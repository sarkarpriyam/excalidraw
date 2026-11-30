# Hosted web application

The `excalidraw-app` package: the web application around the `@excalidraw/excalidraw` component. It owns everything the editor library deliberately does not — persistence, sharing, collaboration, and the Google Drive integration.

## Language

### Drawing state

**Scene**: The drawing the user is working on: its elements plus the app state needed to restore them. _Avoid_: Document, canvas, board, file

**Scene file**: A `.excalidraw` artifact holding one **Scene** as JSON. _Avoid_: export, save file, drawing file

**Local scene**: The single **Scene** this browser persists, independent of any cloud storage. _Avoid_: autosave slot, browser copy

### Google Drive mirror

**Drive folder**: The visible `Excalidraw` folder in the user's Drive that holds **Scene files** this app created. _Avoid_: sync folder, app folder

**Adopted file**: A **Scene file** whose id this browser has recorded as the home of the **Local scene**, so later saves overwrite it instead of creating a new one. _Avoid_: linked file, bound file, synced file

**Adoption**: The act of recording a **Scene file** as the **Adopted file**. It is what turns a one-off upload into continuity across visits and devices. _Avoid_: linking, pairing, binding

**Mirror**: Keeping the **Adopted file** equal to the **Local scene** without the user asking each time. _Avoid_: sync (too vague), backup, upload

**Drive session**: The server-held grant for one Google account, sealed into an HttpOnly cookie, from which short-lived access tokens are minted. _Avoid_: login, token, credentials

**Clash**: A **Scene file** whose Drive copy changed since this browser last wrote it, so overwriting it would discard someone else's work. _Avoid_: conflict, collision, race
