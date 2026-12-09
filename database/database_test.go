package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/6626-labs/UC-1-Official-apps/internal/manifestcheck"
	"github.com/6626-labs/UC-1-Official-apps/internal/web"
)

// ---- helpers ----------------------------------------------------------------

// makeDB writes a SQLite file with the given statements, closed and
// checkpointed, and returns its path.
func makeDB(t *testing.T, path string, stmts ...string) string {
	t.Helper()
	db, err := sql.Open("sqlite", fileURI(path)+"?mode=rwc&_pragma=journal_mode(DELETE)")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	for _, s := range stmts {
		if _, err := db.Exec(s); err != nil {
			t.Fatalf("%s: %v", s, err)
		}
	}
	return path
}

func openTest(t *testing.T, path string) *reader {
	t.Helper()
	rd, err := openReader(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(rd.close)
	return rd
}

type testApp struct {
	t     *testing.T
	h     http.Handler
	state string
}

func newTestApp(t *testing.T) *testApp {
	t.Helper()
	state := t.TempDir()
	h, err := newHandler(state)
	if err != nil {
		t.Fatal(err)
	}
	return &testApp{t: t, h: web.Guard(h), state: state}
}

// newTestAppWith is newTestApp with another address policy. Only the
// server tests use it, to reach a PostgreSQL server on this computer.
func newTestAppWith(t *testing.T, pol addressPolicy) *testApp {
	t.Helper()
	state := t.TempDir()
	h, err := newHandlerWith(state, pol)
	if err != nil {
		t.Fatal(err)
	}
	return &testApp{t: t, h: web.Guard(h), state: state}
}

func (a *testApp) do(user, method, path string, body any, headers ...string) *httptest.ResponseRecorder {
	a.t.Helper()
	var rdr io.Reader
	ct := "application/json"
	switch b := body.(type) {
	case nil:
	case []byte:
		rdr, ct = bytes.NewReader(b), "application/octet-stream"
	default:
		raw, _ := json.Marshal(b)
		rdr = bytes.NewReader(raw)
	}
	r := httptest.NewRequest(method, path, rdr)
	r.Header.Set("Content-Type", ct)
	r.Header.Set("X-Platform-User-Id", user)
	for i := 0; i+1 < len(headers); i += 2 {
		r.Header.Set(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	a.h.ServeHTTP(w, r)
	return w
}

func (a *testApp) json(user, method, path string, body any, into any) {
	a.t.Helper()
	w := a.do(user, method, path, body)
	if w.Code != 200 {
		a.t.Fatalf("%s %s: %d %s", method, path, w.Code, w.Body.String())
	}
	if into != nil {
		if err := json.Unmarshal(w.Body.Bytes(), into); err != nil {
			a.t.Fatalf("%s %s: %v\n%s", method, path, err, w.Body.String())
		}
	}
}

// importFile puts a database file into a person's library through the
// import API, and returns the item.
func (a *testApp) importFile(user, name, path string) item {
	a.t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		a.t.Fatal(err)
	}
	var up uploadView
	a.json(user, "POST", "/api/uploads", startReq{Name: name, Size: int64(len(raw))}, &up)
	for off := 0; off < len(raw); off += 3000 {
		end := min(off+3000, len(raw))
		w := a.do(user, "PUT", "/api/uploads/"+up.ID+"?offset="+strconv.Itoa(off), raw[off:end])
		if w.Code != 200 {
			a.t.Fatalf("chunk at %d: %d %s", off, w.Code, w.Body.String())
		}
	}
	a.json(user, "POST", "/api/uploads/"+up.ID+"/finish", nil, &up)
	return a.waitUpload(user, up.ID)
}

func (a *testApp) waitUpload(user, id string) item {
	a.t.Helper()
	for range 400 {
		var st uploadView
		a.json(user, "GET", "/api/uploads/"+id, nil, &st)
		switch st.State {
		case "done":
			return *st.Item
		case "failed":
			a.t.Fatalf("import failed: %s", st.Error)
		}
		time.Sleep(25 * time.Millisecond)
	}
	a.t.Fatal("import did not finish")
	return item{}
}

func (a *testApp) rows(user, id string, req rowsReq) rowsRes {
	a.t.Helper()
	var res rowsRes
	a.json(user, "POST", "/api/db/"+id+"/rows", req, &res)
	return res
}

// firstCol is the text form of the first column of each row.
func firstCol(res rowsRes) []string {
	var out []string
	for _, r := range res.Rows {
		c := r[0].([]any)
		if len(c) > 1 {
			out = append(out, c[1].(string))
		} else {
			out = append(out, "NULL")
		}
	}
	return out
}

// ---- lockdown ---------------------------------------------------------------

func TestLockdownBlocksReachingOtherFiles(t *testing.T) {
	dir := t.TempDir()
	own := makeDB(t, filepath.Join(dir, "own.db"), "CREATE TABLE t(a)", "INSERT INTO t VALUES(1)")
	other := makeDB(t, filepath.Join(dir, "other.db"), "CREATE TABLE secret(a)")
	rd := openTest(t, own)
	for _, q := range []string{
		"ATTACH DATABASE '" + other + "' AS o",
		"AtTaCh/**/'file:" + other + "?mode=ro' AS u",
		"ATTACH ':memory:' AS m",
		"VACUUM INTO '" + filepath.Join(dir, "copy.db") + "'",
		"VACUUM",
		"SELECT load_extension('/lib/x.so')",
		"PRAGMA temp_store_directory='" + dir + "'",
		"PRAGMA mmap_size=1000000000",
		"PRAGMA cache_size=-1000000",
		"PRAGMA writable_schema=ON",
		"PRAGMA journal_mode=WAL",
		"INSERT INTO t VALUES(2)",
		"CREATE TABLE x(a)",
		"DROP TABLE t",
		"SELECT length(zeroblob(500000000))",
		"SELECT length(printf('%.*c', 100000000, 'a'))",
	} {
		if _, err := rd.conn.ExecContext(context.Background(), q); err == nil {
			t.Errorf("allowed: %s", q)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "copy.db")); err == nil {
		t.Error("VACUUM INTO wrote a file")
	}
	var n int
	if err := rd.conn.QueryRowContext(context.Background(), "SELECT count(*) FROM t").Scan(&n); err != nil || n != 1 {
		t.Fatalf("reading still works: %v %d", err, n)
	}
	for _, q := range []string{"PRAGMA table_info(t)", "SELECT name FROM pragma_table_xinfo('t')", "PRAGMA quick_check"} {
		rows, err := rd.conn.QueryContext(context.Background(), q)
		if err != nil {
			t.Errorf("refused: %s: %v", q, err)
			continue
		}
		rows.Close()
	}
}

func TestCancelStopsAQueryThatAlreadyReturnedARow(t *testing.T) {
	rd := openTest(t, makeDB(t, filepath.Join(t.TempDir(), "a.db"), "CREATE TABLE t(a)"))
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	done := make(chan error, 1)
	go func() {
		done <- rd.guarded(ctx, func() error {
			rows, err := rd.conn.QueryContext(ctx, "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c) SELECT x FROM c WHERE x = 1 OR x < 0")
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
			}
			return rows.Err()
		})
	}()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("expected an error")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the query was not stopped")
	}
	var one int
	if err := rd.conn.QueryRowContext(context.Background(), "SELECT 1").Scan(&one); err != nil {
		t.Fatalf("connection unusable after cancel: %v", err)
	}
}

