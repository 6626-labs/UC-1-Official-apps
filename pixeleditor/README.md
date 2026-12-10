# Pixel Editor

Pixel art with frames, layers and animation export. Drawing, playback and
export all run in the browser; the device stores the sprites. No network, no
AI, no account.

## Use

- **Library:** search, sort, grid or list. New sprite picks a size from 8 to
  64 pixels. Import takes a PNG, GIF or WebP up to 64 × 64 px; only its first
  frame comes in.
- **Editor:** pencil, eraser, fill, eyedropper, line, rectangle, ellipse,
  select and move. Undo and redo cover pixel edits. Layers can be shown or
  hidden. The timeline holds the frames, with Play, speed, loop and onion skin.
- **Export:** GIF (animated), APNG (animated) or a PNG sprite sheet, at 1× to
  16×, with a transparent, white or black background. The file downloads to the
  computer you are using.

Keys: P pencil, E eraser, G fill, I pick, L line, R rectangle, O ellipse,
M select, V move, Z zoom. Ctrl+Z undo, Ctrl+Shift+Z redo, Delete clears the
selection, Space plays, Ctrl+K searches commands.

## Limits (v1)

- Sprites are 8 to 64 pixels square, at most 120 frames and 8 layers, and
  about 3 MB of decoded pixels in all.
- Undo covers pixel edits only; adding or deleting frames and layers clears
  the history.
- GIF keeps transparency on or off; APNG keeps soft transparency.
- The palette is 16 colours per sprite; "Replace swatch" changes one.
- Recently deleted is not kept: deleting a sprite removes it at once.

## Storage

Each sprite is one JSON file in `$PIXELEDITOR_STATE/sprites/`, written
atomically. The app listens on `PIXELEDITOR_LISTEN` (default
`127.0.0.1:8080`).

## Test

```sh
go test ./pixeleditor
node --test pixeleditor/static/model.test.mjs pixeleditor/static/codec.test.mjs
```
