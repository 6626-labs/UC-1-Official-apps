// Database: browse SQLite files kept on this device. The database work runs
// on the device, because the browser cannot open a database file or a TCP
// connection; the page only draws the pages of results it is sent.
package main

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"flag"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/hold"
	"github.com/6626-labs/UC-1-Official-apps/internal/vault"
	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

//go:embed static
var static embed.FS

const (
	csp          = web.SelfScript
	maxJSON      = 1 << 20
	queryTimeout = 30 * time.Second
	countTimeout = 10 * time.Second
	settleAfter  = 5 * time.Second
)

func main() {
	listen := flag.String("listen", web.EnvOr("DATABASE_LISTEN", "127.0.0.1:8315"), "listen address")
	state := flag.String("state", web.EnvOr("DATABASE_STATE", "databasedata"), "state directory")
	health := flag.Bool("health", false, "exit 0 when /healthz answers")
	flag.Parse()
	if *health {
		os.Exit(web.HealthCheck(*listen))
	}
	if os.Getenv("GOMEMLIMIT") == "" {
		debug.SetMemoryLimit(32 << 20)
	}
	// SQLite spills big sorts to temporary files. /tmp is memory here, so
	// they must go to the data volume; SQLite reads this at start, so a
	// start without it runs the program again with it.
	if os.Getenv("SQLITE_TMPDIR") == "" {
		abs, err := filepath.Abs(*state)
		if err == nil {
			tmp := filepath.Join(abs, "tmp")
			if os.MkdirAll(tmp, 0o700) == nil {
				_ = os.Setenv("SQLITE_TMPDIR", tmp)
				if err := syscall.Exec("/proc/self/exe", os.Args, os.Environ()); err != nil {
					log.Printf("cannot restart with SQLITE_TMPDIR: %v", err)
				}
			}
		}
	}
	h, err := newHandler(*state)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("database listening on %s", *listen)
	log.Fatal(web.Serve(*listen, h))
}

type app struct {
	store   *store
	uploads *uploads
	slot    chan struct{} // one query at a time
	writes  writeSessions // write mode, by user and database
	vmu     sync.Mutex    // the vault file and its connections
	vaults  *vault.Sessions
	rmu     sync.Mutex         // open server connections
	remotes map[string]*remote // by item id, at most maxRemotes
	policy  addressPolicy
	qmu     sync.Mutex
	running map[string]context.CancelFunc // by user and query id, for cancel
	trimMu  sync.Mutex
	trim    *time.Timer
	page    []byte
	assets  http.Handler
}

// defaultPolicy is the address policy of the device. Only the end-to-end
// build (tag e2e) changes it, so that the browser test can reach a database
// on this computer; the device build never does.
var defaultPolicy addressPolicy = deviceAddressPolicy

func newHandler(state string) (http.Handler, error) {
	return newHandlerWith(state, defaultPolicy)
}

// newHandlerWith is newHandler with the address policy for server
// connections. Tests may use another policy; the device uses the default.
func newHandlerWith(state string, pol addressPolicy) (http.Handler, error) {
	s, err := openStore(state)
	if err != nil {
		return nil, err
	}
	files, err := fs.Sub(static, "static")
	if err != nil {
		return nil, err
	}
	index, err := fs.ReadFile(files, "index.html")
	if err != nil {
		return nil, err
	}
	a := &app{
		store:   s,
		uploads: newUploads(s),
		slot:    make(chan struct{}, 1),
		vaults:  &vault.Sessions{Cookie: "uc1_database_vault", Path: web.EnvOr("DATABASE_BASE", "/apps/database/"), Idle: vaultIdle},
		policy:  pol,
		page:    []byte(strings.Replace(string(index), "<!--bar-->", web.BarHTML("Database", "./"), 1)),
		assets:  http.StripPrefix("/static/", http.FileServerFS(files)),
	}
	return a.routes(), nil
}

// ---- plumbing ---------------------------------------------------------------

