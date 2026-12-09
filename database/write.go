package main

import (
	"bufio"
	"context"
	"encoding/csv"
	"encoding/hex"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Write mode is a session that a person turns on for one database. It ends
// after writeIdle without a change, or when they turn it off. Nothing runs
// on a timer: an expired session is dropped the next time it is looked at.
// The server enforces it; the page only shows it.

const (
	writeIdle      = 15 * time.Minute
	maxChanges     = 500
	importTimeout  = 10 * time.Minute
	maxImportBytes = 256 << 20
	snapshotName   = "snapshot.sqlite"
)

type writeSession struct {
	until       time.Time
	snapshotted bool // the file has been copied aside for this session
}

// writeSessions is keyed by user and database id.
type writeSessions struct {
	mu sync.Mutex
	m  map[string]*writeSession
}

func (a *app) session(user, id string, touch bool) *writeSession {
	a.writes.mu.Lock()
	defer a.writes.mu.Unlock()
	k := user + "\x00" + id
	s := a.writes.m[k]
	if s == nil {
		return nil
	}
	if time.Now().After(s.until) {
		delete(a.writes.m, k)
		return nil
	}
	if touch {
		s.until = time.Now().Add(writeIdle)
	}
	return s
}

func (a *app) startWrite(user, id string) {
	a.writes.mu.Lock()
	defer a.writes.mu.Unlock()
	if a.writes.m == nil {
		a.writes.m = map[string]*writeSession{}
	}
	a.writes.m[user+"\x00"+id] = &writeSession{until: time.Now().Add(writeIdle)}
}

func (a *app) endWrite(user, id string) {
	a.writes.mu.Lock()
	defer a.writes.mu.Unlock()
	delete(a.writes.m, user+"\x00"+id)
}

// requireWrite answers 403 and returns false unless the person is in write
// mode for this database.
func (a *app) requireWrite(w http.ResponseWriter, user, id string) bool {
	if a.session(user, id, true) == nil {
		http.Error(w, "Turn on write mode first.", http.StatusForbidden)
		return false
	}
	return true
}

func (a *app) setSnapshotted(user, id string) {
	a.writes.mu.Lock()
	defer a.writes.mu.Unlock()
	if s := a.writes.m[user+"\x00"+id]; s != nil {
		s.snapshotted = true
	}
}

// snapshot copies the file aside before the first write of a session. The
// caller holds the query slot, so nothing else is writing the file.
func (a *app) snapshot(user, id, path string) error {
	s := a.session(user, id, false)
	if s == nil {
		return nil
	}
	a.writes.mu.Lock()
	done := s.snapshotted
	a.writes.mu.Unlock()
	if done {
		return nil
	}
	info, err := os.Stat(path)
	if err != nil {
		return friendly(err)
	}
	if a.store.freeSpace() < info.Size()+1<<20 {
		return fmt.Errorf("%w: there is not enough free space to keep a copy of this file before changing it. Free some space and try again", errBadInput)
	}
	if err := copyFile(path, filepath.Join(filepath.Dir(path), snapshotName)); err != nil {
		return err
	}
	a.setSnapshotted(user, id)
	return nil
}

// copyFile writes a complete copy of src to dst, through a temporary file,
// so a power cut never leaves a half copy under the real name.
func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp := dst + ".tmp"
	out, err := os.Create(tmp)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		os.Remove(tmp)
		return err
	}
	if err := out.Sync(); err != nil {
		out.Close()
		os.Remove(tmp)
		return err
	}
	if err := out.Close(); err != nil {
		os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, dst)
}

// ---- mode -------------------------------------------------------------------

func (a *app) dbModeState(w http.ResponseWriter, r *http.Request, user string) {
	id := r.PathValue("id")
	if _, err := a.store.owns(user, id); err != nil {
		fail(w, err)
		return
	}
	if _, ok := a.serverItem(user, id); ok {
		reply(w, map[string]bool{"write": a.session(user, id, false) != nil}, nil)
		return
	}
	reply(w, map[string]bool{"write": a.session(user, id, false) != nil}, nil)
}

