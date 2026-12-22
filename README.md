# herdr-files-plus

`files-plus`: a clone of the Herdr app's `files` mod with extras.

- Right-click a file or folder: **Save as… (Downloads)**, **Copy full path**, **Copy relative path**, **Reveal in Explorer** (local Windows only).
- **Upload**: the "Upload" button in the header (or right-click a folder → "Upload here…") opens a file picker and copies the chosen files into that folder; scp for remote machines. Existing names are never overwritten (`name (1).ext`).
- **Drag and drop**: drop files/folders from Explorer onto the list (root), a folder, or a file (its folder) to upload. Drag rows inside the tree onto a folder to move them (never overwrites; Move uses `move.ps1`, or `mv -n` on remote).
- Image preview via `stage.ps1`; downloads (local or scp from a remote machine) via `download.ps1`.

## Install
Copy these files into `%USERPROFILE%\.config\herdr-app\mods\files-plus\` (Herdr reloads mods within a second).
