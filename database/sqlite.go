package main

import (
	"context"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	_ "modernc.org/sqlite"
)

// Limits that keep one request small enough for a 512 MB computer.
const (
	pageSize     = 200
	previewChars = 1000    // characters of a cell sent to the grid
	cellLimit    = 1 << 20 // larger values are not shown, only their size
	maxResponse  = 2 << 20 // bytes of cells in one page
	maxColumns   = 400
	maxFilters   = 8
	maxObjects   = 5000
	maxFilterLen = 1000
)

// skipAfter is the offset from which a sorted page is read by streaming past
// the earlier rows. A variable so that a test can lower it.
var skipAfter int64 = 50_000

var (
	errNotFound = errors.New("not found")
	errBadInput = errors.New("bad input")
)

// reader is one locked-down, read-only SQLite connection.
type reader struct {
	db   *sql.DB
	conn *sql.Conn
}

// openReader opens the database file read-only with every protection on.
// A file left with a hot journal by a power cut is first brought back to
// its last complete state, which needs one writable open.
func openReader(ctx context.Context, path string) (*reader, error) {
	if _, err := os.Stat(path + "-journal"); err == nil {
		if err := recoverFile(ctx, path); err != nil {
			return nil, err
		}
	}
	return openConn(ctx, path, false)
}

// openWriter opens the file for a writable session with the same limits.
func openWriter(ctx context.Context, path string) (*reader, error) {
	return openConn(ctx, path, true)
}

func openConn(ctx context.Context, path string, write bool) (*reader, error) {
	db, err := sql.Open("sqlite", dsn(path, !write))
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	conn, err := db.Conn(ctx)
	if err != nil {
		db.Close()
		return nil, err
	}
	if err := lockdown(conn, write); err != nil {
		conn.Close()
		db.Close()
		return nil, err
	}
	// Reading the header proves the file opens and is a database.
	var n int
	if err := conn.QueryRowContext(ctx, "SELECT count(*) FROM sqlite_schema").Scan(&n); err != nil {
		conn.Close()
		db.Close()
		return nil, err
	}
	return &reader{db: db, conn: conn}, nil
}

// recoverFile opens the file writable once, so SQLite rolls back an
// unfinished write, and closes it again.
func recoverFile(ctx context.Context, path string) error {
	rw, err := openWriter(ctx, path)
	if err != nil {
		return friendly(err)
	}
	rw.close()
	return nil
}

func (r *reader) close() {
	r.conn.Close()
	r.db.Close()
}

