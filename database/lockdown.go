package main

import (
	"context"
	"database/sql"
	"errors"
	"net/url"
	"reflect"
	"strings"
	"unsafe"

	"modernc.org/libc"
	"modernc.org/sqlite"
	lib "modernc.org/sqlite/lib"
)

// Hostile files and hostile SQL are the normal case here, so every SQLite
// connection is locked down before anything reads it:
//
//   - the engine itself refuses ATTACH (the attached-database limit is 0),
//     which also stops VACUUM INTO and VACUUM, so no statement can reach
//     another file on the volume;
//   - an authorizer allows only reading and a short list of PRAGMAs, and
//     denies everything else (including temp_store_directory, mmap_size and
//     cache_size, which would change process-wide or memory settings);
//   - values over maxValue fail instead of filling memory;
//   - the schema is not trusted, extensions cannot load, and the file is
//     opened read-only.
//
// The driver has no public authorizer or interrupt call, so both reach the
// connection's handle through reflection on the driver's connection type.
// TestLockdown* fail loudly if an upgrade of the driver changes that.

const maxValue = 8 << 20 // longest string or blob SQLite may build or read

var allowedPragma = map[string]bool{
	"table_xinfo":      true,
	"table_info":       true,
	"table_list":       true,
	"index_list":       true,
	"index_info":       true,
	"index_xinfo":      true,
	"foreign_key_list": true,
	"quick_check":      true,
}

// authorize is the authorizer: read-only SQL and the allowed PRAGMAs.
func authorize(tls *libc.TLS, _ uintptr, code int32, a, _, _, _ uintptr) int32 {
	switch code {
	case lib.SQLITE_SELECT, lib.SQLITE_READ, lib.SQLITE_FUNCTION, lib.SQLITE_RECURSIVE, lib.SQLITE_TRANSACTION:
		return lib.SQLITE_OK
	case lib.SQLITE_PRAGMA:
		if allowedPragma[strings.ToLower(libc.GoString(a))] {
			return lib.SQLITE_OK
		}
	}
	return lib.SQLITE_DENY
}

// authorizeWrite is the authorizer of a writable session: rows and tables
// of this file may change. Views, triggers, ATTACH, DETACH, VACUUM and
// extensions stay refused, and so does everything not listed.
func authorizeWrite(tls *libc.TLS, _ uintptr, code int32, a, _, _, _ uintptr) int32 {
	switch code {
	case lib.SQLITE_SELECT, lib.SQLITE_READ, lib.SQLITE_FUNCTION, lib.SQLITE_RECURSIVE,
		lib.SQLITE_TRANSACTION, lib.SQLITE_SAVEPOINT,
		lib.SQLITE_INSERT, lib.SQLITE_UPDATE, lib.SQLITE_DELETE,
		lib.SQLITE_CREATE_TABLE, lib.SQLITE_DROP_TABLE, lib.SQLITE_ALTER_TABLE,
		lib.SQLITE_CREATE_INDEX, lib.SQLITE_DROP_INDEX:
		return lib.SQLITE_OK
	case lib.SQLITE_PRAGMA:
		if allowedPragma[strings.ToLower(libc.GoString(a))] {
			return lib.SQLITE_OK
		}
	}
	return lib.SQLITE_DENY
}

// funcPointer turns a Go function into a C function pointer, the way the
// driver itself registers its callbacks.
func funcPointer[T any](f T) uintptr {
	return *(*uintptr)(unsafe.Pointer(&struct{ f T }{f}))
}

// handle returns the connection's sqlite3 pointer.
func handle(c *sql.Conn) (uintptr, error) {
	var h uintptr
	err := c.Raw(func(driverConn any) error {
		v := reflect.ValueOf(driverConn)
		if v.Kind() != reflect.Pointer || v.Elem().Kind() != reflect.Struct {
			return errors.New("unexpected SQLite driver connection")
		}
		f := v.Elem().FieldByName("db")
		if !f.IsValid() || f.Kind() != reflect.Uintptr {
			return errors.New("unexpected SQLite driver connection")
		}
		h = uintptr(f.Uint())
		return nil
	})
	if err == nil && h == 0 {
		err = errors.New("closed SQLite connection")
	}
	return h, err
}

// lockdown applies the limits and the authorizer to a fresh connection. A
// writable session gets the write authorizer.
func lockdown(c *sql.Conn, write bool) error {
	if _, err := sqlite.Limit(c, lib.SQLITE_LIMIT_ATTACHED, 0); err != nil {
		return err
	}
	if _, err := sqlite.Limit(c, lib.SQLITE_LIMIT_LENGTH, maxValue); err != nil {
		return err
	}
	h, err := handle(c)
	if err != nil {
		return err
	}
	tls := libc.NewTLS()
	defer tls.Close()
	auth := authorize
	if write {
		auth = authorizeWrite
	}
	if rc := lib.Xsqlite3_set_authorizer(tls, h, funcPointer(auth), 0); rc != lib.SQLITE_OK {
		return errors.New("cannot set the SQLite authorizer")
	}
	return nil
}

// interruptOnDone makes the SQLite call running on c stop when ctx ends.
// The driver watches the context only until the first row arrives, so a
// query that returns a row and then loops would otherwise ignore a cancel.
func interruptOnDone(ctx context.Context, c *sql.Conn) (stop func() bool, err error) {
	h, err := handle(c)
	if err != nil {
		return nil, err
	}
	return context.AfterFunc(ctx, func() {
		tls := libc.NewTLS()
		defer tls.Close()
		lib.Xsqlite3_interrupt(tls, h)
	}), nil
}

// dsn builds a read-only SQLite URI for path with the memory settings of
// the app: a 4 MB page cache and no memory mapping.
func dsn(path string, readOnly bool) string {
	q := url.Values{}
	if readOnly {
		q.Set("mode", "ro")
	} else {
		q.Set("mode", "rw")
	}
	q.Set("_defensive", "1")
	for _, p := range []string{"trusted_schema(0)", "cache_size(-4096)", "mmap_size(0)", "busy_timeout(3000)"} {
		q.Add("_pragma", p)
	}
	if readOnly {
		q.Add("_pragma", "query_only(1)")
	}
	return fileURI(path) + "?" + q.Encode()
}

// fileURI is path as a SQLite "file:" URI.
func fileURI(path string) string {
	return "file:" + (&url.URL{Path: path}).EscapedPath()
}
