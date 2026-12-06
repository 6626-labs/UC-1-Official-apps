# Files

Your files on the UC-1, from any browser. Upload one or several files,
download them, make folders, rename, move and delete, sort by name, size or
date, and search by name. The page shows how much space is used and free.
Server-rendered pages, no JavaScript. No network.

## Security model

- Files are stored on the UC-1's `files` volume, never on the host. Pages
  and downloads are sent with `Cache-Control: no-store`.
- Every path is checked name by name (no `..`, `/`, `\`, NUL or control
  characters, no names starting with a dot, at most 255 bytes) and every
  file operation goes through an `os.Root` opened on the volume, so nothing
  outside it can be reached. Symlinks are never followed or listed.
- Downloads are always `application/octet-stream` attachments with
  `X-Content-Type-Options: nosniff` and a sandboxing CSP: an uploaded HTML
  or SVG file is never shown inside the app.
- Uploads are streamed to a temporary file on the same volume, flushed to
  disk and only then renamed into place, so a power loss leaves the whole
  file or nothing. Nothing is overwritten: a name that is taken gets a
  number (`report (2).pdf`), and rename and move refuse to replace anything.
- Deleting asks for confirmation. State-changing requests from other sites
  are refused.

## Environment

| Variable | Default in the image | Meaning |
| --- | --- | --- |
| `FILES_LISTEN` | `0.0.0.0:8080` | Listen address |
| `FILES_STATE` | `/data` | Storage directory (the `files` volume): files in `files/`, unfinished uploads in `tmp/` |

## Limitations

- Uploads are limited by the platform proxy's 8 MB request cap, for all the
  files of one upload together. Larger files cannot be uploaded yet.
- Names starting with a dot (hidden files) cannot be created; uploaded ones
  are saved with `_` in place of the dot.
- A folder shows at most 10,000 items and a search at most 200 results.
- No previews: every file is a download.
- Times are shown in UTC.