// quote returns an SQL identifier. Names only reach SQL after they matched
// the file's own schema, and values only ever travel as parameters.
func quote(name string) string {
	return `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
}

// guarded runs fn with ctx's end turned into a SQLite interrupt.
func (r *reader) guarded(ctx context.Context, fn func() error) error {
	stop, err := interruptOnDone(ctx, r.conn)
	if err != nil {
		return err
	}
	defer stop()
	err = fn()
	if err != nil && ctx.Err() != nil {
		return ctx.Err()
	}
	return err
}

// ---- schema -----------------------------------------------------------------

type object struct {
	Name  string `json:"name"`
	Table string `json:"table,omitempty"`
}

type schemaRes struct {
	Tables   []object `json:"tables"`
	Views    []object `json:"views"`
	Indexes  []object `json:"indexes"`
	Triggers []object `json:"triggers"`
	Cut      bool     `json:"cut,omitempty"`
}

func (r *reader) schema(ctx context.Context) (out schemaRes, err error) {
	out = schemaRes{Tables: []object{}, Views: []object{}, Indexes: []object{}, Triggers: []object{}}
	err = r.guarded(ctx, func() error {
		rows, err := r.conn.QueryContext(ctx, `SELECT type, name, tbl_name FROM sqlite_schema
			WHERE name NOT LIKE 'sqlite\_%' ESCAPE '\' AND type IN ('table','view','index','trigger')
			ORDER BY name COLLATE NOCASE LIMIT ?`, maxObjects+1)
		if err != nil {
			return err
		}
		defer rows.Close()
		n := 0
		for rows.Next() {
			var typ, name, tbl string
			if err := rows.Scan(&typ, &name, &tbl); err != nil {
				return err
			}
			if n++; n > maxObjects {
				out.Cut = true
				break
			}
			switch typ {
			case "table":
				out.Tables = append(out.Tables, object{Name: name})
			case "view":
				out.Views = append(out.Views, object{Name: name})
			case "index":
				out.Indexes = append(out.Indexes, object{Name: name, Table: tbl})
			case "trigger":
				out.Triggers = append(out.Triggers, object{Name: name, Table: tbl})
			}
		}
		return rows.Err()
	})
	return out, err
}

type column struct {
	Name      string  `json:"name"`
	Type      string  `json:"type"`
	NotNull   bool    `json:"notNull"`
	Default   *string `json:"default"`
	PK        int     `json:"pk"`
	Generated bool    `json:"generated,omitempty"`
}

type foreignKey struct {
	From  string `json:"from"`
	Table string `json:"table"`
	To    string `json:"to"`
}

type index struct {
	Name    string   `json:"name"`
	Unique  bool     `json:"unique"`
	Partial bool     `json:"partial,omitempty"`
	Origin  string   `json:"origin"`
	Columns []string `json:"columns"`
}

type tableInfo struct {
	Name    string       `json:"name"`
	Kind    string       `json:"kind"` // table or view
	Columns []column     `json:"columns"`
	Indexes []index      `json:"indexes"`
	Keys    []foreignKey `json:"foreignKeys"`
	DDL     string       `json:"ddl"`
	// Rowid is the name SQL can use for the row number, "" when the table
	// has none (a view, a WITHOUT ROWID table, a virtual table).
	Rowid string `json:"rowid,omitempty"`
}

// meta loads the columns and kind of a table or view by exact name.
func (r *reader) meta(ctx context.Context, name string) (*tableInfo, error) {
	t := &tableInfo{Name: name, Columns: []column{}, Indexes: []index{}, Keys: []foreignKey{}}
	var ddl sql.NullString
	err := r.conn.QueryRowContext(ctx, `SELECT type, sql FROM sqlite_schema WHERE name = ? AND type IN ('table','view')`, name).Scan(&t.Kind, &ddl)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errNotFound
	}
	if err != nil {
		return nil, err
	}
	t.DDL = ddl.String
	rows, err := r.conn.QueryContext(ctx, `SELECT name, type, "notnull", dflt_value, pk, hidden FROM pragma_table_xinfo(?)`, name)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var c column
		var dflt sql.NullString
		var nn, hidden int
		if err := rows.Scan(&c.Name, &c.Type, &nn, &dflt, &c.PK, &hidden); err != nil {
			return nil, err
		}
		if hidden == 1 {
			continue // a virtual table's own column
		}
		c.NotNull = nn != 0
		c.Generated = hidden >= 2
		if dflt.Valid {
			c.Default = &dflt.String
		}
		if len(t.Columns) >= maxColumns {
			break
		}
		t.Columns = append(t.Columns, c)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if t.Kind == "table" {
		var typ string
		var wr int
		if err := r.conn.QueryRowContext(ctx, `SELECT type, wr FROM pragma_table_list(?) WHERE schema = 'main'`, name).Scan(&typ, &wr); err == nil && typ == "table" && wr == 0 {
			t.Rowid = rowidAlias(t.Columns)
		}
	}
	return t, nil
}

// rowidAlias picks a name for the row number that no column hides.
func rowidAlias(cols []column) string {
	for _, alias := range []string{"rowid", "_rowid_", "oid"} {
		free := true
		for _, c := range cols {
			if strings.EqualFold(c.Name, alias) {
				free = false
			}
		}
		if free {
			return alias
		}
	}
	return ""
}

// structure adds indexes and foreign keys to meta.
func (r *reader) structure(ctx context.Context, name string) (t *tableInfo, err error) {
	err = r.guarded(ctx, func() error {
		if t, err = r.meta(ctx, name); err != nil {
			return err
		}
		if t.Kind != "table" {
			return nil
		}
		ir, err := r.conn.QueryContext(ctx, `SELECT name, "unique", origin, partial FROM pragma_index_list(?) ORDER BY seq`, name)
		if err != nil {
			return err
		}
		for ir.Next() {
			var ix index
			var u, p int
			if err := ir.Scan(&ix.Name, &u, &ix.Origin, &p); err != nil {
				ir.Close()
				return err
			}
			ix.Unique, ix.Partial = u != 0, p != 0
			t.Indexes = append(t.Indexes, ix)
		}
		ir.Close()
		for i := range t.Indexes {
			cr, err := r.conn.QueryContext(ctx, `SELECT coalesce(name, '(expression)') FROM pragma_index_xinfo(?) WHERE key = 1 ORDER BY seqno`, t.Indexes[i].Name)
			if err != nil {
				return err
			}
			for cr.Next() {
				var c string
				if err := cr.Scan(&c); err != nil {
					cr.Close()
					return err
				}
				t.Indexes[i].Columns = append(t.Indexes[i].Columns, c)
			}
			cr.Close()
		}
		fr, err := r.conn.QueryContext(ctx, `SELECT "from", "table", "to" FROM pragma_foreign_key_list(?) ORDER BY id, seq`, name)
		if err != nil {
			return err
		}
		var fks []foreignKey
		for fr.Next() {
			var fk foreignKey
			var to sql.NullString
			if err := fr.Scan(&fk.From, &fk.Table, &to); err != nil {
				fr.Close()
				return err
			}
			fk.To = to.String
			fks = append(fks, fk)
		}
		fr.Close()
		// A key that names no column points at the other table's primary key.
		for i := range fks {
			if fks[i].To == "" {
				_ = r.conn.QueryRowContext(ctx, `SELECT name FROM pragma_table_info(?) WHERE pk = 1`, fks[i].Table).Scan(&fks[i].To)
			}
		}
		t.Keys = append(t.Keys, fks...)
		return nil
	})
	return t, err
}

// definition returns the SQL that created any schema object.
func (r *reader) definition(ctx context.Context, name string) (kind, table, ddl string, err error) {
	err = r.guarded(ctx, func() error {
		var d sql.NullString
		e := r.conn.QueryRowContext(ctx, `SELECT type, tbl_name, sql FROM sqlite_schema WHERE name = ?`, name).Scan(&kind, &table, &d)
		if errors.Is(e, sql.ErrNoRows) {
			return errNotFound
		}
		ddl = d.String
		return e
	})
	return
}

// ---- rows -------------------------------------------------------------------

type sortSpec struct {
	Col  string `json:"col"`
	Desc bool   `json:"desc"`
}

type filter struct {
	Col   string `json:"col"`
	Op    string `json:"op"` // eq contains gt lt null notnull
	Value string `json:"value"`
}

type rowsReq struct {
	Table   string    `json:"table"`
	Offset  int64     `json:"offset"`
	Sort    *sortSpec `json:"sort"`
	Filters []filter  `json:"filters"`
	Cols    []string  `json:"cols"`
}

type rowsRes struct {
	Columns   []column `json:"columns"`
	Rows      [][]any  `json:"rows"`
	Keys      []string `json:"keys,omitempty"`
	Offset    int64    `json:"offset"`
	More      bool     `json:"more"`
	Truncated bool     `json:"truncated,omitempty"`
	Millis    int64    `json:"ms"`
}

// number turns text that is exactly a number into one, so that a filter
// "equals 5" compares with a number and not with the text "5".
func number(s string) any {
	if i, err := strconv.ParseInt(s, 10, 64); err == nil && strconv.FormatInt(i, 10) == s {
		return i
	}
	if f, err := strconv.ParseFloat(s, 64); err == nil && strconv.FormatFloat(f, 'f', -1, 64) == s {
		return f
	}
	return s
}

func likeEscape(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `%`, `\%`)
	return strings.ReplaceAll(s, `_`, `\_`)
}

// where builds the WHERE clause. Column names must exist in the table;
// values are always parameters.
func where(t *tableInfo, filters []filter) (string, []any, error) {
	if len(filters) > maxFilters {
		return "", nil, fmt.Errorf("%w: at most %d filters", errBadInput, maxFilters)
	}
	var parts []string
	var args []any
	for _, f := range filters {
		if !t.has(f.Col) {
			return "", nil, fmt.Errorf("%w: unknown column", errBadInput)
		}
		if len(f.Value) > maxFilterLen {
			return "", nil, fmt.Errorf("%w: the filter value is too long", errBadInput)
		}
		q := quote(f.Col)
		switch f.Op {
		case "eq":
			parts, args = append(parts, q+" = ?"), append(args, number(f.Value))
		case "gt":
			parts, args = append(parts, q+" > ?"), append(args, number(f.Value))
		case "lt":
			parts, args = append(parts, q+" < ?"), append(args, number(f.Value))
		case "contains":
			parts, args = append(parts, q+` LIKE ? ESCAPE '\'`), append(args, "%"+likeEscape(f.Value)+"%")
		case "null":
			parts = append(parts, q+" IS NULL")
		case "notnull":
			parts = append(parts, q+" IS NOT NULL")
		default:
			return "", nil, fmt.Errorf("%w: unknown filter", errBadInput)
		}
	}
	if len(parts) == 0 {
		return "", nil, nil
	}
	return " WHERE " + strings.Join(parts, " AND "), args, nil
}