// ---- reading ----------------------------------------------------------------

func TestValuesKeepTheirType(t *testing.T) {
	png := "x'89504e470d0a1a0a0000000d49484452'"
	rd := openTest(t, makeDB(t, filepath.Join(t.TempDir(), "v.db"),
		"CREATE TABLE v(id INTEGER PRIMARY KEY, big, r REAL, t TEXT, b BLOB, n)",
		"INSERT INTO v VALUES(1, 9223372036854775807, 0.1, 'NULL', "+png+", NULL)",
		"INSERT INTO v VALUES(2, -9223372036854775808, 1e300, '', x'00ff', NULL)",
		"INSERT INTO v VALUES(3, 12345678901234567, 3, 'é\U0001F600', x'', NULL)",
	))
	res, err := rd.rows(context.Background(), rowsReq{Table: "v"})
	if err != nil {
		t.Fatal(err)
	}
	want := [][]string{
		{`["i","1"]`, `["i","9223372036854775807"]`, `["r","0.1"]`, `["t","NULL"]`, `["b","89504e470d0a1a0a0000000d49484452",16,"image/png"]`, `["n"]`},
		{`["i","2"]`, `["i","-9223372036854775808"]`, `["r","1e+300"]`, `["t",""]`, `["b","00ff",2,""]`, `["n"]`},
		{`["i","3"]`, `["i","12345678901234567"]`, `["r","3"]`, `["t","é😀"]`, `["b","",0,""]`, `["n"]`},
	}
	for i, row := range res.Rows {
		for j, cell := range row {
			raw, _ := json.Marshal(cell)
			if string(raw) != want[i][j] {
				t.Errorf("row %d col %d = %s, want %s", i, j, raw, want[i][j])
			}
		}
	}
	if len(res.Keys) != 3 || res.Keys[0] != "1" {
		t.Errorf("keys %v", res.Keys)
	}
}

