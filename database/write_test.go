package main

import (
	"context"
	"fmt"
	"math/rand"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func newDBItem(t *testing.T, a *testApp, user, name string) string {
	t.Helper()
	var it item
	a.json(user, "POST", "/api/library/items", newItemReq{Name: name}, &it)
	return it.ID
}

func runSQL(a *testApp, user, id, sql string, confirmed ...bool) *httptest.ResponseRecorder {
	req := map[string]any{"sql": sql}
	if len(confirmed) > 0 {
		req["confirmed"] = confirmed[0]
	}
	return a.do(user, "POST", "/api/db/"+id+"/query", req)
}

func turnOn(t *testing.T, a *testApp, user, id string) {
	t.Helper()
	a.json(user, "POST", "/api/db/"+id+"/mode", map[string]bool{"write": true}, nil)
}

func apply(a *testApp, user, id string, preview bool, changes ...change) *httptest.ResponseRecorder {
	return a.do(user, "POST", "/api/db/"+id+"/changes", changesReq{Changes: changes, Preview: preview})
}

func cell(kind, v string) *cellIn { return &cellIn{K: kind, V: v} } // helper for tests

// count returns the first value of a query as text.
func scalar(t *testing.T, a *testApp, user, id, sql string) string {
	t.Helper()
	var res queryRes
	a.json(user, "POST", "/api/db/"+id+"/query", map[string]string{"sql": sql}, &res)
	if len(res.Rows) == 0 {
		t.Fatalf("no rows for %s", sql)
	}
	return fmt.Sprint(res.Rows[0][0].([]any)[1])
}

func findFile(t *testing.T, root, name string) string {
	t.Helper()
	var found string
	_ = filepath.Walk(root, func(p string, info os.FileInfo, err error) error {
		if err == nil && !info.IsDir() && info.Name() == name {
			found = p
		}
		return nil
	})
	return found
}

func TestWriteModeGate(t *testing.T) {
	a := newTestApp(t)
	id := newDBItem(t, a, "owner", "gate")
	var st map[string]bool
	a.json("owner", "GET", "/api/db/"+id+"/mode", nil, &st)
	if st["write"] {
		t.Fatal("a new database opens in write mode")
	}
	if w := runSQL(a, "owner", id, "CREATE TABLE t(x)"); w.Code != 422 {
		t.Fatalf("CREATE without write mode: %d", w.Code)
	}
	if w := apply(a, "owner", id, false, change{Op: "insert", Table: "t"}); w.Code != 403 {
		t.Fatalf("changes without write mode: %d", w.Code)
	}
	turnOn(t, a, "owner", id)
	if w := runSQL(a, "owner", id, "CREATE TABLE t(x)"); w.Code != 200 {
		t.Fatalf("CREATE in write mode: %d %s", w.Code, w.Body.String())
	}
	a.json("owner", "POST", "/api/db/"+id+"/mode", map[string]bool{"write": false}, nil)
	if w := apply(a, "owner", id, false, change{Op: "insert", Table: "t"}); w.Code != 403 {
		t.Fatalf("changes after turning write mode off: %d", w.Code)
	}
	// Another person cannot turn it on for someone else's database.
	if w := a.do("mallory", "POST", "/api/db/"+id+"/mode", map[string]bool{"write": true}); w.Code != 404 {
		t.Fatalf("another person turned on write mode: %d", w.Code)
	}
}

func TestStagedChangesRoundTrip(t *testing.T) {
	a := newTestApp(t)
	id := newDBItem(t, a, "owner", "rows")
	turnOn(t, a, "owner", id)
	runSQL(a, "owner", id, "CREATE TABLE t(id INTEGER PRIMARY KEY, name TEXT NOT NULL, v REAL, b BLOB)")
	runSQL(a, "owner", id, "CREATE TABLE u(a TEXT, b INTEGER)")

	insert := change{Op: "insert", Table: "t", Values: map[string]*cellIn{
		"id": cell("i", "9007199254740993"), "name": cell("t", "O'Brien; DROP TABLE t"), "v": cell("r", "0.1"), "b": cell("b", "0102"),
	}}
	// The preview shows the statement with literal values and changes nothing.
	var pv changesRes
	a.json("owner", "POST", "/api/db/"+id+"/changes", changesReq{Changes: []change{insert}, Preview: true}, &pv)
	want := `INSERT INTO "t" ("b", "id", "name", "v") VALUES (X'0102', 9007199254740993, 'O''Brien; DROP TABLE t', 0.1)`
	if len(pv.Statements) != 1 || pv.Statements[0] != want {
		t.Fatalf("preview:\n%v\nwant\n%s", pv.Statements, want)
	}
	if n := scalar(t, a, "owner", id, "SELECT count(*) FROM t"); n != "0" {
		t.Fatalf("preview changed data: %s", n)
	}

	var res changesRes
	a.json("owner", "POST", "/api/db/"+id+"/changes", changesReq{Changes: []change{insert}}, &res)
	if res.Applied != 1 {
		t.Fatalf("applied %d", res.Applied)
	}
	// 64-bit integers come back exactly and the hostile name is only data.
	if v := scalar(t, a, "owner", id, "SELECT id FROM t"); v != "9007199254740993" {
		t.Fatalf("integer changed on the way: %s", v)
	}
	if v := scalar(t, a, "owner", id, "SELECT name FROM t"); v != "O'Brien; DROP TABLE t" {
		t.Fatalf("name: %s", v)
	}

	update := change{Op: "update", Table: "t", Key: map[string]*cellIn{"id": cell("i", "9007199254740993")},
		Values: map[string]*cellIn{"name": cell("t", "Ben"), "v": nil}}
	a.json("owner", "POST", "/api/db/"+id+"/changes", changesReq{Changes: []change{update}}, nil)
	if v := scalar(t, a, "owner", id, "SELECT quote(v) FROM t"); v != "NULL" {
		t.Fatalf("null not stored: %s", v)
	}
	if v := scalar(t, a, "owner", id, "SELECT name FROM t"); v != "Ben" {
		t.Fatalf("update: %s", v)
	}

	// A table without a primary key is changed by rowid.
	a.json("owner", "POST", "/api/db/"+id+"/changes", changesReq{Changes: []change{
		{Op: "insert", Table: "u", Values: map[string]*cellIn{"a": cell("t", "x"), "b": cell("i", "1")}},
		{Op: "insert", Table: "u", Values: map[string]*cellIn{"a": cell("t", "y"), "b": cell("i", "2")}},
	}}, nil)
	a.json("owner", "POST", "/api/db/"+id+"/changes", changesReq{Changes: []change{
		{Op: "delete", Table: "u", RowID: cell("i", "1")},
	}}, nil)
	if v := scalar(t, a, "owner", id, "SELECT group_concat(a) FROM u"); v != "y" {
		t.Fatalf("rowid delete left %q", v)
	}

	a.json("owner", "POST", "/api/db/"+id+"/changes", changesReq{Changes: []change{
		{Op: "delete", Table: "t", Key: map[string]*cellIn{"id": cell("i", "9007199254740993")}},
	}}, nil)
	if n := scalar(t, a, "owner", id, "SELECT count(*) FROM t"); n != "0" {
		t.Fatalf("delete: %s rows", n)
	}
}

func TestBatchIsAllOrNothing(t *testing.T) {
	a := newTestApp(t)
	id := newDBItem(t, a, "owner", "batch")
	turnOn(t, a, "owner", id)
	runSQL(a, "owner", id, "CREATE TABLE t(id INTEGER PRIMARY KEY, name TEXT)")
	runSQL(a, "owner", id, "INSERT INTO t VALUES(1, 'one')")
	w := apply(a, "owner", id, false,
		change{Op: "insert", Table: "t", Values: map[string]*cellIn{"id": cell("i", "2"), "name": cell("t", "two")}},
		change{Op: "update", Table: "t", Key: map[string]*cellIn{"id": cell("i", "99")}, Values: map[string]*cellIn{"name": cell("t", "x")}},
	)
	if w.Code != 400 || !strings.Contains(w.Body.String(), "Change 2 would change 0 rows") {
		t.Fatalf("batch with a missing row: %d %s", w.Code, w.Body.String())
	}
	if n := scalar(t, a, "owner", id, "SELECT count(*) FROM t"); n != "1" {
		t.Fatalf("the first change of a failed batch was kept: %s rows", n)
	}
}

func TestRefusedChanges(t *testing.T) {
	a := newTestApp(t)
	id := newDBItem(t, a, "owner", "refused")
	turnOn(t, a, "owner", id)
	runSQL(a, "owner", id, "CREATE TABLE t(id INTEGER PRIMARY KEY, name TEXT)")
	runSQL(a, "owner", id, "CREATE TABLE nokey(a TEXT)")
	cases := map[string]change{
		"no such table":     {Op: "insert", Table: `t"; DROP TABLE t; --`, Values: map[string]*cellIn{"x": cell("t", "1")}},
		"no such column":    {Op: "insert", Table: "t", Values: map[string]*cellIn{"zzz": cell("t", "1")}},
		"key missing":       {Op: "update", Table: "t", Key: map[string]*cellIn{"name": cell("t", "a")}, Values: map[string]*cellIn{"name": cell("t", "b")}},
		"key has extras":    {Op: "delete", Table: "t", Key: map[string]*cellIn{"id": cell("i", "1"), "name": cell("t", "a")}},
		"bad integer":       {Op: "update", Table: "t", Key: map[string]*cellIn{"id": cell("i", "1.5")}, Values: map[string]*cellIn{"name": cell("t", "b")}},
		"bad hex":           {Op: "insert", Table: "t", Values: map[string]*cellIn{"name": cell("b", "zz")}},
		"nothing to set":    {Op: "update", Table: "t", Key: map[string]*cellIn{"id": cell("i", "1")}},
		"unknown operation": {Op: "drop", Table: "t"},
		"no key in table":   {Op: "delete", Table: "nokey", Key: map[string]*cellIn{}},
	}
	for name, c := range cases {
		if w := apply(a, "owner", id, false, c); w.Code != 400 {
			t.Errorf("%s: %d %s", name, w.Code, w.Body.String())
		}
	}
	if n := scalar(t, a, "owner", id, "SELECT count(*) FROM sqlite_schema WHERE name='t'"); n != "1" {
		t.Fatal("a hostile table name reached SQL")
	}
}

func TestSQLInWriteModeIsGuarded(t *testing.T) {
	a := newTestApp(t)
	id := newDBItem(t, a, "owner", "sqlguard")
	turnOn(t, a, "owner", id)
	runSQL(a, "owner", id, "CREATE TABLE t(x)")
	runSQL(a, "owner", id, "CREATE TABLE u(x)")
	runSQL(a, "owner", id, "INSERT INTO t VALUES(1),(2)")

	// Dangerous statements wait for a yes.
	w := runSQL(a, "owner", id, "DELETE FROM t")
	if w.Code != 422 || !strings.Contains(w.Body.String(), `"confirm":true`) {
		t.Fatalf("DELETE without WHERE ran unconfirmed: %d %s", w.Code, w.Body.String())
	}
	if n := scalar(t, a, "owner", id, "SELECT count(*) FROM t"); n != "2" {
		t.Fatal("unconfirmed DELETE changed rows")
	}
	if w := runSQL(a, "owner", id, "DELETE FROM t WHERE x = 1"); w.Code != 200 {
		t.Fatalf("DELETE with WHERE: %d", w.Code)
	}
	if w := runSQL(a, "owner", id, "DROP TABLE u"); w.Code != 422 {
		t.Fatalf("DROP unconfirmed: %d", w.Code)
	}
	if w := runSQL(a, "owner", id, "DROP TABLE u", true); w.Code != 200 {
		t.Fatalf("DROP confirmed: %d %s", w.Code, w.Body.String())
	}
	// Still refused in write mode: reaching other files, views and triggers.
	for _, bad := range []string{
		"ATTACH '/etc/passwd' AS x",
		"VACUUM INTO '/tmp/x.db'",
		"CREATE VIEW v AS SELECT 1",
		"CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; END",
		"PRAGMA writable_schema=ON",
		"SELECT load_extension('x')",
	} {
		if w := runSQL(a, "owner", id, bad, true); w.Code != 422 {
			t.Errorf("allowed in write mode: %s (%d)", bad, w.Code)
		}
	}
	if n := scalar(t, a, "owner", id, "SELECT count(*) FROM t"); n != "1" {
		t.Fatalf("rows after guarded statements: %s", n)
	}
}

func TestSnapshotAndRestore(t *testing.T) {
	a := newTestApp(t)
	id := newDBItem(t, a, "owner", "restore")
	turnOn(t, a, "owner", id)
	// The first change of the session takes the copy: the file is still empty.
	runSQL(a, "owner", id, "CREATE TABLE t(x)")
	runSQL(a, "owner", id, "INSERT INTO t VALUES(1)")
	if findFile(t, a.state, "snapshot.sqlite") == "" {
		t.Fatal("no copy was taken before the first change")
	}
	a.json("owner", "POST", "/api/db/"+id+"/restore", nil, nil)
	if w := runSQL(a, "owner", id, "SELECT * FROM t"); w.Code != 422 {
		t.Fatalf("the table survived the restore: %d", w.Code)
	}
	// A second restore has nothing to restore from.
	if w := a.do("owner", "POST", "/api/db/"+id+"/restore", nil); w.Code == 200 {
		t.Fatal("restored twice")
	}
}

func TestCSVImport(t *testing.T) {
	a := newTestApp(t)
	id := newDBItem(t, a, "owner", "csv")
	turnOn(t, a, "owner", id)
	csvText := "name,age,note\nAnn,31,\"=1+1\"\n,,\n"
	csvHeaders := []string{"Content-Type", "text/csv"}
	w := a.do("owner", "POST", "/api/db/"+id+"/import?table=people&create=1", []byte(csvText), csvHeaders...)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"rows":2`) {
		t.Fatalf("import: %d %s", w.Code, w.Body.String())
	}
	if v := scalar(t, a, "owner", id, "SELECT note FROM people WHERE name='Ann'"); v != "=1+1" {
		t.Fatalf("note: %s", v)
	}
	if v := scalar(t, a, "owner", id, "SELECT quote(age) FROM people WHERE name=''"); v != "''" {
		t.Fatalf("empty field should be empty text: %s", v)
	}
	// Into an existing table, by header name, with defaults for the rest.
	w = a.do("owner", "POST", "/api/db/"+id+"/import?table=people", []byte("age,name\n40,Bo\n"), csvHeaders...)
	if w.Code != 200 {
		t.Fatalf("import into existing: %d %s", w.Code, w.Body.String())
	}
	if n := scalar(t, a, "owner", id, "SELECT count(*) FROM people"); n != "3" {
		t.Fatalf("rows after second import: %s", n)
	}
	refused := []struct{ url, body, want string }{
		{"/api/db/" + id + "/import?table=people&create=1", "a\n1\n", "already exists"},
		{"/api/db/" + id + "/import?table=people", "nope\n1\n", `has no column "nope"`},
		{"/api/db/" + id + "/import?table=missing", "a\n1\n", "no table"},
		{"/api/db/" + id + "/import?table=x&create=1", "a,a\n1,2\n", "appears twice"},
		{"/api/db/" + id + "/import?table=x&create=1", "a,b\n1\n", "not valid"},
		{"/api/db/" + id + "/import?table=x&create=1", "", "empty"},
		{"/api/db/" + id + "/import?table=" + "q\"x&create=1", "a\n1\n", ""},
	}
	for _, c := range refused {
		w := a.do("owner", "POST", c.url, []byte(c.body), csvHeaders...)
		if c.want == "" {
			if w.Code != 200 {
				t.Errorf("a hostile table name should be quoted, not refused: %d %s", w.Code, w.Body.String())
			}
			continue
		}
		if w.Code != 400 || !strings.Contains(w.Body.String(), c.want) {
			t.Errorf("%s: %d %s, want %q", c.url, w.Code, w.Body.String(), c.want)
		}
	}
	if n := scalar(t, a, "owner", id, "SELECT count(*) FROM people"); n != "3" {
		t.Fatalf("refused imports changed the table: %s", n)
	}
}

// TestPowerCutLeavesValidFile kills a child process in the middle of a commit,
// several times. Each commit is one statement adding 100,000 rows. After every
// kill the file must open, pass quick_check and hold either all or none of
// the rows of that statement.
func TestPowerCutLeavesValidFile(t *testing.T) {
	if testing.Short() {
		t.Skip("power cut test runs child processes")
	}
	path := filepath.Join(t.TempDir(), "cut.db")
	makeDB(t, path, "CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT)", "INSERT INTO t(v) VALUES('seed')")
	const batch = 100_000
	ctx := context.Background()
	for round := 0; round < 6; round++ {
		cmd := exec.Command(os.Args[0], "-test.run=^TestPowerCutChild$")
		cmd.Env = append(os.Environ(), "UC1_POWERCUT="+path)
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		time.Sleep(time.Duration(100+rand.Intn(900)) * time.Millisecond)
		_ = cmd.Process.Kill()
		_ = cmd.Wait()

		_, jerr := os.Stat(path + "-journal")
		t.Logf("round %d: journal left by the kill: %v", round, jerr == nil)
		rd, err := openReader(ctx, path) // recovers a journal left by the kill
		if err != nil {
			t.Fatalf("round %d: the file does not open: %v", round, err)
		}
		var check string
		if err := rd.conn.QueryRowContext(ctx, "PRAGMA quick_check").Scan(&check); err != nil || check != "ok" {
			t.Fatalf("round %d: quick_check %q %v", round, check, err)
		}
		var n int
		if err := rd.conn.QueryRowContext(ctx, "SELECT count(*) FROM t").Scan(&n); err != nil {
			t.Fatal(err)
		}
		rd.close()
		t.Logf("round %d: %d rows", round, n)
		if (n-1)%batch != 0 {
			t.Fatalf("round %d: %d rows, a commit was partly kept", round, n)
		}
	}
}

// TestPowerCutChild is the child of TestPowerCutLeavesValidFile: it commits
// batches until it is killed.
func TestPowerCutChild(t *testing.T) {
	path := os.Getenv("UC1_POWERCUT")
	if path == "" {
		t.Skip("helper for TestPowerCutLeavesValidFile")
	}
	ctx := context.Background()
	wr, err := openWriter(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	defer wr.close()
	for {
		if _, err := wr.conn.ExecContext(ctx, `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < 100000)
			INSERT INTO t(v) SELECT randomblob(200) FROM c`); err != nil {
			t.Fatal(err)
		}
	}
}