func (t *tableInfo) has(name string) bool {
	for _, c := range t.Columns {
		if c.Name == name {
			return true
		}
	}
	return false
}

// preview is the SQL that reads one column for the grid without ever
// pulling a huge value into memory: the type and size come first, and only
// values under cellLimit are read, cut to previewChars.
func preview(col string) string {
	q := quote(col)
	return fmt.Sprintf(`typeof(%[1]s), octet_length(%[1]s), CASE typeof(%[1]s)
		WHEN 'integer' THEN %[1]s WHEN 'real' THEN %[1]s
		WHEN 'text' THEN CASE WHEN octet_length(%[1]s) > %[2]d THEN NULL ELSE substr(%[1]s, 1, %[3]d) END
		WHEN 'blob' THEN CASE WHEN octet_length(%[1]s) > %[2]d THEN NULL ELSE lower(hex(substr(%[1]s, 1, 16))) END END`, q, cellLimit, previewChars)
}

// cell is the wire form of one value: ["n"], ["i","12"], ["r","1.5"],
// ["t","text"], ["t","start",bytes] when cut, ["t","",bytes,1] when too big
// to read, ["b","magic hex",bytes,mime]. Numbers are strings so that 64-bit
// integers survive JavaScript, and NULL is not the text "NULL".
func makeCell(typ string, size sql.NullInt64, v any) []any {
	switch typ {
	case "integer":
		if i, ok := v.(int64); ok {
			return []any{"i", strconv.FormatInt(i, 10)}
		}
	case "real":
		if f, ok := v.(float64); ok {
			return []any{"r", strconv.FormatFloat(f, 'g', -1, 64)}
		}
	case "text":
		s, ok := v.(string)
		if !ok {
			if b, isBytes := v.([]byte); isBytes {
				s, ok = string(b), true
			}
		}
		if !ok {
			return []any{"t", "", size.Int64, 1}
		}
		if !utf8.ValidString(s) {
			s = strings.ToValidUTF8(s, "�")
		}
		if int64(len(s)) < size.Int64 {
			return []any{"t", s, size.Int64}
		}
		return []any{"t", s}
	case "blob":
		s, _ := v.(string)
		return []any{"b", s, size.Int64, sniff(s)}
	}
	return []any{"n"}
}