func TestPagingSortAndFilters(t *testing.T) {
	var stmts []string
	stmts = append(stmts, "CREATE TABLE p(id INTEGER PRIMARY KEY, name TEXT, score REAL, note TEXT)")
	for i := 1; i <= 450; i++ {
		note := "NULL"
		if i%3 == 0 {
			note = "'100% sure_ok'"
		}
		stmts = append(stmts, "INSERT INTO p VALUES("+strconv.Itoa(i)+", 'n"+strconv.Itoa(i%10)+"', "+strconv.Itoa(i*3%17)+", "+note+")")
	}
	rd := openTest(t, makeDB(t, filepath.Join(t.TempDir(), "p.db"), stmts...))
	ctx := context.Background()
	res, _ := rd.rows(ctx, rowsReq{Table: "p"})
	if len(res.Rows) != pageSize || !res.More || firstCol(rowsRes{Rows: res.Rows})[0] != "1" {
		t.Fatalf("page 1: %d rows more=%v", len(res.Rows), res.More)
	}
	res, _ = rd.rows(ctx, rowsReq{Table: "p", Offset: 400})
	if len(res.Rows) != 50 || res.More {
		t.Fatalf("last page: %d rows more=%v", len(res.Rows), res.More)
	}
	res, _ = rd.rows(ctx, rowsReq{Table: "p", Sort: &sortSpec{Col: "id", Desc: true}})
	if f := firstCol(*res); f[0] != "450" || f[1] != "449" {
		t.Fatalf("sorted desc: %v", f[:2])
	}
	// A deep sorted page is streamed past; it must match the SQL answer.
	want, err := rd.rows(ctx, rowsReq{Table: "p", Offset: 250, Sort: &sortSpec{Col: "name", Desc: true}})
	if err != nil || len(want.Rows) != 200 {
		t.Fatalf("sorted page by SQL: %v %d", err, len(want.Rows))
	}
	skipAfter = 100
	defer func() { skipAfter = 50_000 }()
	deep, err := rd.rows(ctx, rowsReq{Table: "p", Offset: 250, Sort: &sortSpec{Col: "name", Desc: true}})
	if err != nil || len(deep.Rows) != 200 {
		t.Fatalf("deep sorted: %v %d", err, len(deep.Rows))
	}
	a, _ := json.Marshal(want.Rows)
	b, _ := json.Marshal(deep.Rows)
	if !bytes.Equal(a, b) || strings.Join(want.Keys, ",") != strings.Join(deep.Keys, ",") || deep.More != want.More {
		t.Fatalf("the streamed page differs from the SQL page")
	}
	skipAfter = 50_000
	cases := []struct {
		f    filter
		want int64
	}{
		{filter{"name", "eq", "n3"}, 45},
		{filter{"id", "eq", "7"}, 1},
		{filter{"id", "gt", "440"}, 10},
		{filter{"id", "lt", "10"}, 9},
		{filter{"note", "null", ""}, 300},
		{filter{"note", "notnull", ""}, 150},
		{filter{"note", "contains", "100%"}, 150},
		{filter{"note", "contains", "%"}, 150},
		{filter{"note", "contains", "ure_o"}, 150},
		{filter{"note", "contains", "sure.ok"}, 0},
		{filter{"name", "contains", "N3"}, 45},
		{filter{"name", "eq", "x' OR '1'='1"}, 0},
	}
	for _, c := range cases {
		n, err := rd.count(ctx, rowsReq{Table: "p", Filters: []filter{c.f}})
		if err != nil || n != c.want {
			t.Errorf("%+v: %d %v, want %d", c.f, n, err, c.want)
		}
	}
	if _, err := rd.rows(ctx, rowsReq{Table: "p", Filters: []filter{{"nope", "eq", "1"}}}); err == nil {
		t.Error("unknown column accepted")
	}
	if _, err := rd.rows(ctx, rowsReq{Table: "nope"}); err != errNotFound {
		t.Errorf("unknown table: %v", err)
	}
	res, err = rd.rows(ctx, rowsReq{Table: "p", Cols: []string{"name", "id"}, Filters: []filter{{"id", "lt", "3"}}})
	if err != nil || len(res.Columns) != 2 || res.Columns[0].Name != "name" || len(res.Rows) != 2 {
		t.Fatalf("column choice: %v %+v", err, res)
	}
}

