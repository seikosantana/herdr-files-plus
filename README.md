# herdr-files-plus

A richer **Files** panel for the Herdr app: right-click actions, path copying, upload, and drag and drop. It is a clone of Herdr's built-in `files` mod with extras, and works on local folders and on remote machines reached over ssh.

## Features

| | |
|---|---|
| **Right-click menu** | On any file or folder: *Download*, *Save as…*, *Copy full path*, *Copy relative path*, *Reveal in Explorer* (local files on Windows) |
| **Save as** | Header button or right-click → *Save as…*. Type the source (absolute, or relative to the panel's folder, on the space's machine) and where to save it on this computer (absolute, `~`, or relative to Downloads) |
| **Progress** | Downloads from a remote machine show a bar at the bottom of the panel with the size copied, the total and the percentage |
| **Upload** | The **Upload** button in the panel header opens a file picker. Right-click a folder → *Upload here…* to target it |
| **Drag and drop in** | Drop files or folders from Explorer onto the list (current folder), onto a folder (that folder), or onto a file (the folder that holds it) |
| **Drag and drop to move** | Drag a row onto a folder in the tree to move it there |
| **Remote machines** | Upload and download go through `scp`, moves through `mv -n` |
| **Everything from the original** | Lazy tree, git status marks, syntax-highlighted read-only previews, image previews |

Names are never overwritten. An upload that collides becomes `name (1).ext`, and a move onto an existing name is skipped and reported.

## Requirements

- Herdr app, on **Windows** (upload, download, move and image preview use PowerShell)
- For remote spaces: `ssh` and `scp` (the Windows OpenSSH client is enough), with key-based login to the machine

## Install

```powershell
git clone https://github.com/seikosantana/herdr-files-plus "$env:USERPROFILE\.config\herdr-app\mods\files-plus"
```

Herdr reloads mods on its own, within a second. Then use `files-plus` wherever you want the panel (see Herdr's layouts and `AGENTS.md` in `%USERPROFILE%\.config\herdr-app`). The repo's `.gitignore` leaves out `gpui-kit.d.ts` and `jsconfig.json`, which Herdr writes into the folder itself.

To update, run `git pull` in that folder.

## Files

| File | Role |
|---|---|
| `main.js` | The mod: tree, previews, menu popup, upload, drag and drop, move |
| `upload.ps1` | File picker (or dropped paths) → local copy or `scp` |
| `move.ps1` | Safe local move (no overwrite, never into itself) |
| `download.ps1` | Copy to Downloads, with `scp` for remote files |
| `stage.ps1` | Stages an image so the preview can draw it |

## Limitations

- Dragging inside the tree always **moves**; there is no copy modifier yet.
- Dragging a row out to Explorer is marked as a file drag, but is not tested for remote files.
- Windows only for now.
- Remote moves assume a POSIX shell on the remote.

## Credits

Based on the `files` mod that ships with the Herdr app (version 0.1.21). The tree, previews and git status logic are theirs; the menu, upload, drag and drop and move are added here. Not affiliated with Herdr.
