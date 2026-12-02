# File Tools

Tools for sharing files without leaking what is in them. Everything runs on
the UC-1 and nothing is stored. No network.

- **Metadata**: see and remove metadata in
  - JPEG, PNG, WebP, GIF (lossless; orientation and colour profile are kept)
  - PDF (info dictionary, XMP, document ID, scripts, earlier revisions)
  - Office and OpenDocument (properties, reviewer names anonymized, rsids,
    ZIP timestamps)
  - MP4/MOV (in place: location, camera model, dates)

  Every scrubbed file is inspected again so you can see what is left.
- **Redaction**: PDF pages are rasterized with poppler and rebuilt as an
  image-only PDF, so redacted text is really gone. Text search marks matching
  words using `pdftotext` word boxes.
- **Hashes**: MD5, SHA-1, SHA-256, SHA-512, with a `SHA256SUMS` export.
- **PDF**: merge, extract pages, pictures to PDF, flatten.

## Security model

- Files are kept in memory or in `/tmp` (tmpfs in the container) only while
  a task runs; nothing is written to a volume.
- Results are one-time downloads that expire after 10 minutes.
- Redaction removes the content under the marks, not just covers it.
- The container has no network.

## Environment

| Variable | Default in the image | Meaning |
| --- | --- | --- |
| `FILETOOLS_LISTEN` | `0.0.0.0:8080` | Listen address |
| `FILETOOLS_TMP` | `/tmp` | Scratch directory (tmpfs) |

The image is Alpine with `poppler-utils` for `pdftoppm` and `pdftotext`.

## Limitations

- Redacted PDFs are images: text cannot be selected or searched afterwards.
- HEIC photos are not supported.
- Uploads are limited by the platform proxy's 8 MB request cap.