func TestHugeValuesAreNotRead(t *testing.T) {
	dir := t.TempDir()
	big := strings.Repeat("x", 3<<20)
	path := makeDB(t, filepath.Join(dir, "h.db"), "CREATE TABLE h(id INTEGER PRIMARY KEY, t TEXT, b BLOB)")
	db, _ := sql.Open("sqlite", dsn(path, false))
	defer db.Close()
	if _, err := db.Exec("INSERT INTO h VALUES(1, ?, ?)", big, []byte(big)); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("INSERT INTO h VALUES(2, 'small', x'0102')"); err != nil {
		t.Fatal(err)
	}
	db.Close()
	rd := openTest(t, path)
	res, err := rd.rows(context.Background(), rowsReq{Table: "h"})
	if err != nil {
		t.Fatal(err)
	}
	if raw, _ := json.Marshal(res.Rows[0]); !strings.Contains(string(raw), `["t","",3145728,1]`) {
		t.Errorf("big text: %s", raw)
	}
	one, err := rd.cell(context.Background(), cellReq{Table: "h", Key: "1", Col: "t"})
	if err != nil || !one.Big || one.Size != 3<<20 || one.Text != "" {
		t.Errorf("big cell: %+v %v", one, err)
	}
	two, err := rd.cell(context.Background(), cellReq{Table: "h", Key: "2", Col: "b"})
	if err != nil || two.Type != "blob" || two.Data != base64.StdEncoding.EncodeToString([]byte{1, 2}) {
		t.Errorf("small blob cell: %+v %v", two, err)
	}
}

func TestStructure(t *testing.T) {
	rd := openTest(t, makeDB(t, filepath.Join(t.TempDir(), "s.db"),
		"CREATE TABLE customers(id INTEGER PRIMARY KEY, name TEXT NOT NULL)",
		"CREATE TABLE orders(id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers, status TEXT DEFAULT 'open', total NUMERIC(10,2))",
		"CREATE INDEX orders_customer ON orders(customer_id)",
		"CREATE TABLE w(a TEXT PRIMARY KEY, b) WITHOUT ROWID",
		"CREATE VIEW open_orders AS SELECT * FROM orders WHERE status='open'",
		"CREATE TRIGGER orders_touch AFTER UPDATE ON orders BEGIN SELECT 1; END",
		"CREATE TABLE odd(rowid, _rowid_, oid)",
	))
	ctx := context.Background()
	sc, err := rd.schema(ctx)
	if err != nil || len(sc.Tables) != 4 || len(sc.Views) != 1 || len(sc.Indexes) != 1 || len(sc.Triggers) != 1 {
		t.Fatalf("schema: %+v %v", sc, err)
	}
	o, err := rd.structure(ctx, "orders")
	if err != nil {
		t.Fatal(err)
	}
	if len(o.Columns) != 4 || o.Columns[2].Default == nil || *o.Columns[2].Default != "'open'" || !o.Columns[1].NotNull || o.Columns[0].PK != 1 {
		t.Errorf("columns: %+v", o.Columns)
	}
	if len(o.Keys) != 1 || o.Keys[0] != (foreignKey{"customer_id", "customers", "id"}) {
		t.Errorf("foreign keys: %+v", o.Keys)
	}
	if len(o.Indexes) != 1 || o.Indexes[0].Columns[0] != "customer_id" || o.Rowid != "rowid" || !strings.HasPrefix(o.DDL, "CREATE TABLE orders") {
		t.Errorf("indexes/rowid/ddl: %+v", o)
	}
	for name, want := range map[string]string{"w": "", "open_orders": "", "odd": ""} {
		ti, err := rd.structure(ctx, name)
		if err != nil || ti.Rowid != want {
			t.Errorf("%s rowid %q %v", name, ti.Rowid, err)
		}
	}
	if _, table, ddl, err := rd.definition(ctx, "orders_touch"); err != nil || table != "orders" || !strings.Contains(ddl, "TRIGGER") {
		t.Errorf("trigger: %q %q %v", table, ddl, err)
	}
}