func (a *app) dbSetMode(w http.ResponseWriter, r *http.Request, user string) {
	id := r.PathValue("id")
	var req struct {
		Write   bool   `json:"write"`
		Confirm string `json:"confirm"`
	}
	if !decode(w, r, &req) {
		return
	}
	if _, err := a.store.owns(user, id); err != nil {
		fail(w, err)
		return
	}
	if _, ok := a.serverItem(user, id); ok {
		a.serverSetMode(w, r, user, id, req.Write, req.Confirm)
		return
	}
	path, err := a.store.dbPath(user, id)
	if err != nil {
		fail(w, err)
		return
	}
	if !req.Write {
		a.endWrite(user, id)
		reply(w, map[string]bool{"write": false}, nil)
		return
	}
	// Turning write mode on checks that the file opens as a database.
	rd, err := openReader(r.Context(), path)
	if err != nil {
		fail(w, friendly(err))
		return
	}
	rd.close()
	a.startWrite(user, id)
	reply(w, map[string]any{"write": true, "idleMinutes": int(writeIdle.Minutes())}, nil)
}

// ---- staged changes ---------------------------------------------------------

// cellIn is one value sent by the page. A null cell is a JSON null.
type cellIn struct {
	K string `json:"k"` // i, r, t or b
	V string `json:"v"`
}

func (c *cellIn) value() (any, error) {
	if c == nil {
		return nil, nil
	}
	switch c.K {
	case "i":
		n, err := strconv.ParseInt(c.V, 10, 64)
		if err != nil {
			return nil, fmt.Errorf("%w: %q is not a whole number", errBadInput, c.V)
		}
		return n, nil
	case "r":
		f, err := strconv.ParseFloat(c.V, 64)
		if err != nil || math.IsInf(f, 0) || math.IsNaN(f) {
			return nil, fmt.Errorf("%w: %q is not a number", errBadInput, c.V)
		}
		return f, nil
	case "t":
		if len(c.V) > maxValue {
			return nil, fmt.Errorf("%w: the text is longer than SQLite allows", errBadInput)
		}
		return c.V, nil
	case "b":
		b, err := hex.DecodeString(c.V)
		if err != nil {
			return nil, fmt.Errorf("%w: the binary value is not hexadecimal", errBadInput)
		}
		return b, nil
	}
	return nil, fmt.Errorf("%w: unknown value type", errBadInput)
}

// change is one staged edit. Rows are found by their primary key, or by
// rowid for a table without one.
type change struct {
	Op     string             `json:"op"` // insert, update or delete
	Table  string             `json:"table"`
	RowID  *cellIn            `json:"rowid"`
	Key    map[string]*cellIn `json:"key"`
	Values map[string]*cellIn `json:"values"`
}

type statement struct {
	sql   string
	args  []any
	shown string
}

// builder writes the statement twice: with ? for the engine and with the
// literal values for the person to read.
type builder struct {
	sql, shown strings.Builder
	args       []any
}

func (b *builder) add(text string) {
	b.sql.WriteString(text)
	b.shown.WriteString(text)
}

func (b *builder) param(v any) {
	b.sql.WriteString("?")
	b.shown.WriteString(shownLiteral(v))
	b.args = append(b.args, v)
}

// shownLiteral is sqlLiteral, but a long text or blob is shortened on the
// screen. The statement that runs still has the whole value.
func shownLiteral(v any) string {
	switch x := v.(type) {
	case string:
		if len(x) > 200 {
			return fmt.Sprintf("'%s…' /* %d bytes */", strings.ReplaceAll(x[:200], "'", "''"), len(x))
		}
	case []byte:
		if len(x) > 100 {
			return fmt.Sprintf("X'%s…' /* %d bytes */", hex.EncodeToString(x[:100]), len(x))
		}
	}
	return sqlLiteral(v)
}

func (b *builder) statement() statement {
	return statement{sql: b.sql.String(), args: b.args, shown: b.shown.String()}
}

