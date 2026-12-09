# Database

Browse and change the databases a UC-1 holds, from any computer's browser:
SQLite files on the device, and PostgreSQL or MySQL/MariaDB servers reached
over the network or through an SSH tunnel. Files never leave the device. No
AI, no telemetry.

This is version 0.1.0. Read first, changes behind an explicit switch:
SQLite files and server databases can be read and queried; writes are staged
in the page and saved in one transaction when the person chooses, in write mode
only.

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

- **SQL editor** (both kinds): CodeMirror with highlighting and completion of
  table and column names. One statement per run, Ctrl+Enter to run, Esc to
  cancel, the error with its line and column, `EXPLAIN`, saved queries and the
  last 200 runs. Export of a query or a table, as CSV (formulas guarded), JSON
  or SQL inserts, streamed.
- **Write mode** (both kinds, off by default): turned on per person and
  database, ends after 15 minutes idle or when turned off. Edit cells (Enter or
  F2, Escape drops, Delete sets NULL), add and delete rows, review the SQL that
  will run, save it as one transaction. Every change must touch exactly one
  row, or the whole batch is rolled back. A copy of a SQLite file is kept before
  its first change of a session and Restore puts it back. Tables without a key
  cannot be changed on a server; SQLite tables without one use their rowid.
- **Import CSV** into a new or an existing SQLite table (one transaction; a
  new table's columns are text).
- **Production connections** show a red tag and banner; write mode on one
  needs its name typed, and the server checks it.

## Server connections

- **Vault**: passwords, certificate authority files, SSH keys and pinned host
  keys live in one encrypted vault per person (`internal/vault`, Argon2id and
  XChaCha20-Poly1305). The passphrase is not stored; the vault locks after ten
  minutes idle or from the library. The page never receives a stored secret:
  it only learns that one is stored.
- **Connection form**: PostgreSQL or MySQL/MariaDB, host, port, database, user,
  password, encryption (verify certificate and host name by default; verify
  against an authority only; encrypt without checking; no encryption, the last
  two with a warning), certificate authority, production flag, SSH tunnel.
- **Test connection** says which step failed: `dns`, `address`, `tcp`, `ssh`,
  `hostkey`, `tls`, `login` or `database`. The message names no host, user or
  password.
- **Addresses**: every address is resolved and checked before it is used. This
  computer, the unspecified address and link-local addresses are refused, for
  the server and for the SSH host. Private LAN addresses are allowed. The
  connection dials the checked address, so a name cannot be pointed somewhere
  else in between. The far side of a tunnel is not checked.
- **SSH tunnel**: the host key must be pinned. An unknown key stops the
  connection before any login and the form shows its fingerprint to trust; a
  changed key blocks the connection until it is checked again.
- **Connections**: at most two open at a time, each closed after five minutes
  without use (a timer armed when it opens). Changing a connection's settings
  closes it.
- **Reading**: PostgreSQL shows the `public` schema; MySQL shows the database in
  the connection. Pages sort by the key when no sort is chosen, so paging is
  stable. Values come back as text, numbers exact, bytea as bytes.
- **Queries** run in a read-only transaction that is always rolled back.
  Cancel stops the statement on the server: PostgreSQL by a cancel request,
  MySQL by `KILL QUERY` on a second connection.
- **Encryption and LOAD DATA**: `LOAD DATA LOCAL` stays disabled on MySQL.
  Errors from the driver are not shown in full: only the sentence the engine
  gave, without host or password.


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
- Server connections: the vault is encrypted and opened only with the
  passphrase; a session key lasts while the browser is in use and ten minutes
  after. Nothing in a response carries a secret. Logs hold the kind of an error,
  never its text, SQL, values, host or user names.
- Writes are refused by the server unless the person is in write mode; SQL in
  the editor runs with a read-only transaction on a server, and with a
  writable connection in write mode on a SQLite file, where ATTACH, VACUUM INTO,
  views, triggers and extensions are still refused.

## State

```
/data/users/<hash of user id>/library.json     {"format":1, items, folders}
/data/users/<hash>/sqlite/<id>/db.sqlite       the database file
/data/users/<hash>/sqlite/<id>/snapshot.sqlite copy taken before the first change of a write session
/data/users/<hash>/sqlite/<id>/meta.json       saved queries and history (SQLite and servers)
/data/users/<hash>/vault.json                  server connections, sealed with the passphrase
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
| `GET api/db/{id}/download` | The database file (SQLite only) |
| `GET api/db/{id}/mode`, `POST api/db/{id}/mode` `{write, confirm?}` | Write mode for this browser session |
| `POST api/db/{id}/changes` `{changes, preview?}` | Preview or save staged changes |
| `POST api/db/{id}/restore`, `POST api/db/{id}/import?table=&create=` | Restore the copy; CSV import (SQLite) |
| `POST api/db/{id}/query` `{sql, queryId, explain, confirmed}`, `POST api/db/{id}/cancel` | Run one statement; cancel it |
| `POST api/db/{id}/export` | Streamed export of a query or a table |
| `GET api/vault`, `POST api/vault/create`, `POST api/vault/unlock`, `POST api/vault/lock` | The vault |
| `GET api/connections`, `POST api/connections`, `PUT`/`DELETE api/connections/{id}`, `POST api/connections/test` | Server connections (no secret comes back) |

A cell is `["n"]`, `["i","12"]`, `["r","1.5"]`, `["t","text"]`, `["t","start",bytes]`
when cut, `["t","",bytes,1]` when too big to read, or
`["b","first bytes in hex",bytes,"image/png"]`.

## Not built or not checked

- **MySQL/MariaDB** is built against the approved driver and its SQL is tested
  without a server; it has not been run against a MySQL or MariaDB server.
- **Server databases** show only one schema (PostgreSQL `public`, or the MySQL
  database). Triggers and functions are not listed for servers.
- **Server SQL editor** runs read-only; changes go through the grid. Saved
  queries and history for servers are kept with the library on the device,
  not in the vault.
- **Import** of CSV, and "Download the SQLite file", are SQLite only.
- **Whole values** above 1 MB are not downloaded; a whole value of a view or a
  WITHOUT ROWID table is not read (the grid shows the first 1,000 characters).
- **Not measured on the device**: the memory budget (idle under 15 MB, peak
  under 64 MB) and the 512 MB arm64 device itself have not been measured here;
  the development VM and the device still need that run before release.
- **TLS**: encrypted connections are built and their settings checked, but no
  test server with a certificate was run.

## Build and test

```
go vet ./database && go test ./database
go vet -tags e2e ./database      # the browser build (see policy_e2e.go)
go build -o /tmp/database-app ./database && DATABASE_STATE=/tmp/dbdata /tmp/database-app    # http://127.0.0.1:8315/
```

The page is plain files in `static/` (no bundle, no build step), embedded in
the binary. The image is built with `./build.sh database`.