// Names and values from a file are hostile: they must come back as plain
// JSON strings, and quoting must keep every one usable.
func TestHostileNames(t *testing.T) {
	a := newTestApp(t)
	payload := `<img src=x onerror=alert(1)>`
	dq := `a"b; DROP TABLE x; --`
	src := makeDB(t, filepath.Join(t.TempDir(), "hostile.db"),
		`CREATE TABLE "`+strings.ReplaceAll(payload, `"`, `""`)+`"("`+strings.ReplaceAll(dq, `"`, `""`)+`" TEXT, "<script>alert(2)</script>" TEXT)`,
		`INSERT INTO "`+payload+`" VALUES('<script>alert(3)</script>', '</td><svg onload=alert(4)>')`,
		`CREATE VIEW "v'; --" AS SELECT 1 AS "x"" y"`,
		`CREATE INDEX "<b>idx</b>" ON "`+payload+`"("`+strings.ReplaceAll(dq, `"`, `""`)+`")`,
	)
	it := a.importFile("owner", "hostile.db", src)
	var sc schemaRes
	a.json("owner", "GET", "/api/db/"+it.ID+"/schema", nil, &sc)
	if len(sc.Tables) != 1 || sc.Tables[0].Name != payload || sc.Views[0].Name != "v'; --" || sc.Indexes[0].Name != "<b>idx</b>" {
		t.Fatalf("schema: %+v", sc)
	}
	var ti tableInfo
	a.json("owner", "GET", "/api/db/"+it.ID+"/table?name="+urlQuery(payload), nil, &ti)
	if ti.Columns[0].Name != dq || ti.Columns[1].Name != "<script>alert(2)</script>" {
		t.Fatalf("columns: %+v", ti.Columns)
	}
	res := a.rows("owner", it.ID, rowsReq{Table: payload, Sort: &sortSpec{Col: dq}, Filters: []filter{{dq, "contains", "script"}}})
	if len(res.Rows) != 1 || res.Rows[0][1].([]any)[1] != "</td><svg onload=alert(4)>" {
		t.Fatalf("rows: %+v", res.Rows)
	}
	var vi tableInfo
	a.json("owner", "GET", "/api/db/"+it.ID+"/table?name="+urlQuery("v'; --"), nil, &vi)
	if vi.Columns[0].Name != `x" y` {
		t.Fatalf("view: %+v", vi.Columns)
	}
	// Responses are JSON that the page shows as text, never HTML.
	w := a.do("owner", "POST", "/api/db/"+it.ID+"/rows", rowsReq{Table: payload})
	if ct := w.Header().Get("Content-Type"); ct != "application/json" || w.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Errorf("headers: %v", w.Header())
	}
	// An error that names a hostile table is a plain text message.
	w = a.do("owner", "POST", "/api/db/"+it.ID+"/rows", rowsReq{Table: payload, Filters: []filter{{"<script>", "eq", "1"}}})
	if w.Code != 400 || strings.Contains(w.Header().Get("Content-Type"), "html") {
		t.Errorf("bad column: %d %v", w.Code, w.Header())
	}
}

func urlQuery(s string) string {
	return strings.NewReplacer("%", "%25", "&", "%26", "+", "%2B", "#", "%23", ";", "%3B", "'", "%27", " ", "%20", `"`, "%22", "<", "%3C", ">", "%3E").Replace(s)
}

// ---- library and import ---------------------------------------------------

func TestLibraryLifecycle(t *testing.T) {
	a := newTestApp(t)
	var it item
	a.json("owner", "POST", "/api/library/items", newItemReq{Name: "  Shop  "}, &it)
	if it.Name != "Shop" || it.Kind != "sqlite" || !idPattern.MatchString(it.ID) {
		t.Fatalf("item %+v", it)
	}
	if w := a.do("owner", "POST", "/api/library/items", newItemReq{Name: " "}); w.Code != 400 {
		t.Errorf("empty name: %d", w.Code)
	}
	var f folder
	a.json("owner", "POST", "/api/library/folders", newItemReq{Name: "Work"}, &f)
	a.json("owner", "PATCH", "/api/library/items/"+it.ID, map[string]any{"name": "Shop 2", "folder": f.ID}, &it)
	if it.Folder != f.ID || it.Name != "Shop 2" {
		t.Fatalf("patch %+v", it)
	}
	var cp item
	a.json("owner", "POST", "/api/library/items/"+it.ID+"/duplicate", nil, &cp)
	if cp.Name != "Shop 2 (copy)" || cp.ID == it.ID || cp.Folder != f.ID {
		t.Fatalf("copy %+v", cp)
	}
	// Trash, restore, purge.
	a.json("owner", "PATCH", "/api/library/items/"+cp.ID, map[string]any{"deleted": true}, nil)
	var lib libraryRes
	a.json("owner", "GET", "/api/library", nil, &lib)
	if len(lib.Items) != 1 || len(lib.Deleted) != 1 || lib.Deleted[0].ID != cp.ID || lib.Items[0].Size == 0 {
		t.Fatalf("library %+v", lib)
	}
	if w := a.do("owner", "GET", "/api/db/"+cp.ID+"/schema", nil); w.Code != 404 {
		t.Errorf("a deleted database opened: %d", w.Code)
	}
	if w := a.do("owner", "DELETE", "/api/library/items/"+it.ID, nil); w.Code != 409 {
		t.Errorf("purging a live item: %d", w.Code)
	}
	a.json("owner", "PATCH", "/api/library/items/"+cp.ID, map[string]any{"deleted": false}, nil)
	a.json("owner", "PATCH", "/api/library/items/"+cp.ID, map[string]any{"deleted": true}, nil)
	if w := a.do("owner", "DELETE", "/api/library/items/"+cp.ID, nil); w.Code != 204 {
		t.Errorf("purge: %d", w.Code)
	}
	if _, err := os.Stat(filepath.Join(a.state, "users")); err != nil {
		t.Fatal(err)
	}
	// A folder that goes sends its items back to the top.
	if w := a.do("owner", "DELETE", "/api/library/folders/"+f.ID, nil); w.Code != 204 {
		t.Errorf("folder delete: %d", w.Code)
	}
	var after libraryRes
	a.json("owner", "GET", "/api/library", nil, &after)
	if len(after.Folders) != 0 || after.Items[0].Folder != "" {
		t.Fatalf("after folder delete %+v", after)
	}
}

