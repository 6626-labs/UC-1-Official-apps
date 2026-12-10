# Books

Your EPUB ebooks, kept on this UC-1 and read in any browser. A digital library
with folders, tags, favourites, bookmarks and highlights, and a reader that
keeps your place. Books are stored exactly as they were added. The whole library
exports as one ZIP, with no account and no network.

## What it does

- **Add books:** choose EPUB files or drop them on the page. Books go up in 4 MB
  parts and resume after an interruption. The same book is never added twice.
  A file that is not an EPUB is refused.
- **Library:** grid of covers or a list; search by title, author or tag; sort by
  title, author, recently added or recently read.
- **Folders and tags:** one folder per book; any number of tags. Rename, merge or
  remove tags and folders. Removing a folder keeps its books.
- **Favourites and status:** favourites, in progress, finished.
- **Selection:** tick several books to favourite, mark finished, move to a folder,
  add a tag, or delete.
- **Recently deleted:** a deleted book waits 30 days and can be restored before it
  goes for good.
- **Reader:** contents from the book's own table of contents; text size and column
  width; links between chapters work; the place is saved as you read.
- **Bookmarks and highlights:** bookmark the place you are at; highlight a
  selection in one of four colours and add a note. Both are listed in the side
  panel and kept with the book.
- **Export:**
  - *Export library* (toolbar) downloads one ZIP: every book as an EPUB, plus
    `library.json` with folders, tags, favourites, places, bookmarks and highlights.
  - *Export notes* (reader) downloads one book's bookmarks and highlights as Markdown.
  - *Download EPUB* gives back the original file.

## Reading and safety

Chapters are cleaned on the device before they reach the browser: scripts, styles,
frames and forms are removed; links to other websites are shown as plain text and
are not followed; pictures are shown only when they are inside the book. Publisher
stylesheets are not used, so every book reads in the same type.

Only EPUB files are accepted. DRM-protected books are not supported and are not
unlocked.

## Limits

- Books up to 200 MB each; up to 5,000 books.
- Search inside a book uses the browser's own find (Ctrl+F) on the current chapter.
- Bookmarks and highlights are placed by text position. If a book file is replaced
  by a different edition, their positions may not match.

## Memory

Nothing is kept in memory between requests. Chapters are read one at a time, from
the book file on the device. The app idles well under its 15 MB budget.

## Storage layout

Each person has a folder on the device holding one `<id>.epub` and one `<id>.json`
record per book, plus `folders.json`, `positions.json` and `prefs.json`.
Deleting the app's volume deletes everything.

## Build

```sh
./build.sh books          # arm64 image, local only
./build.sh books --push   # multi-arch image, pushed, digest written to manifest.json
```

Tests: `go test ./books`.
