package main

import (
	"bufio"
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/base64"
	"encoding/csv"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/6626-labs/UC-1-Official-apps/internal/hold"
	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// Queries run one at a time. Read only, unless the person is in write mode
// (see write.go), with the protections of lockdown.go either way.
const (
	resultRows    = 1000 // rows a query returns to the page
	maxSQL        = 200_000
	historyMax    = 200
	savedMax      = 200
	exportTimeout = 55 * time.Second
)

var (
	errOneStatement = errors.New("one statement at a time")
	nearPattern     = regexp.MustCompile(`near "((?:[^"]|"")*)"|near '([^']*)'|no such (?:column|table|function): ([^\s(]+)`)
)

type queryReq struct {
	SQL       string `json:"sql"`
	QueryID   string `json:"queryId"`
	Explain   bool   `json:"explain"`
	Confirmed bool   `json:"confirmed"` // the person accepted a dangerous statement
}

type queryRes struct {
	Columns []string `json:"columns"`
	Rows    [][]any  `json:"rows"`
	More    bool     `json:"more"`
	Ms      int64    `json:"ms"`
}

// queryErr is the answer to a query that failed: a sentence and, when the
// engine names the token, where it is in the text (1-based line and column).
type queryErr struct {
	Message string `json:"message"`
	Line    int    `json:"line,omitempty"`
	Column  int    `json:"column,omitempty"`
	Confirm bool   `json:"confirm,omitempty"` // ask the person, then send confirmed
}

func normalizeSQL(s string) string {
	s = strings.TrimSpace(s)
	for strings.HasSuffix(s, ";") {
		s = strings.TrimSpace(strings.TrimSuffix(s, ";"))
	}
	return s
}

// oneStatement fails unless q is exactly one statement. The driver prepares
// the first statement of a string and reports the rest as a tail, so a
// single statement is one that leaves no tail.
func oneStatement(conn *sql.Conn, q string) error {
	var single bool
	err := conn.Raw(func(dc any) error {
		c, ok := dc.(driver.Conn)
		if !ok {
			return errors.New("unexpected SQLite driver connection")
		}
		st, err := c.Prepare(q)
		if err != nil {
			return err
		}
		defer st.Close()
		v := reflect.ValueOf(st)
		if v.Kind() == reflect.Pointer {
			v = v.Elem()
		}
		if f := v.FieldByName("pstmt"); f.IsValid() {
			single = f.Uint() != 0
		}
		return nil
	})
	if err != nil {
		return err
	}
	if !single {
		return errOneStatement
	}
	return nil
}

// queryCell is one value as the page shows it (see makeCell in sqlite.go).
func queryCell(v any) []any {
	switch x := v.(type) {
	case nil:
		return []any{"n"}
	case int64:
		return []any{"i", strconv.FormatInt(x, 10)}
	case float64:
		return []any{"r", strconv.FormatFloat(x, 'g', -1, 64)}
	case []byte:
		head := hex.EncodeToString(x[:min(len(x), 16)])
		return []any{"b", head, int64(len(x)), sniff(head)}
	case string:
		if len(x) > previewChars*4 {
			s := x[:previewChars*4]
			for !utf8.ValidString(s) && len(s) > 0 {
				s = s[:len(s)-1]
			}
			return []any{"t", s, int64(len(x))}
		}
		return []any{"t", x}
	}
	return []any{"n"}
}

func cellBytes(cell []any) int {
	n := 12
	if len(cell) > 1 {
		if s, ok := cell[1].(string); ok {
			n += len(s)
		}
	}
	return n
}

// runQuery runs one statement and reads at most resultRows rows. It must be
// called inside rd.guarded so that a cancel or the time limit stops it.
func (r *reader) runQuery(ctx context.Context, text string, explain bool) (*queryRes, error) {
	q := normalizeSQL(text)
	if q == "" {
		return nil, fmt.Errorf("%w: write a statement first", errBadInput)
	}
	if len(q) > maxSQL {
		return nil, fmt.Errorf("%w: the statement is too long", errBadInput)
	}
	if explain {
		q = "EXPLAIN QUERY PLAN " + q
	}
	if err := oneStatement(r.conn, q); err != nil {
		return nil, err
	}
	started := time.Now()
	rows, err := r.conn.QueryContext(ctx, q)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	res := &queryRes{Columns: cols, Rows: [][]any{}}
	vals := make([]any, len(cols))
	dest := make([]any, len(cols))
	for i := range vals {
		dest[i] = &vals[i]
	}
	size := 0
	for rows.Next() {
		if len(res.Rows) == resultRows {
			res.More = true
			break
		}
		if err := rows.Scan(dest...); err != nil {
			return nil, err
		}
		row := make([]any, len(cols))
		n := 0
		for i, v := range vals {
			row[i] = queryCell(v)
			n += cellBytes(row[i].([]any))
		}
		if size+n > maxResponse && len(res.Rows) > 0 {
			res.More = true
			break
		}
		size += n
		res.Rows = append(res.Rows, row)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	res.Ms = time.Since(started).Milliseconds()
	return res, nil
}

// queryFailure turns an error into a sentence, with a position when the
// engine names the token that is wrong.
func queryFailure(err error, text string) queryErr {
	msg := err.Error()
	switch {
	case errors.Is(err, errOneStatement):
		return queryErr{Message: "Run one statement at a time. Remove anything after the statement, comments included."}
	case errors.Is(err, errBadInput):
		return queryErr{Message: strings.TrimPrefix(msg, errBadInput.Error()+": ")}
	case errors.Is(err, context.DeadlineExceeded):
		return queryErr{Message: "This took longer than 30 seconds and was stopped."}
	case errors.Is(err, context.Canceled):
		return queryErr{Message: "Cancelled."}
	case strings.Contains(msg, "authorization denied"):
		return queryErr{Message: "This app only reads databases. This statement would change the file or reach another one, so it was not run."}
	}
	out := queryErr{Message: friendly(err).Error()}
	if m := nearPattern.FindStringSubmatch(msg); m != nil {
		tok := m[1]
		if tok == "" {
			tok = m[2]
		}
		if tok == "" {
			tok = m[3]
		}
		tok = strings.ReplaceAll(tok, `""`, `"`)
		if tok != "" {
			if i := strings.Index(text, tok); i >= 0 {
				out.Line, out.Column = lineCol(text, i)
			}
		}
	}
	return out
}

func lineCol(text string, at int) (line, col int) {
	before := text[:at]
	line = 1 + strings.Count(before, "\n")
	col = at - (strings.LastIndex(before, "\n") + 1) + 1
	return line, col
}

// acquire waits for the one query slot. A second request waits 3 seconds.
func (a *app) acquire(r *http.Request) (func(), error) {
	select {
	case a.slot <- struct{}{}:
		return func() { <-a.slot }, nil
	case <-time.After(3 * time.Second):
		return nil, errBusy
	case <-r.Context().Done():
		return nil, r.Context().Err()
	}
}

func (a *app) track(user, qid string, c context.CancelFunc) {
	if qid == "" {
		return
	}
	a.qmu.Lock()
	defer a.qmu.Unlock()
	if a.running == nil {
		a.running = map[string]context.CancelFunc{}
	}
	a.running[user+"\x00"+qid] = c
}

func (a *app) untrack(user, qid string) {
	a.qmu.Lock()
	defer a.qmu.Unlock()
	delete(a.running, user+"\x00"+qid)
}

func (a *app) dbQuery(w http.ResponseWriter, r *http.Request, user string) {
	id := r.PathValue("id")
	var req queryReq
	if !decode(w, r, &req) {
		return
	}
	if _, err := a.store.owns(user, id); err != nil {
		fail(w, err)
		return
	}
	if _, ok := a.serverItem(user, id); ok {
		a.serverQuery(w, r, user, id, req)
		return
	}
	path, err := a.store.dbPath(user, id)
	if err != nil {
		fail(w, err)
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
	a.track(user, req.QueryID, cancel)
	defer a.untrack(user, req.QueryID)

	// In write mode the statement runs on a writable connection. A statement
	// that drops a table or changes every row waits for the person's yes.
	writing := a.session(user, id, true) != nil
	if writing && dangerous(req.SQL) && !req.Confirmed {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnprocessableEntity)
		_ = json.NewEncoder(w).Encode(queryErr{Message: "This drops a table or changes every row. Confirm it to run.", Confirm: true})
		return
	}
	var rd *reader
	if writing {
		if mutates(req.SQL) {
			if err := a.snapshot(user, id, path); err != nil {
				fail(w, err)
				return
			}
		}
		rd, err = openWriter(ctx, path)
	} else {
		rd, err = openReader(ctx, path)
	}
	if err != nil {
		fail(w, friendly(err))
		return
	}
	defer rd.close()
	var res *queryRes
	err = rd.guarded(ctx, func() error {
		var e error
		res, e = rd.runQuery(ctx, req.SQL, req.Explain)
		return e
	})
	a.noteHistory(user, id, req.SQL, res, err)
	if err != nil {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnprocessableEntity)
		_ = json.NewEncoder(w).Encode(queryFailure(err, req.SQL))
		return
	}
	reply(w, res, nil)
}

// noteHistory keeps the last runs on the device. Failure to note a run does
// not fail the run.
func (a *app) noteHistory(user, id, text string, res *queryRes, runErr error) {
	entry := historyEntry{SQL: text, At: time.Now().UTC()}
	if res != nil {
		entry.Rows, entry.Ms = len(res.Rows), res.Ms
	}
	if runErr != nil {
		entry.Error = queryFailure(runErr, text).Message
	}
	_, _ = a.store.updateMeta(user, id, func(m *dbMeta) error {
		m.History = append([]historyEntry{entry}, m.History...)
		if len(m.History) > historyMax {
			m.History = m.History[:historyMax]
		}
		return nil
	})
}

func (a *app) dbCancel(w http.ResponseWriter, r *http.Request, user string) {
	id := r.PathValue("id")
	var req struct {
		QueryID string `json:"queryId"`
	}
	if !decode(w, r, &req) {
		return
	}
	if _, err := a.store.owns(user, id); err != nil {
		fail(w, err)
		return
	}
	a.qmu.Lock()
	c := a.running[user+"\x00"+req.QueryID]
	a.qmu.Unlock()
	if c != nil {
		c()
	}
	w.WriteHeader(http.StatusNoContent)
}

// ---- notes ------------------------------------------------------------------

func (a *app) dbMeta(w http.ResponseWriter, r *http.Request, user string) {
	id := r.PathValue("id")
	if _, err := a.store.owns(user, id); err != nil {
		fail(w, err)
		return
	}
	m, err := a.store.loadMeta(user, id)
	reply(w, m, err)
}

func (a *app) dbSaveQuery(w http.ResponseWriter, r *http.Request, user string) {
	id := r.PathValue("id")
	var req struct {
		Name string `json:"name"`
		SQL  string `json:"sql"`
	}
	if !decode(w, r, &req) {
		return
	}
	if _, err := a.store.owns(user, id); err != nil {
		fail(w, err)
		return
	}
	name, err := cleanName(req.Name)
	if err == nil && len(req.SQL) > maxSQL {
		err = fmt.Errorf("%w: the statement is too long", errBadInput)
	}
	if err != nil {
		fail(w, err)
		return
	}
	m, err := a.store.updateMeta(user, id, func(m *dbMeta) error {
		if len(m.Saved) >= savedMax {
			return fmt.Errorf("%w: delete a saved query first", errFull)
		}
		m.Saved = append(m.Saved, savedQuery{ID: web.NewID(), Name: name, SQL: req.SQL})
		return nil
	})
	reply(w, m, err)
}

func (a *app) dbDeleteSaved(w http.ResponseWriter, r *http.Request, user string) {
	id := r.PathValue("id")
	if _, err := a.store.owns(user, id); err != nil {
		fail(w, err)
		return
	}
	sid := r.PathValue("sid")
	_, err := a.store.updateMeta(user, id, func(m *dbMeta) error {
		for i, q := range m.Saved {
			if q.ID == sid {
				m.Saved = append(m.Saved[:i], m.Saved[i+1:]...)
				return nil
			}
		}
		return errNotFound
	})
	if err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *app) dbClearHistory(w http.ResponseWriter, r *http.Request, user string) {
	id := r.PathValue("id")
	if _, err := a.store.owns(user, id); err != nil {
		fail(w, err)
		return
	}
	if _, err := a.store.updateMeta(user, id, func(m *dbMeta) error {
		m.History = []historyEntry{}
		return nil
	}); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// ---- export -----------------------------------------------------------------

type exportReq struct {
	Source      string    `json:"source"` // query or table
	SQL         string    `json:"sql"`
	Table       string    `json:"table"`
	Sort        *sortSpec `json:"sort"`
	Filters     []filter  `json:"filters"`
	Format      string    `json:"format"` // csv, json or sql
	FormulaSafe bool      `json:"formulaSafe"`
}

// dbExport streams every row of a query or a filtered table. It is not
// paged; the time limit is exportTimeout. Output is written as it is read,
// so memory stays flat however large the table.
func (a *app) dbExport(w http.ResponseWriter, r *http.Request, user string) {
	id := r.PathValue("id")
	var req exportReq
	if !decode(w, r, &req) {
		return
	}
	if _, err := a.store.owns(user, id); err != nil {
		fail(w, err)
		return
	}
	if _, ok := a.serverItem(user, id); ok {
		a.serverExport(w, r, user, id, req)
		return
	}
	path, err := a.store.dbPath(user, id)
	if err != nil {
		fail(w, err)
		return
	}
	ext := map[string]string{"csv": ".csv", "json": ".json", "sql": ".sql"}[req.Format]
	if ext == "" {
		fail(w, fmt.Errorf("%w: unknown format", errBadInput))
		return
	}
	release, err := a.acquire(r)
	if err != nil {
		fail(w, err)
		return
	}
	defer release()
	ctx, cancel := context.WithTimeout(r.Context(), exportTimeout)
	defer cancel()
	rd, err := openReader(ctx, path)
	if err != nil {
		fail(w, friendly(err))
		return
	}
	defer rd.close()

	name := "query_result"
	started := false
	err = rd.guarded(ctx, func() error {
		rows, cols, table, err := openExport(ctx, rd, req)
		if err != nil {
			return err
		}
		defer rows.Close()
		name = table
		started = true
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", hold.Attachment(name+ext))
		return streamExport(w, rows, cols, req, table)
	})
	if err != nil && !started {
		fail(w, friendly(err))
	}
}

func openExport(ctx context.Context, rd *reader, req exportReq) (rowSet, []string, string, error) {
	var q string
	var args []any
	table := "query_result"
	switch req.Source {
	case "query":
		q = normalizeSQL(req.SQL)
		if q == "" {
			return nil, nil, "", fmt.Errorf("%w: write a statement first", errBadInput)
		}
		if err := oneStatement(rd.conn, q); err != nil {
			return nil, nil, "", err
		}
	case "table":
		t, err := rd.meta(ctx, req.Table)
		if err != nil {
			return nil, nil, "", err
		}
		wh, a, err := where(t, req.Filters)
		if err != nil {
			return nil, nil, "", err
		}
		args = a
		q = "SELECT * FROM " + quote(t.Name) + wh
		if req.Sort != nil {
			if !t.has(req.Sort.Col) {
				return nil, nil, "", fmt.Errorf("%w: unknown column", errBadInput)
			}
			q += " ORDER BY " + quote(req.Sort.Col)
			if req.Sort.Desc {
				q += " DESC"
			}
		}
		table = t.Name
	default:
		return nil, nil, "", fmt.Errorf("%w: unknown source", errBadInput)
	}
	rows, err := rd.conn.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, nil, "", err
	}
	cols, err := rows.Columns()
	if err != nil {
		rows.Close()
		return nil, nil, "", err
	}
	return sqlRows{rows: rows}, cols, table, nil
}

func streamExport(w io.Writer, rows rowSet, cols []string, req exportReq, table string) error {
	flusher, _ := w.(http.Flusher)
	bw := bufio.NewWriterSize(w, 64<<10)
	flush := func() {
		_ = bw.Flush()
		if flusher != nil {
			flusher.Flush()
		}
	}
	vals := make([]any, len(cols))
	n := 0
	switch req.Format {
	case "csv":
		cw := csv.NewWriter(bw)
		_ = cw.Write(cols)
		for rows.Next() {
			if err := scanTo(rows, vals); err != nil {
				return err
			}
			rec := make([]string, len(vals))
			for i, v := range vals {
				rec[i] = csvText(v, req.FormulaSafe)
			}
			_ = cw.Write(rec)
			if n++; n%1000 == 0 {
				cw.Flush()
				flush()
			}
		}
		cw.Flush()
		flush()
		return rows.Err()
	case "json":
		_, _ = bw.WriteString("[\n")
		keys := make([]string, len(cols))
		for i, c := range cols {
			k, _ := json.Marshal(c)
			keys[i] = string(k)
		}
		for rows.Next() {
			if err := scanTo(rows, vals); err != nil {
				return err
			}
			if n > 0 {
				_, _ = bw.WriteString(",\n")
			}
			_, _ = bw.WriteString("{")
			for i, v := range vals {
				if i > 0 {
					_, _ = bw.WriteString(",")
				}
				_, _ = bw.WriteString(keys[i] + ":" + jsonValue(v))
			}
			_, _ = bw.WriteString("}")
			if n++; n%1000 == 0 {
				flush()
			}
		}
		_, _ = bw.WriteString("\n]\n")
		flush()
		return rows.Err()
	default: // sql
		quoted := make([]string, len(cols))
		for i, c := range cols {
			quoted[i] = quote(c)
		}
		head := "INSERT INTO " + quote(table) + " (" + strings.Join(quoted, ", ") + ") VALUES ("
		for rows.Next() {
			if err := scanTo(rows, vals); err != nil {
				return err
			}
			parts := make([]string, len(vals))
			for i, v := range vals {
				parts[i] = sqlLiteral(v)
			}
			_, _ = bw.WriteString(head + strings.Join(parts, ", ") + ");\n")
			if n++; n%1000 == 0 {
				flush()
			}
		}
		flush()
		return rows.Err()
	}
}

// csvText is a cell as CSV. With formulaSafe, text that a spreadsheet would
// run as a formula gets a leading apostrophe.
func csvText(v any, formulaSafe bool) string {
	switch x := v.(type) {
	case nil:
		return ""
	case int64:
		return strconv.FormatInt(x, 10)
	case float64:
		return strconv.FormatFloat(x, 'g', -1, 64)
	case []byte:
		return hex.EncodeToString(x)
	case string:
		if formulaSafe && x != "" && strings.ContainsRune("=+-@\t\r", rune(x[0])) {
			return "'" + x
		}
		return x
	}
	return ""
}

func jsonValue(v any) string {
	switch x := v.(type) {
	case nil:
		return "null"
	case int64:
		return strconv.FormatInt(x, 10)
	case float64:
		if math.IsInf(x, 0) || math.IsNaN(x) {
			return `"` + strconv.FormatFloat(x, 'g', -1, 64) + `"`
		}
		return strconv.FormatFloat(x, 'g', -1, 64)
	case string:
		b, _ := json.Marshal(x)
		return string(b)
	case []byte:
		b, _ := json.Marshal(base64.StdEncoding.EncodeToString(x))
		return string(b)
	}
	return "null"
}

func sqlLiteral(v any) string {
	switch x := v.(type) {
	case int64:
		return strconv.FormatInt(x, 10)
	case float64:
		if math.IsInf(x, 0) || math.IsNaN(x) {
			return "NULL"
		}
		return strconv.FormatFloat(x, 'g', -1, 64)
	case string:
		return "'" + strings.ReplaceAll(x, "'", "''") + "'"
	case []byte:
		return "X'" + hex.EncodeToString(x) + "'"
	}
	return "NULL"
}