// plan checks one change against the table and builds its statement. Every
// message names the change, so the person can find it in the list.
func (r *reader) plan(ctx context.Context, n int, c change) (statement, error) {
	bad := func(format string, args ...any) (statement, error) {
		return statement{}, fmt.Errorf("%w: Change %d "+format, append([]any{errBadInput, n}, args...)...)
	}
	// value reads a cell and names the change when it is not valid.
	value := func(cell *cellIn) (any, error) {
		v, err := cell.value()
		if err != nil {
			return nil, fmt.Errorf("%w: Change %d: %s", errBadInput, n, strings.TrimPrefix(err.Error(), errBadInput.Error()+": "))
		}
		return v, nil
	}
	t, err := r.structure(ctx, c.Table)
	if err == errNotFound {
		return bad("is for the table %q, which does not exist.", c.Table)
	}
	if err != nil {
		return statement{}, err
	}
	if t.Kind != "table" {
		return bad("is for %q, a view. Views cannot be changed here.", c.Table)
	}
	var pk []column
	for _, col := range t.Columns {
		if col.PK > 0 {
			pk = append(pk, col)
		}
	}
	sort.Slice(pk, func(i, j int) bool { return pk[i].PK < pk[j].PK })

	var b builder
	names := func(m map[string]*cellIn) ([]string, error) {
		out := make([]string, 0, len(m))
		for name := range m {
			if !t.has(name) {
				return nil, fmt.Errorf("%w: Change %d names the column %q, which is not in %q.", errBadInput, n, name, c.Table)
			}
			for _, col := range t.Columns {
				if col.Name == name && col.Generated {
					return nil, fmt.Errorf("%w: Change %d sets %q, a generated column. It cannot be changed.", errBadInput, n, name)
				}
			}
			out = append(out, name)
		}
		sort.Strings(out)
		return out, nil
	}
	valueCols, err := names(c.Values)
	if err != nil {
		return statement{}, err
	}

	where := func() error {
		b.add(" WHERE ")
		if c.RowID != nil {
			if t.Rowid == "" {
				return fmt.Errorf("%w: Change %d: %q has no rowid, so its rows must be found by primary key.", errBadInput, n, c.Table)
			}
			v, err := value(c.RowID)
			if err != nil {
				return err
			}
			b.add(quote(t.Rowid) + " = ")
			b.param(v)
			return nil
		}
		if len(pk) == 0 {
			return fmt.Errorf("%w: Change %d: %q has no primary key, so its rows cannot be changed here.", errBadInput, n, c.Table)
		}
		if len(c.Key) != len(pk) {
			return fmt.Errorf("%w: Change %d: the key must name exactly the primary key of %q.", errBadInput, n, c.Table)
		}
		for i, col := range pk {
			cell, ok := c.Key[col.Name]
			if !ok {
				return fmt.Errorf("%w: Change %d: the key has no value for %q.", errBadInput, n, col.Name)
			}
			v, err := value(cell)
			if err != nil {
				return err
			}
			if i > 0 {
				b.add(" AND ")
			}
			b.add(quote(col.Name))
			if v == nil {
				b.add(" IS NULL")
			} else {
				b.add(" = ")
				b.param(v)
			}
		}
		return nil
	}

	switch c.Op {
	case "update":
		if len(valueCols) == 0 {
			return bad("sets nothing.")
		}
		b.add("UPDATE " + quote(c.Table) + " SET ")
		for i, name := range valueCols {
			v, err := value(c.Values[name])
			if err != nil {
				return statement{}, err
			}
			if i > 0 {
				b.add(", ")
			}
			b.add(quote(name) + " = ")
			b.param(v)
		}
		if err := where(); err != nil {
			return statement{}, err
		}
	case "delete":
		b.add("DELETE FROM " + quote(c.Table))
		if err := where(); err != nil {
			return statement{}, err
		}
	case "insert":
		if len(valueCols) == 0 {
			b.add("INSERT INTO " + quote(c.Table) + " DEFAULT VALUES")
			break
		}
		quoted := make([]string, len(valueCols))
		for i, name := range valueCols {
			quoted[i] = quote(name)
		}
		b.add("INSERT INTO " + quote(c.Table) + " (" + strings.Join(quoted, ", ") + ") VALUES (")
		for i, name := range valueCols {
			v, err := value(c.Values[name])
			if err != nil {
				return statement{}, err
			}
			if i > 0 {
				b.add(", ")
			}
			b.param(v)
		}
		b.add(")")
	default:
		return bad("has an unknown operation %q.", c.Op)
	}
	return b.statement(), nil
}

type changesReq struct {
	Changes []change `json:"changes"`
	Preview bool     `json:"preview"`
}

type changesRes struct {
	Statements []string `json:"statements"`
	Applied    int      `json:"applied"`
}

