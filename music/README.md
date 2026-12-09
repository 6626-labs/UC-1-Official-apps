# Music

Your own songs and playlists, kept on this UC-1 and played in any browser.
Originals are stored byte for byte and never changed; details (title, artist,
album, cover) are kept beside them and can be edited. No account, no network,
no streaming, no downloading from websites, no DRM removal.

## What it does

- **Add music:** choose files or a folder, or drop them on the page. The browser
  reads the tags, the device stores the file. Uploads go in 4 MB parts and
  resume after an interruption. Exact duplicates are skipped.
- **Library:** Songs, Albums, Artists and Recently added; search and sort.
- **Playlists:** create, rename, reorder, remove, delete. Import and export as
  M3U8 (songs are matched by file name). Export a playlist or album as a ZIP.
- **Shuffle all**, and shuffle for any list. Every song plays once before any
  repeats.
- **Player:** queue, play next, repeat, seek, keyboard keys (Space, left and
  right arrows, N, P, /). The queue and place are kept, so another computer can
  carry on.
- **Pop out:** opens the player in its own small window, so music keeps playing
  while you use other apps. Only one window plays.
- **Recently deleted:** removed songs wait 30 days, then go for good.

## Formats

The browser decodes the audio; the UC-1 never converts or decodes it.

| Format | Kept | Plays in Chromium and Firefox (tested) |
|---|---|---|
| MP3 | yes | yes |
| AAC in M4A, raw AAC | yes | yes |
| FLAC | yes | yes |
| WAV | yes | yes |
| Ogg Vorbis, Opus | yes | yes |
| ALAC in M4A, AIFF | yes | no: kept, marked "cannot play on this computer", downloadable |
| WMA | refused | - |
| Protected files | refused | - |

Other browsers may differ. The app asks the browser what it can play.

## Limits

- 20,000 songs, 500 playlists, 10,000 songs per playlist, 1 GB per song.
- A 1 GB reserve is always kept free. An import that would use it is refused.
- Unplugging the UC-1 stops the music after what the browser already holds.
- Songs are not a backup. Keep another copy.

## Safety

- Tags, file names and playlist names are shown as text only.
- Cover pictures are accepted only as JPEG or PNG, and are redrawn in the browser
  before they reach the device.
- Links inside tags are never loaded.
- Songs are served as media under a policy that runs no script.
- Each person's library is separate; a request without a sign-in is refused.

## Build and test

```bash
cd music && npm test                 # tag readers and shuffle (node:test)
cd .. && go test ./music/ ./internal/uicheck/
```

The page has no build step: `music/static/` is served as it is.