func TestPurgeOfOldDeletedItems(t *testing.T) {
	a := newTestApp(t)
	var it item
	a.json("owner", "POST", "/api/library/items", newItemReq{Name: "Old"}, &it)
	a.json("owner", "PATCH", "/api/library/items/"+it.ID, map[string]any{"deleted": true}, nil)
	err := a.h.(http.Handler) // keep the handler in use
	_ = err
	s, _ := openStore(a.state)
	old := time.Now().Add(-31 * 24 * time.Hour)
	if err := s.update("owner", func(lf *libraryFile) error { lf.Items[0].Deleted = &old; return nil }); err != nil {
		t.Fatal(err)
	}
	var lib libraryRes
	a.json("owner", "GET", "/api/library", nil, &lib)
	if len(lib.Deleted) != 0 || len(lib.Items) != 0 {
		t.Fatalf("not purged: %+v", lib)
	}
	p, _ := s.dbPath("owner", it.ID)
	if _, err := os.Stat(filepath.Dir(p)); err == nil {
		t.Error("files of a purged item are still there")
	}
}

func TestPeopleDoNotSeeEachOther(t *testing.T) {
	a := newTestApp(t)
	var it item
	a.json("alice", "POST", "/api/library/items", newItemReq{Name: "Private"}, &it)
	var lib libraryRes
	a.json("bob", "GET", "/api/library", nil, &lib)
	if len(lib.Items) != 0 {
		t.Fatalf("bob sees %+v", lib)
	}
	for _, c := range [][2]string{
		{"GET", "/api/db/" + it.ID + "/schema"}, {"GET", "/api/db/" + it.ID + "/download"},
		{"POST", "/api/db/" + it.ID + "/rows"}, {"POST", "/api/library/items/" + it.ID + "/duplicate"},
		{"DELETE", "/api/library/items/" + it.ID}, {"PATCH", "/api/library/items/" + it.ID},
	} {
		if w := a.do("bob", c[0], c[1], map[string]any{"table": "t", "deleted": true}); w.Code != 404 && w.Code != 400 {
			t.Errorf("bob %s %s: %d", c[0], c[1], w.Code)
		}
	}
	a.json("alice", "GET", "/api/library", nil, &lib)
	if len(lib.Items) != 1 || lib.Deleted != nil && len(lib.Deleted) != 0 {
		t.Fatalf("alice lost data: %+v", lib)
	}
	// Ids are never paths.
	for _, id := range []string{"..", "../../x", "%2e%2e", strings.Repeat("a", 16) + "/x"} {
		if w := a.do("alice", "GET", "/api/db/"+id+"/schema", nil); w.Code == 200 {
			t.Errorf("id %q accepted", id)
		}
	}
}

