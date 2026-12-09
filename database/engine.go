package main

import (
	"context"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
)

// The server engines speak through three small interfaces, so that
// PostgreSQL (pgx) and MySQL (database/sql) share the page code. Values come
// back normalised to int64, float64, string, []byte or nil, the same types
// the SQLite path produces.

type rowSet interface {
	Columns() []string
	Next() bool
	Values() ([]any, error)
	Err() error
	Close()
}

type txn interface {
	Query(ctx context.Context, q string, args ...any) (rowSet, error)
	Exec(ctx context.Context, q string, args ...any) (int64, error)
	Commit(ctx context.Context) error
	Rollback(ctx context.Context) error
}

type link interface {
	Query(ctx context.Context, q string, args ...any) (rowSet, error)
	Exec(ctx context.Context, q string, args ...any) (int64, error)
	Begin(ctx context.Context, readOnly bool) (txn, error)
	ConnectionID(ctx context.Context) (string, error)
	Close() error
}

// ---- database/sql (MySQL) ---------------------------------------------------

type sqlLink struct{ db *sql.DB }

// sqlRows reads a database/sql result. For MySQL the values are normalised
// (text comes back as bytes); SQLite values are kept as they are.
type sqlRows struct {
	rows  *sql.Rows
	mysql bool
}

func (r sqlRows) Columns() []string {
	cols, _ := r.rows.Columns()
	return cols
}
func (r sqlRows) Next() bool { return r.rows.Next() }
func (r sqlRows) Err() error { return r.rows.Err() }
func (r sqlRows) Close()     { r.rows.Close() }
func (r sqlRows) Values() ([]any, error) {
	cols, err := r.rows.Columns()
	if err != nil {
		return nil, err
	}
	vals := make([]any, len(cols))
	dest := make([]any, len(cols))
	for i := range vals {
		dest[i] = &vals[i]
	}
	if err := r.rows.Scan(dest...); err != nil {
		return nil, err
	}
	if r.mysql {
		for i, v := range vals {
			vals[i] = normalize(v)
		}
	}
	return vals, nil
}

func (l sqlLink) Query(ctx context.Context, q string, args ...any) (rowSet, error) {
	rows, err := l.db.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	return sqlRows{rows: rows, mysql: true}, nil
}

func (l sqlLink) Exec(ctx context.Context, q string, args ...any) (int64, error) {
	res, err := l.db.ExecContext(ctx, q, args...)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

func (l sqlLink) Begin(ctx context.Context, readOnly bool) (txn, error) {
	tx, err := l.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: readOnly})
	if err != nil {
		return nil, err
	}
	return sqlTxn{tx}, nil
}

func (l sqlLink) ConnectionID(ctx context.Context) (string, error) {
	var id string
	err := l.db.QueryRowContext(ctx, "SELECT CONNECTION_ID()").Scan(&id)
	return id, err
}

func (l sqlLink) Close() error { return l.db.Close() }

type sqlTxn struct{ tx *sql.Tx }

func (t sqlTxn) Query(ctx context.Context, q string, args ...any) (rowSet, error) {
	rows, err := t.tx.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	return sqlRows{rows: rows, mysql: true}, nil
}