// sniff names a picture type from the first bytes (hex), or "".
func sniff(hexHead string) string {
	switch {
	case strings.HasPrefix(hexHead, "89504e470d0a1a0a"):
		return "image/png"
	case strings.HasPrefix(hexHead, "ffd8ff"):
		return "image/jpeg"
	case strings.HasPrefix(hexHead, "47494638"):
		return "image/gif"
	case len(hexHead) >= 24 && strings.HasPrefix(hexHead, "52494646") && hexHead[16:24] == "57454250":
		return "image/webp"
	}
	return ""
}

// rows reads one page. A page of a sorted table with a large offset is read
// by streaming past the earlier rows: SQLite's own top-N sort for a large
// LIMIT/OFFSET needs far more memory than this device has and was measured
// to take minutes where streaming takes seconds.
func (r *reader) rows(ctx context.Context, req rowsReq) (*rowsRes, error) {
	started := time.Now()
	var res *rowsRes
	err := r.guarded(ctx, func() error {
		t, err := r.meta(ctx, req.Table)
		if err != nil {
			return err
		}
		if req.Offset < 0 {
			return fmt.Errorf("%w: offset", errBadInput)
		}
		cols := t.Columns
		if len(req.Cols) > 0 {
			cols = nil
			for _, n := range req.Cols {
				i := indexOf(t.Columns, n)
				if i < 0 {
					return fmt.Errorf("%w: unknown column", errBadInput)
				}
				cols = append(cols, t.Columns[i])
			}
		}
		wh, args, err := where(t, req.Filters)
		if err != nil {
			return err
		}
		var sel []string
		if t.Rowid != "" {
			sel = append(sel, t.Rowid)
		}
		for _, c := range cols {
			sel = append(sel, preview(c.Name))
		}
		order := ""
		if req.Sort != nil {
			if !t.has(req.Sort.Col) {
				return fmt.Errorf("%w: unknown column", errBadInput)
			}
			order = " ORDER BY " + quote(req.Sort.Col)
			if req.Sort.Desc {
				order += " DESC"
			}
			if t.Rowid != "" {
				order += ", " + t.Rowid
			}
		} else if t.Rowid != "" {
			order = " ORDER BY " + t.Rowid
		}
		base := " FROM " + quote(t.Name)
		res = &rowsRes{Columns: cols, Rows: [][]any{}, Offset: req.Offset}
		width := 3 * len(cols)
		if t.Rowid != "" {
			width++
		}
		vals := make([]any, width)
		dest := make([]any, len(vals))
		for i := range dest {
			dest[i] = &vals[i]
		}
		size := 0
		// add reads the current row into the page; it reports false when
		// the page is full.
		add := func() bool {
			key, row, sz := scanRow(vals, t.Rowid != "", len(cols))
			if len(res.Rows) == pageSize {
				res.More = true
				return false
			}
			if size+sz > maxResponse && len(res.Rows) > 0 {
				res.Truncated, res.More = true, true
				return false
			}
			size += sz
			if t.Rowid != "" {
				res.Keys = append(res.Keys, key)
			}
			res.Rows = append(res.Rows, row)
			return true
		}

		if req.Sort != nil && req.Offset > skipAfter && t.Rowid != "" {
			// A deep sorted page: stream the sorted row numbers past the
			// earlier rows, then read just the 201 rows of this page.
			ids, err := r.streamIDs(ctx, "SELECT "+t.Rowid+base+wh+order, args, req.Offset)
			if err != nil {
				return err
			}
			if len(ids) == 0 {
				return nil
			}
			marks := strings.TrimSuffix(strings.Repeat("?,", len(ids)), ",")
			idArgs := make([]any, len(ids))
			byID := make(map[int64][]any, len(ids))
			for i, id := range ids {
				idArgs[i] = id
			}
			rows, err := r.conn.QueryContext(ctx, "SELECT "+strings.Join(sel, ", ")+base+" WHERE "+t.Rowid+" IN ("+marks+")", idArgs...)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				if err := rows.Scan(dest...); err != nil {
					return err
				}
				id, _ := vals[0].(int64)
				byID[id] = append([]any(nil), vals...)
			}
			if err := rows.Err(); err != nil {
				return err
			}
			for _, id := range ids {
				if v, ok := byID[id]; ok {
					copy(vals, v)
					if !add() {
						break
					}
				}
			}
			return nil
		}

		q := "SELECT " + strings.Join(sel, ", ") + base + wh + order
		skip := int64(0)
		if req.Sort != nil && req.Offset > skipAfter {
			skip = req.Offset // no row numbers to stream: read and drop the earlier rows
		} else {
			q += " LIMIT ? OFFSET ?"
			args = append(args, pageSize+1, req.Offset)
		}
		rows, err := r.conn.QueryContext(ctx, q, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			if skip > 0 {
				skip--
				continue
			}
			if err := rows.Scan(dest...); err != nil {
				return err
			}
			if !add() {
				break
			}
		}
		return rows.Err()
	})
	if res != nil {
		res.Millis = time.Since(started).Milliseconds()
	}
	return res, err
}