func TestImportInChunks(t *testing.T) {
	a := newTestApp(t)
	src := makeDB(t, filepath.Join(t.TempDir(), "in.db"),
		"CREATE TABLE t(a)", "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < 2000) INSERT INTO t SELECT x FROM c")
	it := a.importFile("owner", "in.db", src)
	res := a.rows("owner", it.ID, rowsReq{Table: "t"})
	if len(res.Rows) != pageSize || !res.More {
		t.Fatalf("imported rows %d", len(res.Rows))
	}
	var n struct{ Count string }
	a.json("owner", "POST", "/api/db/"+it.ID+"/count", rowsReq{Table: "t"}, &n)
	if n.Count != "2000" {
		t.Errorf("count %q", n.Count)
	}
	// The download is the same file.
	w := a.do("owner", "GET", "/api/db/"+it.ID+"/download", nil)
	raw, _ := os.ReadFile(src)
	if w.Code != 200 || !bytes.Equal(w.Body.Bytes(), raw) {
		t.Errorf("download %d: %d bytes, want %d", w.Code, w.Body.Len(), len(raw))
	}
	if cd := w.Header().Get("Content-Disposition"); !strings.HasPrefix(cd, "attachment;") || w.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Errorf("download headers: %v", w.Header())
	}
}

func TestImportRefusals(t *testing.T) {
	a := newTestApp(t)
	var up uploadView
	// Not a database.
	text := bytes.Repeat([]byte("this is not a database. "), 20)
	a.json("owner", "POST", "/api/uploads", startReq{Name: "x.db", Size: int64(len(text))}, &up)
	if w := a.do("owner", "PUT", "/api/uploads/"+up.ID+"?offset=5", text); w.Code != 409 {
		t.Errorf("wrong offset: %d", w.Code)
	}
	if w := a.do("owner", "POST", "/api/uploads/"+up.ID+"/finish", nil); w.Code != 409 {
		t.Errorf("finish early: %d", w.Code)
	}
	a.json("owner", "PUT", "/api/uploads/"+up.ID+"?offset=0", text, nil)
	if w := a.do("owner", "PUT", "/api/uploads/"+up.ID+"?offset="+strconv.Itoa(len(text)), []byte("more")); w.Code != 400 && w.Code != 409 {
		t.Errorf("too much data: %d", w.Code)
	}
	a.json("owner", "POST", "/api/uploads/"+up.ID+"/finish", nil, nil)
	for range 200 {
		var st uploadView
		a.json("owner", "GET", "/api/uploads/"+up.ID, nil, &st)
		if st.State == "failed" {
			if !strings.Contains(st.Error, "not a SQLite database") {
				t.Errorf("error %q", st.Error)
			}
			break
		}
		if st.State == "done" {
			t.Fatal("imported text")
		}
		time.Sleep(10 * time.Millisecond)
	}
	var lib libraryRes
	a.json("owner", "GET", "/api/library", nil, &lib)
	if len(lib.Items) != 0 {
		t.Errorf("failed import left an item: %+v", lib)
	}
	ents, _ := os.ReadDir(filepath.Join(a.state, "uploads"))
	if len(ents) != 0 {
		t.Errorf("partial files left: %d", len(ents))
	}
	// Another person cannot touch the upload.
	a.json("owner", "POST", "/api/uploads", startReq{Name: "y.db", Size: 500}, &up)
	if w := a.do("mallory", "PUT", "/api/uploads/"+up.ID+"?offset=0", []byte("x")); w.Code != 404 {
		t.Errorf("other person's upload: %d", w.Code)
	}
	if w := a.do("owner", "POST", "/api/uploads", startReq{Name: "z.db", Size: 5}); w.Code != 400 {
		t.Errorf("tiny file: %d", w.Code)
	}
	if w := a.do("owner", "POST", "/api/uploads", startReq{Name: "z.db", Size: 1 << 60}); w.Code != 507 {
		t.Errorf("no space: %d", w.Code)
	}
}

