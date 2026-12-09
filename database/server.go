package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/6626-labs/UC-1-Official-apps/internal/hold"
)

// Server databases: the same page as SQLite, with the SQL of PostgreSQL or
// MySQL. The page shows one schema (PostgreSQL: public; MySQL: the database
// named in the connection). Every value is a parameter; identifiers are
// quoted and checked against the catalog before they reach SQL.

var (
	regexpMySQLInt  = regexp.MustCompile(`^(tinyint|smallint|mediumint|int|integer|bigint|year)\b`)
	regexpMySQLReal = regexp.MustCompile(`^(decimal|numeric|float|double|real)\b`)
	regexpMySQLBlob = regexp.MustCompile(`^(binary|varbinary|tinyblob|blob|mediumblob|longblob)\b`)
)

const (
	serverRowsTimeout = 30 * time.Second
	catalogLimit      = 5000
)

// dialect is the SQL that differs between the engines.
type dialect struct{ engine string }

func (d dialect) mysql() bool { return d.engine == "mysql" }

func (d dialect) quote(name string) string {
	if d.mysql() {
		return "`" + strings.ReplaceAll(name, "`", "``") + "`"
	}
	return `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
}

func (d dialect) ph(n int) string {
	if d.mysql() {
		return "?"
	}
	return "$" + strconv.Itoa(n)
}

// isTrue reads a boolean the catalog returned: PostgreSQL sends bool, MySQL 0 or 1.
func isTrue(v any) bool {
	switch x := v.(type) {
	case bool:
		return x
	case int64:
		return x == 1
	case string:
		return x == "true" || x == "1"
	}
	return false
}

// textOf is the text of a value the catalog returned, which MySQL sends as bytes.
func textOf(v any) string {
	s, _ := isText(v)
	return s
}

func sizeOf(v any) *int64 {
	switch x := v.(type) {
	case int64:
		return &x
	case string:
		if n, err := strconv.ParseInt(x, 10, 64); err == nil {
			return &n
		}
	}
	return nil
}

// valueExpr returns the value and size expressions that read one column for
// the grid: text cut to previewChars, nothing for values over cellLimit.
func (d dialect) valueExpr(col column) (value, size string) {
	q := d.quote(col.Name)
	kind := kindOf(d.engine, col.Type)
	if d.mysql() {
		if kind == "blob" {
			return "LOWER(HEX(SUBSTRING(" + q + ", 1, 16)))", "LENGTH(" + q + ")"
		}
		txt := "CAST(" + q + " AS CHAR)"
		return fmt.Sprintf("CASE WHEN LENGTH(%[1]s) > %[2]d THEN NULL ELSE LEFT(%[1]s, %[3]d) END", txt, cellLimit, previewChars), "LENGTH(" + txt + ")"
	}
	if kind == "blob" {
		return "encode(substring(" + q + " from 1 for 16), 'hex')", "octet_length(" + q + ")"
	}
	txt := "CAST(" + q + " AS text)"
	return fmt.Sprintf("CASE WHEN octet_length(%[1]s) > %[2]d THEN NULL ELSE left(%[1]s, %[3]d) END", txt, cellLimit, previewChars), "octet_length(" + txt + ")"
}

// filterSQL turns page filters into a WHERE clause with parameters.
func (d dialect) filterSQL(t *tableInfo, filters []filter) (string, []any, error) {
	if len(filters) > maxFilters {
		return "", nil, fmt.Errorf("%w: too many filters", errBadInput)
	}
	var parts []string
	var args []any
	for _, f := range filters {
		if !t.has(f.Col) {
			return "", nil, fmt.Errorf("%w: unknown column", errBadInput)
		}
		if len(f.Value) > maxFilterLen {
			return "", nil, fmt.Errorf("%w: a filter value is too long", errBadInput)
		}
		q := d.quote(f.Col)
		txt := q
		if d.mysql() {
			txt = "CAST(" + q + " AS CHAR)"
		} else {
			txt = "CAST(" + q + " AS text)"
		}
		switch f.Op {
		case "eq":
			args = append(args, f.Value)
			parts = append(parts, q+" = "+d.ph(len(args)))
		case "contains":
			args = append(args, "%"+likeEscape(f.Value)+"%")
			parts = append(parts, txt+" LIKE "+d.ph(len(args))+" ESCAPE '\\'")
		case "gt", "lt":
			op := ">"
			if f.Op == "lt" {
				op = "<"
			}
			args = append(args, f.Value)
			parts = append(parts, q+" "+op+" "+d.ph(len(args)))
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

func (d dialect) qualified(schema, name string) string {
	return d.quote(schema) + "." + d.quote(name)
}

// ---- catalog ------------------------------------------------------------------

// schemaList lists the tables, views and indexes the page shows.
func (r *remote) schemaList(ctx context.Context) (schemaRes, error) {
	d := dialect{r.engine}
	out := schemaRes{Tables: []object{}, Views: []object{}, Indexes: []object{}, Triggers: []object{}}
	rs, err := r.link.Query(ctx, r.tablesSQL(d), r.schema, catalogLimit+1)
	if err != nil {
		return out, err
	}
	n := 0
	for rs.Next() {
		v, err := rs.Values()
		if err != nil {
			rs.Close()
			return out, err
		}
		if n++; n > catalogLimit {
			out.Cut = true
			break
		}
		name, kind := textOf(v[0]), textOf(v[1])
		if kind == "v" || kind == "m" || kind == "VIEW" {
			out.Views = append(out.Views, object{Name: name})
		} else {
			out.Tables = append(out.Tables, object{Name: name})
		}
	}
	err = rs.Err()
	rs.Close()
	if err != nil {
		return out, err
	}
	ix, err := r.link.Query(ctx, r.indexListSQL(d), r.schema, catalogLimit)
	if err != nil {
		return out, err
	}
	defer ix.Close()
	for ix.Next() {
		v, err := ix.Values()
		if err != nil {
			return out, err
		}
		out.Indexes = append(out.Indexes, object{Name: textOf(v[0]), Table: textOf(v[1])})
	}
	return out, ix.Err()
}

func (r *remote) tablesSQL(d dialect) string {
	if d.mysql() {
		return "SELECT TABLE_NAME, TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME LIMIT ?"
	}
	return "SELECT c.relname, c.relkind::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relkind IN ('r','p','v','m') ORDER BY c.relname LIMIT $2"
}

func (r *remote) indexListSQL(d dialect) string {
	if d.mysql() {
		return "SELECT DISTINCT INDEX_NAME, TABLE_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? ORDER BY INDEX_NAME LIMIT ?"
	}
	return "SELECT indexname, tablename FROM pg_indexes WHERE schemaname = $1 ORDER BY indexname LIMIT $2"
}

// meta loads the columns, the primary key and whether the name is a view.
func (r *remote) meta(ctx context.Context, name string) (*tableInfo, error) {
	d := dialect{r.engine}
	t := &tableInfo{Name: name, Kind: "table", Columns: []column{}, Indexes: []index{}, Keys: []foreignKey{}}
	var colsSQL string
	if d.mysql() {
		colsSQL = `SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE = 'NO', COLUMN_DEFAULT, EXTRA LIKE '%GENERATED%'
			FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`
	} else {
		colsSQL = `SELECT a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(def.adbin, def.adrelid), a.attgenerated <> ''
			FROM pg_attribute a
			JOIN pg_class c ON c.oid = a.attrelid
			JOIN pg_namespace n ON n.oid = c.relnamespace
			LEFT JOIN pg_attrdef def ON def.adrelid = a.attrelid AND def.adnum = a.attnum
			WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped
			ORDER BY a.attnum`
	}
	args := []any{r.schema, name}
	rs, err := r.link.Query(ctx, colsSQL, args...)
	if err != nil {
		return nil, err
	}
	for rs.Next() {
		v, err := rs.Values()
		if err != nil {
			rs.Close()
			return nil, err
		}
		c := column{Name: textOf(v[0]), Type: textOf(v[1]), NotNull: isTrue(v[2]), Generated: isTrue(v[4])}
		if v[3] != nil {
			def := textOf(v[3])
			c.Default = &def
		}
		t.Columns = append(t.Columns, c)
	}
	err = rs.Err()
	rs.Close()
	if err != nil {
		return nil, err
	}
	if len(t.Columns) == 0 {
		return nil, errNotFound
	}
	// Primary key positions.
	pkSQL := `SELECT a.attname, 0 FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
		JOIN LATERAL unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, pos) ON true JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
		WHERE i.indisprimary AND n.nspname = $1 AND c.relname = $2 ORDER BY k.pos`
	if d.mysql() {
		pkSQL = `SELECT COLUMN_NAME, ORDINAL_POSITION FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND CONSTRAINT_NAME = 'PRIMARY' ORDER BY ORDINAL_POSITION`
	}
	pk, err := r.link.Query(ctx, pkSQL, args...)
	if err != nil {
		return nil, err
	}
	pos := 0
	for pk.Next() {
		v, err := pk.Values()
		if err != nil {
			pk.Close()
			return nil, err
		}
		pos++
		for i := range t.Columns {
			if t.Columns[i].Name == textOf(v[0]) {
				t.Columns[i].PK = pos
			}
		}
	}
	pk.Close()
	// Kind: a view is listed with the views.
	kindSQL := `SELECT c.relkind::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2`
	if d.mysql() {
		kindSQL = `SELECT TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?`
	}
	kv, err := r.link.Query(ctx, kindSQL, args...)
	if err != nil {
		return nil, err
	}
	if kv.Next() {
		if v, err := kv.Values(); err == nil {
			if k := textOf(v[0]); k == "v" || k == "m" || k == "VIEW" {
				t.Kind = "view"
			}
		}
	}
	kv.Close()
	return t, nil
}

// structure adds the indexes and foreign keys to meta.
func (r *remote) structure(ctx context.Context, name string) (*tableInfo, error) {
	t, err := r.meta(ctx, name)
	if err != nil {
		return nil, err
	}
	d := dialect{r.engine}
	ixSQL := `SELECT ic.relname, ix.indisunique, ix.indisprimary,
			string_agg(COALESCE(a.attname, pg_get_indexdef(ix.indexrelid, u.k::int, true)), chr(31) ORDER BY u.k)
		FROM pg_index ix
		JOIN pg_class ic ON ic.oid = ix.indexrelid
		JOIN pg_class tc ON tc.oid = ix.indrelid
		JOIN pg_namespace n ON n.oid = tc.relnamespace
		CROSS JOIN LATERAL unnest(ix.indkey::int2[]) WITH ORDINALITY AS u(attnum, k)
		LEFT JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = u.attnum
		WHERE n.nspname = $1 AND tc.relname = $2
		GROUP BY ic.relname, ix.indisunique, ix.indisprimary ORDER BY ic.relname`
	fkSQL := `SELECT a.attname, rc.relname, af.attname
		FROM pg_constraint c
		JOIN pg_class t ON t.oid = c.conrelid
		JOIN pg_namespace n ON n.oid = t.relnamespace
		JOIN pg_class rc ON rc.oid = c.confrelid
		CROSS JOIN LATERAL unnest(c.conkey, c.confkey) WITH ORDINALITY AS u(ck, fk, i)
		JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = u.ck
		JOIN pg_attribute af ON af.attrelid = c.confrelid AND af.attnum = u.fk
		WHERE c.contype = 'f' AND n.nspname = $1 AND t.relname = $2
		ORDER BY c.conname, u.i`
	if d.mysql() {
		ixSQL = `SELECT INDEX_NAME, NON_UNIQUE = 0, FALSE,
			GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX SEPARATOR CHAR(31))
			FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
			GROUP BY INDEX_NAME, NON_UNIQUE ORDER BY INDEX_NAME`
		fkSQL = `SELECT COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE
			WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY CONSTRAINT_NAME, ORDINAL_POSITION`
	}
	rs, err := r.link.Query(ctx, ixSQL, r.schema, name)
	if err != nil {
		return nil, err
	}
	for rs.Next() {
		v, err := rs.Values()
		if err != nil {
			rs.Close()
			return nil, err
		}
		cols := []string{}
		if s := textOf(v[3]); s != "" {
			cols = strings.Split(s, "\x1f")
		}
		origin := "c"
		if isTrue(v[2]) {
			origin = "pk"
		}
		t.Indexes = append(t.Indexes, index{Name: textOf(v[0]), Unique: isTrue(v[1]), Origin: origin, Columns: cols})
	}
	err = rs.Err()
	rs.Close()
	if err != nil {
		return nil, err
	}
	fk, err := r.link.Query(ctx, fkSQL, r.schema, name)
	if err != nil {
		return nil, err
	}
	for fk.Next() {
		v, err := fk.Values()
		if err != nil {
			fk.Close()
			return nil, err
		}
		t.Keys = append(t.Keys, foreignKey{From: textOf(v[0]), Table: textOf(v[1]), To: textOf(v[2])})
	}
	err = fk.Err()
	fk.Close()
	return t, err
}

// ---- rows, counts and cells ---------------------------------------------------

// rowsSQL builds the page query for a table.
func (r *remote) rowsSQL(d dialect, t *tableInfo, req rowsReq) (string, []any, []column, error) {
	visible := t.Columns
	if len(req.Cols) > 0 {
		visible = nil
		for _, c := range t.Columns {
			if slicesContains(req.Cols, c.Name) {
				visible = append(visible, c)
			}
		}
	}
	if len(visible) == 0 {
		return "", nil, nil, fmt.Errorf("%w: no columns to show", errBadInput)
	}
	if len(visible) > maxColumns {
		return "", nil, nil, fmt.Errorf("%w: too many columns", errBadInput)
	}
	sel := make([]string, 0, 2*len(visible))
	for _, c := range visible {
		v, s := d.valueExpr(c)
		sel = append(sel, v, s)
	}
	wh, args, err := d.filterSQL(t, req.Filters)
	if err != nil {
		return "", nil, nil, err
	}
	q := "SELECT " + strings.Join(sel, ", ") + " FROM " + d.qualified(r.schema, t.Name) + wh
	// A sort the person chose, or else the key: the same rows come back on
	// every page, in the same order.
	if req.Sort != nil {
		if !t.has(req.Sort.Col) {
			return "", nil, nil, fmt.Errorf("%w: unknown column", errBadInput)
		}
		dir := " ASC"
		if req.Sort.Desc {
			dir = " DESC"
		}
		q += " ORDER BY " + d.quote(req.Sort.Col) + dir
	} else if keys := primaryKey(t); len(keys) > 0 {
		quoted := make([]string, len(keys))
		for i, k := range keys {
			quoted[i] = d.quote(k)
		}
		q += " ORDER BY " + strings.Join(quoted, ", ")
	}
	args = append(args, pageSize+1, req.Offset)
	q += " LIMIT " + d.ph(len(args)-1) + " OFFSET " + d.ph(len(args))
	return q, args, visible, nil
}

// primaryKey lists the key columns of a table in key order.
func primaryKey(t *tableInfo) []string {
	var out []string
	for pos := 1; ; pos++ {
		found := false
		for _, c := range t.Columns {
			if c.PK == pos {
				out = append(out, c.Name)
				found = true
			}
		}
		if !found {
			return out
		}
	}
}

func slicesContains(list []string, s string) bool {
	for _, v := range list {
		if v == s {
			return true
		}
	}
	return false
}

func (r *remote) rows(ctx context.Context, req rowsReq) (*rowsRes, error) {
	d := dialect{r.engine}
	t, err := r.meta(ctx, req.Table)
	if err != nil {
		return nil, err
	}
	started := time.Now()
	q, args, visible, err := r.rowsSQL(d, t, req)
	if err != nil {
		return nil, err
	}
	rs, err := r.link.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rs.Close()
	out := &rowsRes{Columns: visible, Rows: [][]any{}, Offset: req.Offset}
	size := 0
	for rs.Next() {
		if len(out.Rows) == pageSize {
			out.More = true
			break
		}
		v, err := rs.Values()
		if err != nil {
			return nil, err
		}
		row := make([]any, len(visible))
		n := 0
		for i, c := range visible {
			row[i] = serverCell(kindOf(r.engine, c.Type), sizeOf(v[2*i+1]), v[2*i])
			n += cellBytes(row[i].([]any))
		}
		if size+n > maxResponse && len(out.Rows) > 0 {
			out.More = true
			out.Truncated = true
			break
		}
		size += n
		out.Rows = append(out.Rows, row)
	}
	if err := rs.Err(); err != nil {
		return nil, err
	}
	out.Millis = time.Since(started).Milliseconds()
	return out, nil
}

// count counts the rows the filters leave.
func (r *remote) count(ctx context.Context, req rowsReq) (int64, error) {
	d := dialect{r.engine}
	t, err := r.meta(ctx, req.Table)
	if err != nil {
		return 0, err
	}
	wh, args, err := d.filterSQL(t, req.Filters)
	if err != nil {
		return 0, err
	}
	rs, err := r.link.Query(ctx, "SELECT count(*) FROM "+d.qualified(r.schema, t.Name)+wh, args...)
	if err != nil {
		return 0, err
	}
	defer rs.Close()
	if !rs.Next() {
		return 0, rs.Err()
	}
	v, err := rs.Values()
	if err != nil {
		return 0, err
	}
	n, _ := v[0].(int64)
	return n, nil
}

// ---- queries and export -------------------------------------------------------

// readOnlyNotice is the sentence for a write attempted in a read-only
// transaction.
const readOnlyNotice = "This app only reads databases. Changes are made with write mode and the grid."

// queryServer runs one statement in a read-only transaction that is always
// rolled back. The statement is cancelled on the server when ctx ends.
func (r *remote) queryServer(ctx context.Context, text string, explain bool) (*queryRes, error) {
	q := normalizeSQL(text)
	if q == "" {
		return nil, fmt.Errorf("%w: write a statement first", errBadInput)
	}
	if len(q) > maxSQL {
		return nil, fmt.Errorf("%w: the statement is too long", errBadInput)
	}
	if explain {
		q = "EXPLAIN " + q
	}
	tx, err := r.link.Begin(ctx, true)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(context.Background())
	stop := r.cancelOnDone(ctx, tx)
	defer stop()
	started := time.Now()
	rs, err := tx.Query(ctx, q)
	if err != nil {
		return nil, err
	}
	defer rs.Close()
	cols := rs.Columns()
	res := &queryRes{Columns: cols, Rows: [][]any{}}
	size := 0
	for rs.Next() {
		if len(res.Rows) == resultRows {
			res.More = true
			break
		}
		v, err := rs.Values()
		if err != nil {
			return nil, err
		}
		row := make([]any, len(cols))
		n := 0
		for i := range cols {
			row[i] = queryCell(v[i])
			n += cellBytes(row[i].([]any))
		}
		if size+n > maxResponse && len(res.Rows) > 0 {
			res.More = true
			break
		}
		size += n
		res.Rows = append(res.Rows, row)
	}
	if err := rs.Err(); err != nil {
		return nil, err
	}
	res.Ms = time.Since(started).Milliseconds()
	return res, nil
}

// cancelOnDone makes a MySQL statement stop on the server when ctx ends. The
// driver closes its side; KILL QUERY stops the work itself. PostgreSQL needs
// nothing here: pgx sends a cancel request on its own.
func (r *remote) cancelOnDone(ctx context.Context, tx txn) func() bool {
	if !(dialect{engine: r.engine}).mysql() {
		return func() bool { return true }
	}
	rs, err := tx.Query(ctx, "SELECT CONNECTION_ID()")
	if err != nil {
		return func() bool { return true }
	}
	var id string
	if rs.Next() {
		if v, err := rs.Values(); err == nil {
			id = fmt.Sprint(v[0])
		}
	}
	rs.Close()
	if id == "" {
		return func() bool { return true }
	}
	return context.AfterFunc(ctx, func() {
		kctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_, _ = r.link.Exec(kctx, "KILL QUERY "+id)
	})
}

// serverFailure is the answer to a failed statement: a sentence and, when the
// engine names a position, where it is.
func serverFailure(err error, text string) queryErr {
	if errors.Is(err, context.DeadlineExceeded) {
		return queryErr{Message: "That took longer than " + strconv.Itoa(int(queryTimeout.Seconds())) + " seconds and was stopped."}
	}
	if errors.Is(err, context.Canceled) {
		return queryErr{Message: "Cancelled."}
	}
	msg := err.Error()
	if pos := pgErrorPosition(err); pos > 0 && pos <= len(text) {
		line, col := lineCol(text, pos-1)
		return queryErr{Message: pgMessage(err), Line: line, Column: col}
	}
	if strings.Contains(msg, "read-only transaction") || strings.Contains(msg, "READ ONLY") {
		return queryErr{Message: readOnlyNotice}
	}
	if strings.Contains(msg, "multiple commands") || strings.Contains(msg, "multi-statement") {
		return queryErr{Message: "Run one statement at a time."}
	}
	return queryErr{Message: pgMessage(err)}
}

// pgMessage is the engine's own sentence for the error, without the driver
// wrapping.
func pgMessage(err error) string {
	var sb strings.Builder
	sb.WriteString(err.Error())
	s := sb.String()
	if i := strings.Index(s, "ERROR: "); i >= 0 {
		s = s[i+len("ERROR: "):]
	}
	if !utf8.ValidString(s) {
		s = strings.ToValidUTF8(s, "�")
	}
	return s
}

// exportServer streams a query or a table with its filters, in a read-only
// transaction.
func (r *remote) exportServer(ctx context.Context, req exportReq, w io.Writer) (string, error) {
	d := dialect{r.engine}
	var q string
	var args []any
	table := "query_result"
	switch req.Source {
	case "query":
		q = normalizeSQL(req.SQL)
		if q == "" {
			return "", fmt.Errorf("%w: write a statement first", errBadInput)
		}
	case "table":
		t, err := r.meta(ctx, req.Table)
		if err != nil {
			return "", err
		}
		wh, a, err := d.filterSQL(t, req.Filters)
		if err != nil {
			return "", err
		}
		args = a
		table = t.Name
		q = "SELECT * FROM " + d.qualified(r.schema, t.Name) + wh
		if req.Sort != nil {
			if !t.has(req.Sort.Col) {
				return "", fmt.Errorf("%w: unknown column", errBadInput)
			}
			q += " ORDER BY " + d.quote(req.Sort.Col)
			if req.Sort.Desc {
				q += " DESC"
			}
		}
	default:
		return "", fmt.Errorf("%w: unknown export source", errBadInput)
	}
	tx, err := r.link.Begin(ctx, true)
	if err != nil {
		return "", err
	}
	defer tx.Rollback(context.Background())
	stop := r.cancelOnDone(ctx, tx)
	defer stop()
	rs, err := tx.Query(ctx, q, args...)
	if err != nil {
		return table, err
	}
	defer rs.Close()
	return table, streamExport(w, rs, rs.Columns(), req, table)
}

// ---- handlers -----------------------------------------------------------------

// serverItem reports whether the item is a server connection and returns it.
func (a *app) serverItem(user, id string) (item, bool) {
	it, err := a.store.owns(user, id)
	if err != nil || it.Kind != "server" {
		return item{}, false
	}
	return it, true
}

// withRemote runs fn on the open connection of a server item. Failures to
// connect answer with the failed step and its sentence.
func (a *app) withRemote(w http.ResponseWriter, r *http.Request, user, id string, fn func(ctx context.Context, rem *remote) (any, error)) {
	c, ok := a.storedConnection(w, r, user, id)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), serverRowsTimeout)
	defer cancel()
	rem, err := a.remoteFor(ctx, id, c)
	if err != nil {
		step, msg := stepOf(err)
		http.Error(w, "Could not connect ("+step+"). "+msg, http.StatusBadGateway)
		return
	}
	out, err := fn(ctx, rem)
	if err != nil {
		fail(w, serverError(err))
		return
	}
	reply(w, out, nil)
}

// serverError maps a driver error to the page's errors.
func serverError(err error) error {
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) || errors.Is(err, errNotFound) || errors.Is(err, errBadInput) {
		return err
	}
	return errors.New(pgMessage(err))
}

func (a *app) serverSchema(w http.ResponseWriter, r *http.Request, user, id string) {
	a.withRemote(w, r, user, id, func(ctx context.Context, rem *remote) (any, error) {
		return rem.schemaList(ctx)
	})
}

func (a *app) serverTable(w http.ResponseWriter, r *http.Request, user, id string) {
	name := r.URL.Query().Get("name")
	a.withRemote(w, r, user, id, func(ctx context.Context, rem *remote) (any, error) {
		return rem.structure(ctx, name)
	})
}

func (a *app) serverRows(w http.ResponseWriter, r *http.Request, user, id string) {
	var req rowsReq
	if !decode(w, r, &req) {
		return
	}
	a.withRemote(w, r, user, id, func(ctx context.Context, rem *remote) (any, error) {
		return rem.rows(ctx, req)
	})
}

func (a *app) serverCount(w http.ResponseWriter, r *http.Request, user, id string) {
	var req rowsReq
	if !decode(w, r, &req) {
		return
	}
	a.withRemote(w, r, user, id, func(ctx context.Context, rem *remote) (any, error) {
		n, err := rem.count(ctx, req)
		if err != nil {
			return nil, err
		}
		return map[string]string{"count": strconv.FormatInt(n, 10)}, nil
	})
}

// serverQuery answers a statement: rows, or the failure with its position.
func (a *app) serverQuery(w http.ResponseWriter, r *http.Request, user, id string, req queryReq) {
	c, ok := a.storedConnection(w, r, user, id)
	if !ok {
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
	rem, err := a.remoteFor(ctx, id, c)
	if err != nil {
		step, msg := stepOf(err)
		http.Error(w, "Could not connect ("+step+"). "+msg, http.StatusBadGateway)
		return
	}
	res, err := rem.queryServer(ctx, req.SQL, req.Explain)
	a.noteHistory(user, id, req.SQL, res, err)
	if err != nil {
		if errors.Is(err, errBadInput) {
			fail(w, err)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusUnprocessableEntity)
		_ = json.NewEncoder(w).Encode(serverFailure(err, req.SQL))
		return
	}
	reply(w, res, nil)
}

// serverExport streams the export of a server query or table.
func (a *app) serverExport(w http.ResponseWriter, r *http.Request, user, id string, req exportReq) {
	c, ok := a.storedConnection(w, r, user, id)
	if !ok {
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
	rem, err := a.remoteFor(ctx, id, c)
	if err != nil {
		step, msg := stepOf(err)
		http.Error(w, "Could not connect ("+step+"). "+msg, http.StatusBadGateway)
		return
	}
	ext := map[string]string{"csv": ".csv", "json": ".json", "sql": ".sql"}[req.Format]
	if ext == "" {
		fail(w, fmt.Errorf("%w: choose CSV, JSON or SQL", errBadInput))
		return
	}
	name := "query_result"
	if req.Source == "table" {
		name = req.Table
	}
	// The headers go out with the first byte, so a failure before that is
	// an ordinary error answer.
	cw := &headerOnFirstWrite{w: w, before: func() {
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", hold.Attachment(name+ext))
	}}
	if _, err := rem.exportServer(ctx, req, cw); err != nil && !cw.started {
		fail(w, serverError(err))
	}
}

// headerOnFirstWrite sets the response headers just before the first byte.
type headerOnFirstWrite struct {
	w       io.Writer
	before  func()
	started bool
}

func (h *headerOnFirstWrite) Write(p []byte) (int, error) {
	if !h.started {
		h.started = true
		if h.before != nil {
			h.before()
		}
	}
	return h.w.Write(p)
}