// applyChanges either shows the statements (preview) or runs them in one
// transaction. Every change must touch exactly one row; if one does not, the
// whole batch is rolled back.
func (r *reader) applyChanges(ctx context.Context, changes []change, preview bool) (*changesRes, error) {
	if len(changes) == 0 {
		return nil, fmt.Errorf("%w: there are no changes to save", errBadInput)
	}
	if len(changes) > maxChanges {
		return nil, fmt.Errorf("%w: save at most %d changes at a time", errBadInput, maxChanges)
	}
	stmts := make([]statement, len(changes))
	shown := make([]string, len(changes))
	for i, c := range changes {
		st, err := r.plan(ctx, i+1, c)
		if err != nil {
			return nil, err
		}
		stmts[i] = st
		shown[i] = st.shown
	}
	if preview {
		return &changesRes{Statements: shown}, nil
	}
	tx, err := r.conn.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	for i, st := range stmts {
		res, err := tx.ExecContext(ctx, st.sql, st.args...)
		if err != nil {
			tx.Rollback()
			return nil, err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			tx.Rollback()
			return nil, fmt.Errorf("%w: Change %d would change %d rows instead of one, so nothing was saved", errBadInput, i+1, n)
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return &changesRes{Statements: shown, Applied: len(stmts)}, nil
}

func (a *app) dbChanges(w http.ResponseWriter, r *http.Request, user string) {
	id := r.PathValue("id")
	var req changesReq
	if !decode(w, r, &req) {
		return
	}
	if _, err := a.store.owns(user, id); err != nil {
		fail(w, err)
		return
	}
	if _, ok := a.serverItem(user, id); ok {
		a.serverChanges(w, r, user, id, req)
		return
	}
	path, err := a.store.dbPath(user, id)
	if err != nil {
		fail(w, err)
		return
	}
	if !a.requireWrite(w, user, id) {
		return
	}
	release, err := a.acquire(r)
	if err != nil {
		fail(w, err)
		return
	}
	defer release()
	ctx, cancel := context.WithTimeout(r.Context(), queryTimeout)
	defer cancel()
	if !req.Preview {
		if err := a.snapshot(user, id, path); err != nil {
			fail(w, err)
			return
		}
	}
	wr, err := openWriter(ctx, path)
	if err != nil {
		fail(w, friendly(err))
		return
	}
	defer wr.close()
	var res *changesRes
	err = wr.guarded(ctx, func() error {
		var e error
		res, e = wr.applyChanges(ctx, req.Changes, req.Preview)
		return e
	})
	if err != nil {
		fail(w, friendly(err))
		return
	}
	reply(w, res, nil)
}

// dbRestore puts the copy taken before the first write back in place of the
// file. A leftover journal is removed first, so it cannot be replayed onto
// the restored file.
func (a *app) dbRestore(w http.ResponseWriter, r *http.Request, user string) {
	id := r.PathValue("id")
	if _, ok := a.serverItem(user, id); ok {
		http.Error(w, "Restore is for SQLite databases.", http.StatusBadRequest)
		return
	}
	if _, err := a.store.owns(user, id); err != nil {
		fail(w, err)
		return
	}
	path, err := a.store.dbPath(user, id)
	if err != nil {
		fail(w, err)
		return
	}
	if !a.requireWrite(w, user, id) {
		return
	}
	release, err := a.acquire(r)
	if err != nil {
		fail(w, err)
		return
	}
	defer release()
	snap := filepath.Join(filepath.Dir(path), snapshotName)
	if _, err := os.Stat(snap); err != nil {
		fail(w, fmt.Errorf("%w: there is no copy to restore", errBadInput))
		return
	}
	_ = os.Remove(path + "-journal")
	if err := os.Rename(snap, path); err != nil {
		fail(w, friendly(err))
		return
	}
	a.writes.mu.Lock()
	if s := a.writes.m[user+"\x00"+id]; s != nil {
		s.snapshotted = false
	}
	a.writes.mu.Unlock()
	reply(w, map[string]bool{"restored": true}, nil)
}

// ---- SQL in write mode --------------------------------------------------------

var (
	whereWord = regexp.MustCompile(`(?i)\bwhere\b`)
	dropWord  = regexp.MustCompile(`(?i)^\s*(drop|truncate)\b`)
	firstWord = regexp.MustCompile(`^\s*([A-Za-z]+)`)
)

// dangerous reports a statement that drops a table or changes every row of
// one: the page asks the person to confirm it first.
func dangerous(sql string) bool {
	if dropWord.MatchString(sql) {
		return true
	}
	m := firstWord.FindStringSubmatch(sql)
	if m == nil {
		return false
	}
	kw := strings.ToUpper(m[1])
	return (kw == "UPDATE" || kw == "DELETE") && !whereWord.MatchString(sql)
}

// mutates reports a statement that may change the file, so a copy is taken
// before it runs.
func mutates(sql string) bool {
	m := firstWord.FindStringSubmatch(sql)
	if m == nil {
		return false
	}
	switch strings.ToUpper(m[1]) {
	case "SELECT", "EXPLAIN", "PRAGMA", "VALUES":
		return false
	}
	return true
}

// ---- CSV import -------------------------------------------------------------

func (a *app) dbImport(w http.ResponseWriter, r *http.Request, user string) {
	id := r.PathValue("id")
	if _, ok := a.serverItem(user, id); ok {
		http.Error(w, "Importing a file is for SQLite databases.", http.StatusBadRequest)
		return
	}
	if _, err := a.store.owns(user, id); err != nil {
		fail(w, err)
		return
	}
	path, err := a.store.dbPath(user, id)
	if err != nil {
		fail(w, err)
		return
	}
	if !a.requireWrite(w, user, id) {
		return
	}
	table := strings.TrimSpace(r.URL.Query().Get("table"))
	create := r.URL.Query().Get("create") == "1"
	if table == "" {
		fail(w, fmt.Errorf("%w: name the table", errBadInput))
		return
	}
	if r.ContentLength > a.store.freeSpace() {
		fail(w, fmt.Errorf("%w: there is not enough free space for this file", errBadInput))
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxImportBytes)
	release, err := a.acquire(r)
	if err != nil {
		fail(w, err)
		return
	}
	defer release()
	ctx, cancel := context.WithTimeout(r.Context(), importTimeout)
	defer cancel()
	if err := a.snapshot(user, id, path); err != nil {
		fail(w, err)
		return
	}
	wr, err := openWriter(ctx, path)
	if err != nil {
		fail(w, friendly(err))
		return
	}
	var n int64
	err = wr.guarded(ctx, func() error {
		var e error
		n, e = wr.importCSV(ctx, r.Body, table, create)
		return e
	})
	wr.close()
	if err != nil {
		fail(w, friendly(err))
		return
	}
	reply(w, map[string]any{"rows": n, "table": table}, nil)
}

// importCSV reads a CSV file whose first line names the columns. Every
// column of a new table is TEXT; an empty field is an empty text, not NULL.
// The whole import is one transaction: a power cut leaves none of it.
func (r *reader) importCSV(ctx context.Context, body io.Reader, table string, create bool) (int64, error) {
	cr := csv.NewReader(bufio.NewReaderSize(body, 64<<10))
	cr.ReuseRecord = true
	cr.FieldsPerRecord = 0
	head, err := cr.Read()
	if err == io.EOF {
		return 0, fmt.Errorf("%w: the file is empty", errBadInput)
	}
	if err != nil {
		return 0, fmt.Errorf("%w: the CSV file is not valid: %s", errBadInput, err.Error())
	}
	if len(head) > maxColumns {
		return 0, fmt.Errorf("%w: the file has more than %d columns", errBadInput, maxColumns)
	}
	headers := make([]string, len(head))
	seen := map[string]bool{}
	for i, h := range head {
		if h == "" {
			h = "column" + strconv.Itoa(i+1)
		}
		if seen[h] {
			return 0, fmt.Errorf("%w: the column name %q appears twice", errBadInput, h)
		}
		seen[h] = true
		headers[i] = h
	}
	tx, err := r.conn.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	quoted := make([]string, len(headers))
	marks := make([]string, len(headers))
	for i, h := range headers {
		quoted[i] = quote(h)
		marks[i] = "?"
	}
	if create {
		if _, err := r.meta(ctx, table); err == nil {
			tx.Rollback()
			return 0, fmt.Errorf("%w: a table named %q already exists. Import into it instead", errBadInput, table)
		} else if err != errNotFound {
			tx.Rollback()
			return 0, err
		}
		defs := make([]string, len(headers))
		for i := range headers {
			defs[i] = quoted[i] + " TEXT"
		}
		if _, err := tx.ExecContext(ctx, "CREATE TABLE "+quote(table)+" ("+strings.Join(defs, ", ")+")"); err != nil {
			tx.Rollback()
			return 0, err
		}
	} else {
		t, err := r.structure(ctx, table)
		if err == errNotFound || (err == nil && t.Kind != "table") {
			tx.Rollback()
			return 0, fmt.Errorf("%w: there is no table named %q to import into", errBadInput, table)
		}
		if err != nil {
			tx.Rollback()
			return 0, err
		}
		for _, h := range headers {
			if !t.has(h) {
				tx.Rollback()
				return 0, fmt.Errorf("%w: the table %q has no column %q", errBadInput, table, h)
			}
		}
	}
	stmt, err := tx.PrepareContext(ctx, "INSERT INTO "+quote(table)+" ("+strings.Join(quoted, ", ")+") VALUES ("+strings.Join(marks, ", ")+")")
	if err != nil {
		tx.Rollback()
		return 0, err
	}
	defer stmt.Close()
	var n int64
	args := make([]any, len(headers))
	for {
		rec, err := cr.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			tx.Rollback()
			return 0, fmt.Errorf("%w: the CSV file is not valid: %s", errBadInput, err.Error())
		}
		for i, v := range rec {
			args[i] = v
		}
		if _, err := stmt.ExecContext(ctx, args...); err != nil {
			tx.Rollback()
			return 0, err
		}
		n++
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return n, nil
}