// settle gives memory back to the system a few seconds after the last
// request. It runs once after activity and never while the app is idle, so
// the app sits near its idle size between uses.
func (a *app) settle() {
	a.trimMu.Lock()
	defer a.trimMu.Unlock()
	if a.trim == nil {
		a.trim = time.AfterFunc(settleAfter, debug.FreeOSMemory)
		return
	}
	a.trim.Reset(settleAfter)
}

type userHandler func(w http.ResponseWriter, r *http.Request, user string)

func (a *app) routes() http.Handler {
	mux := http.NewServeMux()
	// handle wraps a route: headers, the person, and for writes the JSON
	// content type that a plain HTML form cannot send.
	handle := func(pattern string, fn userHandler) {
		write := !strings.HasPrefix(pattern, "GET ")
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			web.Headers(w, csp)
			ct := r.Header.Get("Content-Type")
			if write && !(r.Method == http.MethodPut && strings.HasPrefix(ct, "application/octet-stream")) &&
				!strings.HasPrefix(ct, "application/json") && !strings.HasPrefix(ct, "text/csv") {
				http.Error(w, "send application/json", http.StatusUnsupportedMediaType)
				return
			}
			user := r.Header.Get("X-Platform-User-Id")
			if user == "" {
				user = r.Header.Get("X-Platform-Username")
			}
			if user == "" {
				user = "local"
			}
			fn(w, r, user)
			a.settle()
		})
	}
	mux.HandleFunc("GET /healthz", web.Healthz)
	page := func(w http.ResponseWriter, _ *http.Request) {
		web.Headers(w, csp)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write(a.page)
	}
	mux.HandleFunc("GET /{$}", page)
	mux.HandleFunc("GET /style.css", func(w http.ResponseWriter, _ *http.Request) {
		web.Headers(w, csp)
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
		_, _ = w.Write([]byte(web.CSS))
	})
	mux.HandleFunc("GET /static/", func(w http.ResponseWriter, r *http.Request) {
		web.Headers(w, csp)
		a.assets.ServeHTTP(w, r)
	})

	handle("GET /api/library", a.library)
	handle("POST /api/library/items", a.newItem)
	handle("PATCH /api/library/items/{id}", a.patchItem)
	handle("POST /api/library/items/{id}/duplicate", a.duplicateItem)
	handle("DELETE /api/library/items/{id}", a.purgeItem)
	handle("POST /api/library/folders", a.newFolder)
	handle("PATCH /api/library/folders/{id}", a.patchFolder)
	handle("DELETE /api/library/folders/{id}", a.deleteFolder)

	handle("POST /api/uploads", a.startUpload)
	handle("GET /api/uploads/{id}", a.uploadStatus)
	handle("PUT /api/uploads/{id}", a.uploadChunk)
	handle("POST /api/uploads/{id}/finish", a.finishUpload)
	handle("DELETE /api/uploads/{id}", a.dropUpload)

	handle("GET /api/db/{id}/schema", a.dbSchema)
	handle("GET /api/db/{id}/table", a.dbTable)
	handle("GET /api/db/{id}/object", a.dbObject)
	handle("POST /api/db/{id}/rows", a.dbRows)
	handle("POST /api/db/{id}/count", a.dbCount)
	handle("POST /api/db/{id}/cell", a.dbCell)
	handle("GET /api/db/{id}/download", a.dbDownload)
	handle("POST /api/db/{id}/query", a.dbQuery)
	handle("POST /api/db/{id}/cancel", a.dbCancel)
	handle("POST /api/db/{id}/export", a.dbExport)
	handle("GET /api/db/{id}/meta", a.dbMeta)
	handle("POST /api/db/{id}/saved", a.dbSaveQuery)
	handle("DELETE /api/db/{id}/saved/{sid}", a.dbDeleteSaved)
	handle("DELETE /api/db/{id}/history", a.dbClearHistory)
	handle("GET /api/vault", a.vaultStatus)
	handle("POST /api/vault/create", a.vaultCreate)
	handle("POST /api/vault/unlock", a.vaultUnlock)
	handle("POST /api/vault/lock", a.vaultLock)
	handle("POST /api/connections/test", a.testConnection)
	handle("GET /api/connections", a.listConnections)
	handle("POST /api/connections", a.createConnection)
	handle("PUT /api/connections/{id}", a.updateConnection)
	handle("DELETE /api/connections/{id}", a.deleteConnection)
	handle("GET /api/db/{id}/mode", a.dbModeState)
	handle("POST /api/db/{id}/mode", a.dbSetMode)
	handle("POST /api/db/{id}/changes", a.dbChanges)
	handle("POST /api/db/{id}/restore", a.dbRestore)
	handle("POST /api/db/{id}/import", a.dbImport)
	return mux
}