// scanRow turns the scanned values of one row into its key, its cells and
// roughly how many bytes they take on the wire.
func scanRow(vals []any, hasRowid bool, ncols int) (key string, row []any, size int) {
	k := 0
	if hasRowid {
		if id, ok := vals[0].(int64); ok {
			key = strconv.FormatInt(id, 10)
		}
		k = 1
	}
	row = make([]any, ncols)
	for i := range row {
		typ, _ := vals[k+i*3].(string)
		var sz sql.NullInt64
		if v, ok := vals[k+i*3+1].(int64); ok {
			sz = sql.NullInt64{Int64: v, Valid: true}
		}
		cell := makeCell(typ, sz, vals[k+i*3+2])
		row[i] = cell
		size += 12
		if len(cell) > 1 {
			if c, ok := cell[1].(string); ok {
				size += len(c)
			}
		}
	}
	return key, row, size
}

// streamIDs runs a query of row numbers without a LIMIT, drops the first
// skip of them and returns the next pageSize+1. SQLite's own top-N sort for
// a big OFFSET was measured to take minutes under this memory limit.
func (r *reader) streamIDs(ctx context.Context, q string, args []any, skip int64) ([]int64, error) {
	rows, err := r.conn.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []int64
	for rows.Next() {
		if skip > 0 {
			skip--
			continue
		}
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		if ids = append(ids, id); len(ids) > pageSize {
			break
		}
	}
	return ids, rows.Err()
}