func (t sqlTxn) Exec(ctx context.Context, q string, args ...any) (int64, error) {
	res, err := t.tx.ExecContext(ctx, q, args...)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

func (t sqlTxn) Commit(context.Context) error   { return t.tx.Commit() }
func (t sqlTxn) Rollback(context.Context) error { return t.tx.Rollback() }

// ---- pgx (PostgreSQL) -------------------------------------------------------

// pgLink is one PostgreSQL connection. Its statements run one at a time: the
// mutex is held from the start of a query until its rows are closed.
type pgLink struct {
	mu   sync.Mutex
	conn *pgx.Conn
}

type pgRows struct {
	rows   pgx.Rows
	unlock func()
	once   sync.Once
}

func (r *pgRows) Columns() []string {
	fields := r.rows.FieldDescriptions()
	names := make([]string, len(fields))
	for i, f := range fields {
		names[i] = f.Name
	}
	return names
}
func (r *pgRows) Next() bool { return r.rows.Next() }
func (r *pgRows) Err() error { return r.rows.Err() }
func (r *pgRows) Close() {
	r.once.Do(func() {
		r.rows.Close()
		r.unlock()
	})
}
func (r *pgRows) Values() ([]any, error) {
	v, err := r.rows.Values()
	if err != nil {
		return nil, err
	}
	for i := range v {
		v[i] = pgNormalize(v[i])
	}
	return v, nil
}

func (l *pgLink) Query(ctx context.Context, q string, args ...any) (rowSet, error) {
	l.mu.Lock()
	rows, err := l.conn.Query(ctx, q, args...)
	if err != nil {
		l.mu.Unlock()
		return nil, err
	}
	return &pgRows{rows: rows, unlock: l.mu.Unlock}, nil
}

func (l *pgLink) Exec(ctx context.Context, q string, args ...any) (int64, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	tag, err := l.conn.Exec(ctx, q, args...)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

func (l *pgLink) Begin(ctx context.Context, readOnly bool) (txn, error) {
	l.mu.Lock()
	opts := pgx.TxOptions{}
	if readOnly {
		opts.AccessMode = pgx.ReadOnly
	}
	tx, err := l.conn.BeginTx(ctx, opts)
	if err != nil {
		l.mu.Unlock()
		return nil, err
	}
	return &pgTxn{tx: tx, unlock: l.mu.Unlock}, nil
}

func (l *pgLink) ConnectionID(context.Context) (string, error) { return "", nil }

func (l *pgLink) Close() error {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.conn.Close(context.Background())
}

type pgTxn struct {
	tx     pgx.Tx
	unlock func()
	once   sync.Once
}

func (t *pgTxn) Query(ctx context.Context, q string, args ...any) (rowSet, error) {
	rows, err := t.tx.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	return &pgRows{rows: rows, unlock: func() {}}, nil
}

func (t *pgTxn) Exec(ctx context.Context, q string, args ...any) (int64, error) {
	tag, err := t.tx.Exec(ctx, q, args...)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

func (t *pgTxn) Commit(ctx context.Context) error {
	defer t.release()
	return t.tx.Commit(ctx)
}

func (t *pgTxn) Rollback(ctx context.Context) error {
	defer t.release()
	return t.tx.Rollback(ctx)
}

func (t *pgTxn) release() { t.once.Do(t.unlock) }

// pgNormalize turns a pgx value into one of the normalised types.
func pgNormalize(v any) any {
	switch x := v.(type) {
	case nil:
		return nil
	case int16:
		return int64(x)
	case int32:
		return int64(x)
	case int64:
		return x
	case float32:
		return float64(x)
	case float64:
		return x
	case bool:
		if x {
			return "true"
		}
		return "false"
	case string:
		return x
	case []byte:
		return x
	case time.Time:
		return x.Format(time.RFC3339Nano)
	case pgtype.Numeric:
		d, err := x.Value()
		if err != nil || d == nil {
			return nil
		}
		return fmt.Sprint(d)
	case [16]byte:
		h := hex.EncodeToString(x[:])
		return h[0:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:]
	}
	raw, err := json.Marshal(v)
	if err != nil {
		return fmt.Sprint(v)
	}
	return string(raw)
}

// normalize does the same for database/sql values (MySQL): text comes back
// as bytes, which stay text unless they are not valid UTF-8.
func normalize(v any) any {
	switch x := v.(type) {
	case nil:
		return nil
	case int64, float64, string:
		return x
	case []byte:
		// MySQL sends text as bytes. Valid UTF-8 is taken as text; a blob
		// that happens to be valid UTF-8 shows as text.
		if utf8.Valid(x) {
			return string(x)
		}
		return x
	case time.Time:
		return x.Format(time.RFC3339Nano)
	case bool:
		if x {
			return int64(1)
		}
		return int64(0)
	}
	return fmt.Sprint(v)
}

// scanTo copies the next row into vals.
func scanTo(rows rowSet, vals []any) error {
	v, err := rows.Values()
	if err != nil {
		return err
	}
	copy(vals, v)
	return nil
}

// isText is true for a value that is text rather than bytes (MySQL sends
// text as []byte).
func isText(v any) (string, bool) {
	switch x := v.(type) {
	case string:
		return x, true
	case []byte:
		return string(x), true
	}
	return "", false
}

// pgErrorPosition returns the 1-based character position a PostgreSQL error
// names, or 0.
func pgErrorPosition(err error) int {
	var pg *pgconn.PgError
	if errors.As(err, &pg) && pg.Position > 0 {
		return int(pg.Position)
	}
	return 0
}

// ---- cells ------------------------------------------------------------------

// kindOf maps a column type of the engine to the cell kind the page shows.
func kindOf(engine, typ string) string {
	t := strings.ToLower(typ)
	switch {
	case engine == "postgres" && (strings.HasPrefix(t, "smallint") || strings.HasPrefix(t, "integer") || strings.HasPrefix(t, "bigint")):
		return "integer"
	case engine == "postgres" && (strings.HasPrefix(t, "numeric") || strings.HasPrefix(t, "real") || strings.HasPrefix(t, "double") || t == "money"):
		return "real"
	case engine == "postgres" && t == "bytea":
		return "blob"
	case engine == "mysql" && regexpMySQLInt.MatchString(t):
		return "integer"
	case engine == "mysql" && regexpMySQLReal.MatchString(t):
		return "real"
	case engine == "mysql" && regexpMySQLBlob.MatchString(t):
		return "blob"
	}
	return "text"
}

// serverCell is the wire form of one value read with its size (in bytes).
// A NULL has no size; a value too big to read has a size and no text.
func serverCell(kind string, size *int64, text any) []any {
	if size == nil {
		return []any{"n"}
	}
	n := *size
	s, isStr := isText(text)
	if isStr {
		switch kind {
		case "integer":
			return []any{"i", s}
		case "real":
			return []any{"r", s}
		case "blob":
			return []any{"b", s, n, sniff(s)}
		default:
			if int64(len(s)) < n {
				return []any{"t", s, n}
			}
			return []any{"t", s}
		}
	}
	return []any{"t", "", n, 1}
}
