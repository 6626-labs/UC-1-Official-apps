package main

import (
	"context"
	"encoding/hex"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Writes to a server database follow the SQLite rules of write.go: staged
// changes by primary key, each change must touch exactly one row, and one
// transaction. A production connection also needs its name typed to turn
// write mode on; the server checks that, not only the page.

// serverStatement is one change for a server: SQL with placeholders for the
// engine, its arguments, and the same statement with literal values to show.
type serverStatement struct {
	sql, shown string
	args       []any
}

type serverBuilder struct {
	d          dialect
	sql, shown strings.Builder
	args       []any
}

func (b *serverBuilder) add(text string) {
	b.sql.WriteString(text)
	b.shown.WriteString(text)
}

func (b *serverBuilder) param(v any, kind string) {
	b.args = append(b.args, v)
	b.sql.WriteString(b.d.ph(len(b.args)))
	b.shown.WriteString(shownValue(v, kind))
}

// shownValue is the literal the page shows for a value. Numbers are bare,
// text is quoted and shortened when long, bytes are hex.
func shownValue(v any, kind string) string {
	switch x := v.(type) {
	case nil:
		return "NULL"
	case []byte:
		if len(x) > 100 {
			return fmt.Sprintf("X'%s…' /* %d bytes */", hex.EncodeToString(x[:100]), len(x))
		}
		return "X'" + hex.EncodeToString(x) + "'"
	case string:
		if kind == "i" || kind == "r" {
			return x
		}
		if len(x) > 200 {
			return fmt.Sprintf("'%s…' /* %d bytes */", strings.ReplaceAll(x[:200], "'", "''"), len(x))
		}
		return "'" + strings.ReplaceAll(x, "'", "''") + "'"
	}
	return fmt.Sprint(v)
}

// valueOf reads a page value for a server: text for numbers and text (the
// engine converts them to the column type), bytes for binary.
func valueOf(c *cellIn, n int) (any, string, error) {
	if c == nil {
		return nil, "", nil
	}
	switch c.K {
	case "i":
		if _, err := strconv.ParseInt(c.V, 10, 64); err != nil {
			return nil, "", fmt.Errorf("%w: Change %d: %q is not a whole number", errBadInput, n, c.V)
		}
		return c.V, "i", nil
	case "r":
		if _, err := strconv.ParseFloat(c.V, 64); err != nil {
			return nil, "", fmt.Errorf("%w: Change %d: %q is not a number", errBadInput, n, c.V)
		}
		return c.V, "r", nil
	case "t":
		if len(c.V) > maxValue {
			return nil, "", fmt.Errorf("%w: Change %d: the text is too long", errBadInput, n)
		}
		return c.V, "t", nil
	case "b":
		b, err := hex.DecodeString(c.V)
		if err != nil {
			return nil, "", fmt.Errorf("%w: Change %d: the binary value is not hexadecimal", errBadInput, n)
		}
		return b, "b", nil
	}
	return nil, "", fmt.Errorf("%w: Change %d: unknown value type", errBadInput, n)
}

// serverPlan checks one change against the table's columns and key, and
// builds its statement.
func (r *remote) serverPlan(ctx context.Context, n int, c change) (serverStatement, error) {
	d := dialect{r.engine}
	bad := func(format string, args ...any) (serverStatement, error) {
		return serverStatement{}, fmt.Errorf("%w: Change %d "+format, append([]any{errBadInput, n}, args...)...)
	}
	t, err := r.meta(ctx, c.Table)
	if err == errNotFound {
		return bad("is for the table %q, which does not exist.", c.Table)
	}
	if err != nil {
		return serverStatement{}, err
	}
	if c.RowID != nil {
		return bad("cannot find rows by rowid on this server. Use the key.")
	}
	keys := primaryKey(t)
	names := func(m map[string]*cellIn) ([]string, error) {
		out := make([]string, 0, len(m))
		for name := range m {
			col := -1
			for i, cc := range t.Columns {
				if cc.Name == name {
					col = i
				}
			}
			if col < 0 {
				return nil, fmt.Errorf("%w: Change %d names the column %q, which is not in %q.", errBadInput, n, name, c.Table)
			}
			if t.Columns[col].Generated {
				return nil, fmt.Errorf("%w: Change %d sets %q, a generated column. It cannot be changed.", errBadInput, n, name)
			}
			out = append(out, name)
		}
		sort.Strings(out)
		return out, nil
	}
	valueCols, err := names(c.Values)
	if err != nil {
		return serverStatement{}, err
	}
	var b serverBuilder
	b.d = d
	where := func() error {
		if len(keys) == 0 {
			return fmt.Errorf("%w: Change %d: %q has no primary key, so its rows cannot be changed here.", errBadInput, n, c.Table)
		}
		if len(c.Key) != len(keys) {
			return fmt.Errorf("%w: Change %d: the key must name exactly the primary key of %q.", errBadInput, n, c.Table)
		}
		b.add(" WHERE ")
		for i, k := range keys {
			cell, ok := c.Key[k]
			if !ok {
				return fmt.Errorf("%w: Change %d: the key has no value for %q.", errBadInput, n, k)
			}
			v, kind, err := valueOf(cell, n)
			if err != nil {
				return err
			}
			if i > 0 {
				b.add(" AND ")
			}
			b.add(d.quote(k))
			if v == nil {
				b.add(" IS NULL")
			} else {
				b.add(" = ")
				b.param(v, kind)
			}
		}
		return nil
	}
	switch c.Op {
	case "update":
		if len(valueCols) == 0 {
			return bad("sets nothing.")
		}
		b.add("UPDATE " + d.qualified(r.schema, c.Table) + " SET ")
		for i, name := range valueCols {
			v, kind, err := valueOf(c.Values[name], n)
			if err != nil {
				return serverStatement{}, err
			}
			if i > 0 {
				b.add(", ")
			}
			b.add(d.quote(name) + " = ")
			b.param(v, kind)
		}
		if err := where(); err != nil {
			return serverStatement{}, err
		}
	case "delete":
		b.add("DELETE FROM " + d.qualified(r.schema, c.Table))
		if err := where(); err != nil {
			return serverStatement{}, err
		}
	case "insert":
		if len(valueCols) == 0 {
			b.add("INSERT INTO " + d.qualified(r.schema, c.Table) + " DEFAULT VALUES")
			if d.mysql() {
				b.sql.Reset()
				b.shown.Reset()
				b.add("INSERT INTO " + d.qualified(r.schema, c.Table) + " () VALUES ()")
			}
			break
		}
		quoted := make([]string, len(valueCols))
		for i, name := range valueCols {
			quoted[i] = d.quote(name)
		}
		b.add("INSERT INTO " + d.qualified(r.schema, c.Table) + " (" + strings.Join(quoted, ", ") + ") VALUES (")
		for i, name := range valueCols {
			v, kind, err := valueOf(c.Values[name], n)
			if err != nil {
				return serverStatement{}, err
			}
			if i > 0 {
				b.add(", ")
			}
			b.param(v, kind)
		}
		b.add(")")
	default:
		return bad("has an unknown operation %q.", c.Op)
	}
	return serverStatement{sql: b.sql.String(), shown: b.shown.String(), args: b.args}, nil
}

// serverApply runs the changes in one transaction, or shows them when preview is set.
func (r *remote) serverApply(ctx context.Context, changes []change, preview bool) (*changesRes, error) {
	if len(changes) == 0 {
		return nil, fmt.Errorf("%w: there are no changes to save", errBadInput)
	}
	if len(changes) > maxChanges {
		return nil, fmt.Errorf("%w: save at most %d changes at a time", errBadInput, maxChanges)
	}
	stmts := make([]serverStatement, len(changes))
	shown := make([]string, len(changes))
	for i, c := range changes {
		st, err := r.serverPlan(ctx, i+1, c)
		if err != nil {
			return nil, err
		}
		stmts[i] = st
		shown[i] = st.shown
	}
	if preview {
		return &changesRes{Statements: shown}, nil
	}
	tx, err := r.link.Begin(ctx, false)
	if err != nil {
		return nil, err
	}
	for i, st := range stmts {
		n, err := tx.Exec(ctx, st.sql, st.args...)
		if err != nil {
			_ = tx.Rollback(context.Background())
			return nil, err
		}
		if n != 1 {
			_ = tx.Rollback(context.Background())
			return nil, fmt.Errorf("%w: Change %d would change %d rows instead of one, so nothing was saved", errBadInput, i+1, n)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &changesRes{Statements: shown, Applied: len(stmts)}, nil
}

// serverChanges is dbChanges for a server item.
func (a *app) serverChanges(w http.ResponseWriter, r *http.Request, user, id string, req changesReq) {
	if !a.requireWrite(w, user, id) {
		return
	}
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
	rem, err := a.remoteFor(ctx, id, c)
	if err != nil {
		step, msg := stepOf(err)
		http.Error(w, "Could not connect ("+step+"). "+msg, http.StatusBadGateway)
		return
	}
	res, err := rem.serverApply(ctx, req.Changes, req.Preview)
	if err != nil {
		fail(w, serverError(err))
		return
	}
	reply(w, res, nil)
}

// serverSetMode turns write mode on or off for a server item. A production
// connection needs its name typed.
func (a *app) serverSetMode(w http.ResponseWriter, r *http.Request, user, id string, on bool, confirm string) {
	c, ok := a.storedConnection(w, r, user, id)
	if !ok {
		return
	}
	if !on {
		a.endWrite(user, id)
		reply(w, map[string]bool{"write": false}, nil)
		return
	}
	if c.Production && confirm != c.Name {
		http.Error(w, "Type the connection name to turn on write mode for a production database.", http.StatusBadRequest)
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
	_ = rem
	a.startWrite(user, id)
	reply(w, map[string]any{"write": true, "idleMinutes": int(writeIdle.Minutes()), "production": c.Production}, nil)
}

var _ = time.Second
