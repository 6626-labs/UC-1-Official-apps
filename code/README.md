# Code

A lightweight code editor for projects kept on the UC-1. Editing runs in the
host browser with CodeMirror 6; the device only stores and serves files, so
it costs almost nothing there. No network.

Features: projects in a workspace volume, quick open (Ctrl+P), search across
a project, upload files, download a project as ZIP.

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

## Editor bundle

`static/editor.js` (about 350 KB gzipped) is built from `editor/` and
committed, so building the image needs no Node.js. After changing `editor/`:

```sh
cd code/editor && npm ci && npm run build
```

CI fails if the committed bundle does not match a fresh build. Third-party
licenses are served at `/LICENSES.txt`.

## Limitations

- Large files are offered as downloads instead of opening in the editor.
- Uploads are limited by the platform proxy's 8 MB request cap.
- Code cannot open repositories from the Git app yet (no cross-app storage).
