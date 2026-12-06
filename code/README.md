# Code

A lightweight code editor for projects kept on the UC-1. Editing runs in the
host browser with CodeMirror 6; the device only stores and serves files, so
it costs almost nothing there. No network.

It looks and works like VS Code without its heavy parts: no terminal,
extensions or language servers, so it stays light on the device and in the
browser.

- **Workbench**: activity bar, resizable sidebar (Ctrl+B), tabs with preview
  tabs, breadcrumbs, a status bar (cursor, indentation, line endings,
  language) and a welcome page. Follows the system light/dark appearance.
- **Explorer**: file tree with keyboard navigation, inline New File/Folder
  (paths like `src/lib/a.ts` create the folders) and rename (F2), right-click
  menus, drag to move, and drop files or whole folders from the computer to
  upload them.
- **Editor** (CodeMirror 6): VS Code colours and keys (multi-cursor with
  Alt+click and Ctrl+D, move/copy lines, toggle comment, folding), a floating
  find/replace widget with case/word/regex, indent guides, bracket matching,
  word suggestions, and indentation and line-ending detection.
- **Search** (Ctrl+Shift+F): project-wide find and replace with case, whole
  word, regular expressions and include/exclude filters, results grouped by
  file with a replace preview.
- **Quick open** (Ctrl+P) with fuzzy matching, `:line` to go to a line, and a
  **command palette** (Ctrl+Shift+P or F1).
- **Files**: save (Ctrl+S), save all, auto save, conflict detection when a
  file changed elsewhere, automatic reload of unchanged open files, image
  preview, download a file or a project as ZIP.
- **Source Control** (Ctrl+Shift+G): Git for any project — changes,
  side-by-side diffs, stage/unstage/discard, commit (Ctrl+Enter), branches,
  history. With the **Git app** installed and running, clone its
  repositories into projects, pull, push, and publish a project as a new
  repository. Git runs on the UC-1 (go-git, no git binary); Code reaches the
  Git app only through the platform's app link socket
  `/run/uc1/links/git.sock` (platform ADR-0019), so it still has no network.
- **Projects**: several projects in the workspace volume; open editors are
  restored per project. Settings (Ctrl+,) are kept in the browser.

Keys the browser reserves use Alt instead: Alt+W closes an editor, Alt+N
makes a new file, Alt+PageUp/PageDown switch editors.

## Security model

- All file access is confined to the workspace with Go's `os.Root`, so
  paths cannot escape it.
- Saves carry a hash of the content the editor started from; if the file
  changed on the device in the meantime, the save is refused instead of
  overwriting.
- The editor runs entirely in the browser from a bundle served by the app;
  nothing is loaded from the Internet.

## Environment

| Variable | Default in the image | Meaning |
| --- | --- | --- |
| `CODE_LISTEN` | `0.0.0.0:8080` | Listen address |
| `CODE_STATE` | `/data` | Workspace directory (the `workspace` volume) |
| `CODE_GIT_LINK` | `/run/uc1/links/git.sock` | Socket to the Git app (platform app link) |

## Editor bundle

`static/editor.js` and `static/editor.css` (about 360 KB gzipped together)
are built from `editor/` and committed, so building the image needs no Node.js. After changing `editor/`:

```sh
cd code/editor && npm ci && npm run build
```

CI fails if the committed bundle does not match a fresh build. Third-party
licenses are served at `/LICENSES.txt`.

## Limitations

- Large files are offered as downloads instead of opening in the editor.
- Uploads are limited by the platform proxy's 8 MB request cap.
- Pull is fast-forward only: when both sides changed, push to a new branch.
- Git operations run on the device: very large repositories are slow.
