# Notepad

A plain-text scratchpad on the UC-1. Keep as many pads as you like, search
across them, see word, character and line counts, and download a pad as a
`.txt` file or upload one as a new pad. Plain text only: for Markdown use
the Notes app. No network.

## Security model

- Pads are stored on the device only, one plain-text file each in the
  `pads` volume, plus a small index of titles and dates. They are not
  encrypted: anyone with the UC-1 storage can read them.
- Every save writes a temporary file and renames it over the old one, so
  a power loss leaves either the old pad or the new one, never half of
  each. A pad saved just before a power loss but missing from the index is
  picked up again at the next start.
- Pages are rendered on the device; the only script is the app's own
  `static/notepad.js` (Ctrl/Cmd+S to save, live counts, a warning before
  leaving unsaved changes). Everything works with scripts turned off.
- Form posts that a browser marks as coming from another site are refused.

## Environment

| Variable | Default in the image | Meaning |
| --- | --- | --- |
| `NOTEPAD_LISTEN` | `0.0.0.0:8080` | Listen address |
| `NOTEPAD_STATE` | `/data` | Pads directory (the `pads` volume) |

## Limitations

- A pad holds up to 1 MB of UTF-8 text; larger or binary files are refused.
- No autosave and no history: Save replaces the pad. If the same pad is
  open in two tabs, the last save wins.
- Times are shown in UTC, the device's clock.