func reply(w http.ResponseWriter, v any, err error) {
	if err != nil {
		fail(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}

// fail maps an error to a status and a sentence. Driver errors can carry
// names from a hostile file, so the page shows every message as text.
func fail(w http.ResponseWriter, err error) {
	status := http.StatusUnprocessableEntity
	msg := err.Error()
	switch {
	case errors.Is(err, errNotFound):
		status, msg = http.StatusNotFound, "That was not found."
	case errors.Is(err, errBusy):
		status, msg = http.StatusTooManyRequests, "The database is busy with another request. Try again in a moment."
	case errors.Is(err, errConflict):
		status = http.StatusConflict
	case errors.Is(err, errNoSpace):
		status = http.StatusInsufficientStorage
	case errors.Is(err, errBadInput):
		status = http.StatusBadRequest
		msg = strings.TrimPrefix(msg, errBadInput.Error()+": ")
	case errors.Is(err, errFull):
		msg = "Limit reached. " + strings.TrimPrefix(msg, errFull.Error()+": ")
	case errors.Is(err, context.DeadlineExceeded):
		status, msg = http.StatusGatewayTimeout, "That took longer than "+strconv.Itoa(int(queryTimeout.Seconds()))+" seconds and was stopped."
	case errors.Is(err, context.Canceled):
		status, msg = 499, "Cancelled."
	default:
		var pe *http.MaxBytesError
		if errors.As(err, &pe) {
			status, msg = http.StatusRequestEntityTooLarge, "That is too large to send in one piece."
		} else {
			// The text can hold a value or a host name: only the kind is logged.
			log.Printf("request failed: %T", err)
		}
	}
	http.Error(w, msg, status)
}

func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxJSON)).Decode(v); err != nil {
		http.Error(w, "The request is malformed or too large.", http.StatusBadRequest)
		return false
	}
	return true
}

// ---- library ----------------------------------------------------------------

func (a *app) library(w http.ResponseWriter, _ *http.Request, user string) {
	res, err := a.store.list(user)
	reply(w, res, err)
}

type newItemReq struct {
	Name   string `json:"name"`
	Folder string `json:"folder"`
}

func (a *app) newItem(w http.ResponseWriter, r *http.Request, user string) {
	var req newItemReq
	if !decode(w, r, &req) {
		return
	}
	it, err := a.store.create(user, req.Name, req.Folder)
	reply(w, it, err)
}

func (a *app) patchItem(w http.ResponseWriter, r *http.Request, user string) {
	var c itemChange
	if !decode(w, r, &c) {
		return
	}
	id := r.PathValue("id")
	if !idPattern.MatchString(id) {
		fail(w, errNotFound)
		return
	}
	it, err := a.store.change(user, id, c)
	reply(w, it, err)
}

func (a *app) duplicateItem(w http.ResponseWriter, r *http.Request, user string) {
	it, err := a.store.duplicate(user, r.PathValue("id"))
	reply(w, it, err)
}

func (a *app) purgeItem(w http.ResponseWriter, r *http.Request, user string) {
	id := r.PathValue("id")
	if !idPattern.MatchString(id) {
		fail(w, errNotFound)
		return
	}
	if err := a.store.purge(user, id); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *app) newFolder(w http.ResponseWriter, r *http.Request, user string) {
	var req newItemReq
	if !decode(w, r, &req) {
		return
	}
	f, err := a.store.addFolder(user, req.Name)
	reply(w, f, err)
}