func indexOf(cols []column, name string) int {
	for i, c := range cols {
		if c.Name == name {
			return i
		}
	}
	return -1
}

// count returns the number of rows a page request would cover.
func (r *reader) count(ctx context.Context, req rowsReq) (n int64, err error) {
	err = r.guarded(ctx, func() error {
		t, err := r.meta(ctx, req.Table)
		if err != nil {
			return err
		}
		wh, args, err := where(t, req.Filters)
		if err != nil {
			return err
		}
		return r.conn.QueryRowContext(ctx, "SELECT count(*) FROM "+quote(t.Name)+wh, args...).Scan(&n)
	})
	return n, err
}

// ---- one value --------------------------------------------------------------

type cellReq struct {
	Table string `json:"table"`
	Key   string `json:"key"`
	Col   string `json:"col"`
}

type cellRes struct {
	Type string `json:"type"` // text, blob, integer, real, null
	Size int64  `json:"size"`
	Big  bool   `json:"big,omitempty"`
	Text string `json:"text,omitempty"`
	Data string `json:"data,omitempty"` // base64 of a blob
	Mime string `json:"mime,omitempty"`
}

// cell reads one whole value, up to cellLimit.
func (r *reader) cell(ctx context.Context, req cellReq) (out *cellRes, err error) {
	err = r.guarded(ctx, func() error {
		t, err := r.meta(ctx, req.Table)
		if err != nil {
			return err
		}
		if t.Rowid == "" || !t.has(req.Col) {
			return fmt.Errorf("%w: this value cannot be read whole", errBadInput)
		}
		id, perr := strconv.ParseInt(req.Key, 10, 64)
		if perr != nil {
			return fmt.Errorf("%w: key", errBadInput)
		}
		q := quote(req.Col)
		var typ string
		var size sql.NullInt64
		var v any
		err = r.conn.QueryRowContext(ctx, fmt.Sprintf(`SELECT typeof(%[1]s), octet_length(%[1]s),
			CASE WHEN octet_length(%[1]s) > %[2]d THEN NULL ELSE %[1]s END FROM %[3]s WHERE %[4]s = ?`,
			q, cellLimit, quote(t.Name), t.Rowid), id).Scan(&typ, &size, &v)
		if errors.Is(err, sql.ErrNoRows) {
			return errNotFound
		}
		if err != nil {
			return err
		}
		out = &cellRes{Type: typ, Size: size.Int64}
		switch x := v.(type) {
		case string:
			out.Text = x
		case []byte:
			if typ == "blob" {
				out.Data = base64.StdEncoding.EncodeToString(x)
				head := x
				if len(head) > 16 {
					head = head[:16]
				}
				out.Mime = sniff(fmt.Sprintf("%x", head))
			} else {
				out.Text = string(x)
			}
		case int64:
			out.Text = strconv.FormatInt(x, 10)
		case float64:
			out.Text = strconv.FormatFloat(x, 'g', -1, 64)
		case nil:
			out.Big = size.Valid && size.Int64 > cellLimit
		}
		return nil
	})
	return out, err
}

