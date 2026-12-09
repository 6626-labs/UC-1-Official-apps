# Photos

Your photos and short videos on the UC-1, browsed by day and by album. No
account and no network. Originals are kept byte for byte; the app adds
albums, captions, tags and favourites beside them.

**It must not be the only copy.** This UC-1 is not a backup. Keep another
copy of anything you cannot lose.

## What it does

- **Import:** add files or a folder by button, or drop them on the page.
  Resumable: unplug or close the page, then choose the same files again.
  Exact duplicates are skipped. Files that are not photos or videos are
  refused with a plain reason.
- **Timeline:** newest first, grouped by day from the capture date. The
  browser reads the date and camera from the file header; without one the
  file's date is used.
- **Albums:** a photo can be in several albums without being copied.
- **Viewer:** one photo or video at a time, with details and export.
- **Search:** names, captions, tags, albums, camera and date.
- **Export:** a ZIP of the originals, with an option to remove location and
  other details from the copies (JPEG and PNG). The stored files never change.
- **Recently deleted:** 30 days, then removed for good when the app next opens.
- **Storage:** a meter, and a warning before an import that will not fit.
  One gigabyte is always kept free.

## Limits

- **HEIC (iPhone) photos** are stored but show a placeholder, because most
  browsers cannot display them. Export them to open them elsewhere.
- **Videos** play only in browsers that support their format (MP4 and WebM).
  MOV files are stored and can be exported.
- **Export is one request.** A very large ZIP can run past the platform's
  60-second request limit; export fewer photos at a time.
- **Unfinished uploads** keep their partial bytes until you choose the file
  again or discard it.
- **Import needs the page's script.** Browsing works without it.
- **Not built:** the link to the Photo Editor, and the app link that needs it.

## How it works

- The browser makes the previews (up to 320 px, at most 256 KB), reads the
  capture date and camera from the header of each file, and sends the file in
  4 MB parts. The device confirms each part with its offset.
- The device checks each whole file with SHA-256 and the first bytes. A file
  is accepted only if it is JPEG, PNG, GIF, WebP, MP4, WebM or QuickTime, by
  content. Anything else is refused, and SVG is never accepted.
- Originals are served with `default-src 'none'; sandbox` and `nosniff`.
  Pages allow media only from this app.
- Each person's photos are in their own folder, named by a hash of their
  platform user id. A second person sees nothing of the first's.

Layout under the state folder:

```
users/<hash>/media/<id>         the original, unchanged
users/<hash>/thumbs/<id>.jpg    the preview
users/<hash>/items/<id>.json    one record per photo: name, date, caption, tags
users/<hash>/albums/<id>.json   one record per album
users/<hash>/uploads/           unfinished uploads (<id>.json, .part, .thumb)
```

## Measured (Stage 0, amd64 laptop, Go 1.27)

Generated records, not device files:

| Photos | Load at start | Heap after load | Timeline page |
|---|---|---|---|
| 10,000 | 0.12 s | 5.5 MB | 3.4 MB, 53 ms |
| 20,000 | 0.22 s | 9.8 MB | 6.7 MB, 104 ms |

Import in Chromium on the same laptop: 31 generated files (about 1 MB each)
in 3.1 s. Not measured: arm64, the UC-1 itself, and HEIC decoding.

## Build and test

```
cd photos && go test ./...
PHOTOS_STAGE0=10000 go test -run TestStage0Scale -v ./
```

The repository's `internal/uicheck` test covers the top bar, fonts, colours
and hover rules for this app.