func (a *app) patchFolder(w http.ResponseWriter, r *http.Request, user string) {
	var req newItemReq
	if !decode(w, r, &req) {
		return
	}
	f, err := a.store.renameFolder(user, r.PathValue("id"), req.Name)
	reply(w, f, err)
}

func (a *app) deleteFolder(w http.ResponseWriter, r *http.Request, user string) {
	if err := a.store.removeFolder(user, r.PathValue("id")); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// ---- import -----------------------------------------------------------------

type startReq struct {
	Name   string `json:"name"`
	Size   int64  `json:"size"`
	Folder string `json:"folder"`
}

func (a *app) startUpload(w http.ResponseWriter, r *http.Request, user string) {
	var req startReq
	if !decode(w, r, &req) {
		return
	}
	up, err := a.uploads.start(user, req.Name, req.Folder, req.Size)
	if err != nil {
		fail(w, err)
		return
	}
	st := up.status()
	reply(w, st, nil)
}

func (a *app) uploadStatus(w http.ResponseWriter, r *http.Request, user string) {
	up, err := a.uploads.get(user, r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	reply(w, up.status(), nil)
}

func (a *app) uploadChunk(w http.ResponseWriter, r *http.Request, user string) {
	up, err := a.uploads.get(user, r.PathValue("id"))
	if err != nil {
		fail(w, err)
		return
	}
	offset, perr := strconv.ParseInt(r.URL.Query().Get("offset"), 10, 64)
	if perr != nil || offset < 0 {
		fail(w, errBadInput)
		return
	}
	err = up.chunk(offset, http.MaxBytesReader(w, r.Body, chunkLimit))
	if err != nil {
		fail(w, err)
		return
	}
	reply(w, up.status(), nil)
}

func (a *app) finishUpload(w http.ResponseWriter, r *http.Request, user string) {
	up, err := a.uploads.get(user, r.PathValue("id"))
	if err == nil {
		err = a.uploads.finish(up)
	}
	if err != nil {
		fail(w, err)
		return
	}
	reply(w, up.status(), nil)
}

func (a *app) dropUpload(w http.ResponseWriter, r *http.Request, user string) {
	if err := a.uploads.drop(user, r.PathValue("id")); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// ---- reading a database -------------------------------------------------------

var errBusy = errors.New("busy")

// read opens the person's database for one request. Only one request reads
// at a time, so a big one cannot be joined by another; a second request
// waits a few seconds and then gets "busy".
func (a *app) read(w http.ResponseWriter, r *http.Request, user string, limit time.Duration, fn func(ctx context.Context, rd *reader) (any, error)) {
	id := r.PathValue("id")
	if _, err := a.store.owns(user, id); err != nil {
		fail(w, err)
		return
	}
	path, err := a.store.dbPath(user, id)
	if err != nil {
		fail(w, err)
		return
	}
	select {
	case a.slot <- struct{}{}:
		defer func() { <-a.slot }()
	case <-time.After(3 * time.Second):
		fail(w, errBusy)
		return
	case <-r.Context().Done():
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), limit)
	defer cancel()
	rd, err := openReader(ctx, path)
	if err != nil {
		fail(w, friendly(err))
		return
	}
	defer rd.close()
	out, err := fn(ctx, rd)
	if err != nil {
		fail(w, friendly(err))
		return
	}
	reply(w, out, nil)
}

func (a *app) dbSchema(w http.ResponseWriter, r *http.Request, user string) {
	if _, ok := a.serverItem(user, r.PathValue("id")); ok {
		a.serverSchema(w, r, user, r.PathValue("id"))
		return
	}
	a.read(w, r, user, queryTimeout, func(ctx context.Context, rd *reader) (any, error) {
		_, _ = a.store.change(user, r.PathValue("id"), itemChange{Opened: ptr(true)})
		return rd.schema(ctx)
	})
}

func ptr[T any](v T) *T { return &v }

func (a *app) dbTable(w http.ResponseWriter, r *http.Request, user string) {
	if _, ok := a.serverItem(user, r.PathValue("id")); ok {
		a.serverTable(w, r, user, r.PathValue("id"))
		return
	}
	name := r.URL.Query().Get("name")
	a.read(w, r, user, queryTimeout, func(ctx context.Context, rd *reader) (any, error) {
		return rd.structure(ctx, name)
	})
}

func (a *app) dbObject(w http.ResponseWriter, r *http.Request, user string) {
	name := r.URL.Query().Get("name")
	a.read(w, r, user, queryTimeout, func(ctx context.Context, rd *reader) (any, error) {
		kind, table, ddl, err := rd.definition(ctx, name)
		return map[string]string{"kind": kind, "table": table, "ddl": ddl}, err
	})
}

func (a *app) dbRows(w http.ResponseWriter, r *http.Request, user string) {
	if _, ok := a.serverItem(user, r.PathValue("id")); ok {
		a.serverRows(w, r, user, r.PathValue("id"))
		return
	}
	var req rowsReq
	if !decode(w, r, &req) {
		return
	}
	a.read(w, r, user, queryTimeout, func(ctx context.Context, rd *reader) (any, error) {
		return rd.rows(ctx, req)
	})
}

func (a *app) dbCount(w http.ResponseWriter, r *http.Request, user string) {
	if _, ok := a.serverItem(user, r.PathValue("id")); ok {
		a.serverCount(w, r, user, r.PathValue("id"))
		return
	}
	var req rowsReq
	if !decode(w, r, &req) {
		return
	}
	a.read(w, r, user, countTimeout, func(ctx context.Context, rd *reader) (any, error) {
		n, err := rd.count(ctx, req)
		if errors.Is(err, context.DeadlineExceeded) {
			return map[string]any{"count": nil}, nil // too slow to count; the page says so
		}
		return map[string]any{"count": strconv.FormatInt(n, 10)}, err
	})
}

func (a *app) dbCell(w http.ResponseWriter, r *http.Request, user string) {
	var req cellReq
	if !decode(w, r, &req) {
		return
	}
	if _, ok := a.serverItem(user, r.PathValue("id")); ok {
		http.Error(w, "Whole values are read through the grid for servers.", http.StatusBadRequest)
		return
	}
	a.read(w, r, user, queryTimeout, func(ctx context.Context, rd *reader) (any, error) {
		return rd.cell(ctx, req)
	})
}

// dbDownload sends the database file. It is one complete file because
// imports are switched to the rollback journal.
func (a *app) dbDownload(w http.ResponseWriter, r *http.Request, user string) {
	id := r.PathValue("id")
	if _, ok := a.serverItem(user, id); ok {
		http.Error(w, "Only SQLite databases can be downloaded as a file.", http.StatusBadRequest)
		return
	}
	it, err := a.store.owns(user, id)
	if err != nil {
		fail(w, err)
		return
	}
	path, _ := a.store.dbPath(user, id)
	f, err := os.Open(path)
	if err != nil {
		fail(w, errNotFound)
		return
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		fail(w, err)
		return
	}
	name := it.Name
	if !strings.HasSuffix(strings.ToLower(name), ".sqlite") && !strings.HasSuffix(strings.ToLower(name), ".db") && !strings.HasSuffix(strings.ToLower(name), ".sqlite3") {
		name += ".sqlite"
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", hold.Attachment(name))
	w.Header().Set("Content-Length", strconv.FormatInt(fi.Size(), 10))
	w.WriteHeader(http.StatusOK)
	buf := make([]byte, 64<<10)
	for {
		n, rerr := f.Read(buf)
		if n > 0 {
			if _, werr := w.Write(buf[:n]); werr != nil {
				return
			}
		}
		if rerr != nil {
			return
		}
	}
}