// ---- whole files ------------------------------------------------------------

// newEmptyDatabase creates a valid SQLite file with no tables.
func newEmptyDatabase(path string) error {
	db, err := sql.Open("sqlite", fileURI(path)+"?mode=rwc&_pragma=journal_mode(DELETE)&_pragma=synchronous(FULL)")
	if err != nil {
		return err
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if _, err := db.Exec("CREATE TABLE _uc1(x); DROP TABLE _uc1"); err != nil {
		return err
	}
	return nil
}

// checkImported runs on a file that was just uploaded: it must be a SQLite
// database, it is switched to a single-file journal mode, and it passes
// quick_check. The file is untrusted; nothing here runs its SQL.
func checkImported(ctx context.Context, path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	head := make([]byte, 16)
	_, err = f.Read(head)
	f.Close()
	if err != nil || string(head) != "SQLite format 3\x00" {
		return errors.New("this is not a SQLite database file")
	}
	// Writing is allowed here for one setting only, so that a download is
	// always one complete file.
	if err := setDeleteJournal(ctx, path); err != nil {
		return friendly(err)
	}
	rd, err := openReader(ctx, path)
	if err != nil {
		return friendly(err)
	}
	defer rd.close()
	return rd.guarded(ctx, func() error {
		rows, err := rd.conn.QueryContext(ctx, "PRAGMA quick_check")
		if err != nil {
			return friendly(err)
		}
		defer rows.Close()
		for rows.Next() {
			var line string
			if err := rows.Scan(&line); err != nil {
				return friendly(err)
			}
			if line != "ok" {
				return errors.New("the database is damaged: " + line)
			}
		}
		return friendly(rows.Err())
	})
}

func setDeleteJournal(ctx context.Context, path string) error {
	db, err := sql.Open("sqlite", fileURI(path)+"?mode=rw&_defensive=1&_pragma=trusted_schema(0)&_pragma=journal_mode(DELETE)&_pragma=synchronous(FULL)")
	if err != nil {
		return err
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	return db.PingContext(ctx)
}

// friendly turns a SQLite error into a sentence for a person.
func friendly(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return errors.New("this took too long and was stopped")
	}
	msg := err.Error()
	switch {
	case strings.Contains(msg, "not a database"), strings.Contains(msg, "file is not a database"):
		return errors.New("this is not a SQLite database file")
	case strings.Contains(msg, "encrypted"):
		return errors.New("this database is encrypted, which is not supported")
	}
	return err
}
