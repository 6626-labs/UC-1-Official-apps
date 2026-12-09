# Database

Browse SQLite databases kept on the UC-1 from any computer's browser:
tables, structure, sorting, filters, pictures and JSON in cells. Files never
leave the device. No network, no AI, no telemetry.

This is version 0.1.0: **read only SQLite**. Editing, a SQL editor, export of
results and servers (PostgreSQL, MySQL) are planned and not built.

## What it does

- **Library**: databases on the device, one level of folders, search,
  rename, duplicate, move, download the file, Recently deleted (restore,
  delete permanently; purged after 30 days). New empty database.
- **Import** a `.db`, `.sqlite` or `.sqlite3` file: sent in 4 MB pieces
  (the proxy caps requests at 8 MB), then checked on the device
  (`quick_check`) while the page shows progress. A file in WAL mode is
  switched to the rollback journal so that a download is always one complete
  file; copy a database's `-wal` file into it first (a checkpoint) or its
  newest changes are not in the import.
- **Schema tree**: tables, views, indexes and triggers; click an index or a
  trigger to read its definition.
- **Table view**: pages of 200 rows, sort by a column, filters (equals,
  contains, greater, less, is NULL, is not NULL), hide columns, follow a
  foreign key to the row it points at, the row count of the filter, keyboard
  selection and copy as tab-separated text.
- **Structure view**: columns, types, defaults, primary and foreign keys,
  indexes and the definition.
- **Cell panel**: the full value (up to 1 MB), JSON re-indented without
  rounding large numbers, a hex view of blobs, a picture preview for PNG,
  JPEG, GIF and WebP (decided from the file's bytes, never SVG or HTML).
- **Search commands** (Ctrl+K): commands and tables.

Values are shown exactly: 64-bit integers are sent as text, NULL differs from
the text "NULL" and from an empty string, and numbers come back as stored.

## Limits that protect a 512 MB device

| Limit | Value |
|---|---|
| Requests at a time | 1 (a second waits 3 s, then is told "busy") |
| Time for one request | 30 s (count of rows: 10 s) |
| Rows per page | 200; fewer if the page would pass 2 MB |
| Cell sent to the grid | 1,000 characters; the whole value on request up to 1 MB |
| String or blob SQLite may build | 8 MiB |
| SQLite page cache | 4 MB; no memory mapping; temp files on the data volume |
| Objects listed in the tree | 5,000 |

A sorted page far into a big table is read by streaming past the earlier rows,
because SQLite's own sort for a large offset needed minutes where streaming
takes seconds (measured on a 1.3 GB, 6.2-million-row file).

## Security

Every file and every name in it is treated as hostile.

- The page places data with `textContent` and safe DOM calls only; a test
  fails the build if a page script uses `innerHTML` and the like.
- Each SQLite connection is opened read-only, with the attached-database
  limit set to 0 (so `ATTACH`, `VACUUM INTO` and `VACUUM` fail and no
  statement can reach another file on the volume), an authorizer that allows
  only reading and a short list of `PRAGMA`s, `trusted_schema` off, and
  string and blob lengths capped. A cancelled or timed-out request interrupts
  SQLite itself, also after the first row.
- The SQLite driver offers no public call for the authorizer or the
  interrupt, so both reach the connection's handle by reflection; tests fail
  if a driver upgrade changes that.
- Identifiers only reach SQL after matching the file's own schema and are
  quoted; values are always parameters.
- Downloads are attachments with `nosniff`. Every response is `no-store`.
  Writes need `application/json` and pass the same-origin guard.
- Each person's library is separate (keyed by a hash of the platform user
  id); ids are never paths.

## State

```
/data/users/<hash of user id>/library.json     {"format":1, items, folders}
/data/users/<hash>/sqlite/<id>/db.sqlite       the database file
/data/uploads/<id>.part                        partial imports, cleared at start
/data/tmp/                                     SQLite temporary files, cleared at start
```

`SQLITE_TMPDIR` must point at the data volume: `/tmp` is memory here, and a
big sort that spilled there was killed in testing. The manifest sets it, and
the app restarts itself with it when it is missing.

## API (relative to `/apps/database/`)

| Method and path | Does |
|---|---|
| `GET api/library` | Items, Recently deleted, folders |
| `POST api/library/items` | New empty database `{name, folder}` |
| `PATCH api/library/items/{id}` | `{name?, folder?, deleted?}` |
| `POST api/library/items/{id}/duplicate`, `DELETE api/library/items/{id}` | Copy; delete for good (only from Recently deleted) |
| `POST api/library/folders`, `PATCH`/`DELETE api/library/folders/{id}` | Folders |
| `POST api/uploads` `{name,size}`, `PUT api/uploads/{id}?offset=`, `POST api/uploads/{id}/finish`, `GET`/`DELETE api/uploads/{id}` | Chunked import with progress |
| `GET api/db/{id}/schema`, `GET api/db/{id}/table?name=`, `GET api/db/{id}/object?name=` | Tree, structure, any definition |
| `POST api/db/{id}/rows`, `POST api/db/{id}/count`, `POST api/db/{id}/cell` | A page, its row count, one whole value |
| `GET api/db/{id}/download` | The database file |

A cell is `["n"]`, `["i","12"]`, `["r","1.5"]`, `["t","text"]`, `["t","start",bytes]`
when cut, `["t","",bytes,1]` when too big to read, or
`["b","first bytes in hex",bytes,"image/png"]`.

## Not built yet

SQL editor, saved queries and history; writing and staged edits; CSV import
and export of results; PostgreSQL and MySQL connections with an SSH tunnel;
the full download of a single value above 1 MB; WITHOUT ROWID and view cells
cannot be read whole (they show their first 1,000 characters).

## Build and test

```
go vet ./database && go test ./database
go build -o /tmp/database-app ./database && DATABASE_STATE=/tmp/dbdata /tmp/database-app    # http://127.0.0.1:8315/
```

The page is plain files in `static/` (no bundle, no build step), embedded in
the binary. The image is built with `./build.sh database`.