func TestImportSwitchesWALToASingleFile(t *testing.T) {
	a := newTestApp(t)
	path := filepath.Join(t.TempDir(), "wal.db")
	db, _ := sql.Open("sqlite", fileURI(path)+"?_pragma=journal_mode(WAL)")
	db.SetMaxOpenConns(1)
	if _, err := db.Exec("CREATE TABLE t(a); INSERT INTO t VALUES(1)"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("PRAGMA wal_checkpoint(TRUNCATE)"); err != nil {
		t.Fatal(err)
	}
	db.Close()
	head := func(p string) (byte, byte) {
		f, _ := os.Open(p)
		defer f.Close()
		b := make([]byte, 20)
		_, _ = f.Read(b)
		return b[18], b[19]
	}
	if w, r := head(path); w != 2 || r != 2 {
		t.Skipf("test file is not in WAL mode (%d %d)", w, r)
	}
	it := a.importFile("owner", "wal.db", path)
	stored, _ := newTestStore(a).dbPath("owner", it.ID)
	if w, r := head(stored); w != 1 || r != 1 {
		t.Errorf("journal mode bytes %d %d, want 1 1", w, r)
	}
	if ents, _ := filepath.Glob(stored + "-*"); len(ents) != 0 {
		t.Errorf("side files: %v", ents)
	}
}

func newTestStore(a *testApp) *store { s, _ := openStore(a.state); return s }

// ---- requests ---------------------------------------------------------------

func TestRequestRules(t *testing.T) {
	a := newTestApp(t)
	// Writes must be JSON.
	r := httptest.NewRequest("POST", "/api/library/items", strings.NewReader("name=x"))
	r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	w := httptest.NewRecorder()
	a.h.ServeHTTP(w, r)
	if w.Code != 415 {
		t.Errorf("form post: %d", w.Code)
	}
	// Cross-site writes are refused before they reach the app.
	if w := a.do("owner", "POST", "/api/library/items", newItemReq{Name: "x"}, "Sec-Fetch-Site", "cross-site"); w.Code != 403 {
		t.Errorf("cross-site: %d", w.Code)
	}
	// Every response is uncached and framed to the dashboard only.
	w = a.do("owner", "GET", "/api/library", nil)
	for h, want := range map[string]string{"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer"} {
		if w.Header().Get(h) != want {
			t.Errorf("%s = %q", h, w.Header().Get(h))
		}
	}
	if csp := w.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "script-src 'self'") || !strings.Contains(csp, "frame-ancestors 'self'") {
		t.Errorf("csp %q", csp)
	}
	// The page and its assets.
	for _, p := range []string{"/", "/style.css", "/healthz"} {
		if w := a.do("owner", "GET", p, nil); w.Code != 200 {
			t.Errorf("%s: %d", p, w.Code)
		}
	}
	// The second query waits, then is told the database is busy.
	var it item
	a.json("owner", "POST", "/api/library/items", newItemReq{Name: "x"}, &it)
}

func TestOneQueryAtATime(t *testing.T) {
	a := newTestApp(t)
	var it item
	a.json("owner", "POST", "/api/library/items", newItemReq{Name: "x"}, &it)
	h, _ := newHandler(a.state)
	ap := h.(interface {
		ServeHTTP(http.ResponseWriter, *http.Request)
	})
	_ = ap
	// Hold the slot by hand and check the answer.
	app := a.appOf(t)
	app.slot <- struct{}{}
	defer func() { <-app.slot }()
	start := time.Now()
	w := a.do("owner", "GET", "/api/db/"+it.ID+"/schema", nil)
	if w.Code != 429 || time.Since(start) < 2*time.Second {
		t.Errorf("busy: %d after %v", w.Code, time.Since(start))
	}
}

// appOf rebuilds an app over the same state so a test can reach its slot.
func (a *testApp) appOf(t *testing.T) *app {
	t.Helper()
	s, err := openStore(a.state)
	if err != nil {
		t.Fatal(err)
	}
	ap := &app{store: s, uploads: newUploads(s), slot: make(chan struct{}, 1)}
	ap.page = []byte("x")
	a.h = web.Guard(ap.routes())
	return ap
}

func TestManifest(t *testing.T) {
	m := manifestcheck.Load(t, "database")
	if m.Network != nil && len(m.Network.Allow) > 0 {
		t.Fatal("this version has no network access")
	}
	c := m.Containers["web"]
	if c.Env["DATABASE_STATE"] != "/data" || c.Env["DATABASE_LISTEN"] != "0.0.0.0:8080" || c.Env["SQLITE_TMPDIR"] != "/data/tmp" || c.MemoryLimitMiB != 64 {
		t.Fatalf("env: %+v", c)
	}
}

// The page must never build HTML from data. These are the ways a script can
// slip in through a name, a value or an error message.
func TestPageScriptsNeverBuildHTML(t *testing.T) {
	forbidden := regexp.MustCompile(`innerHTML|outerHTML|insertAdjacentHTML|document\.write|createContextualFragment|srcdoc|\beval\(|new Function\(|setAttribute\(\s*["']on`)
	files, _ := filepath.Glob("static/*.js")
	if len(files) == 0 {
		t.Skip("no page scripts yet")
	}
	for _, f := range files {
		raw, _ := os.ReadFile(f)
		for i, line := range strings.Split(string(raw), "\n") {
			if forbidden.MatchString(line) {
				t.Errorf("%s:%d: %s", f, i+1, strings.TrimSpace(line))
			}
		}
	}
	html, _ := os.ReadFile("static/index.html")
	if bytes.Contains(html, []byte("<script>")) || regexp.MustCompile(`\son[a-z]+=`).Match(html) {
		t.Error("inline script in index.html")
	}
}

var _ = web.NewID
